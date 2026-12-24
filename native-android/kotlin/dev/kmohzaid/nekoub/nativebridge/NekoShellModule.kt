package dev.kmohzaid.nekoub.nativebridge

import android.os.Build
import android.os.Environment
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.nio.charset.StandardCharsets
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

class NekoShellModule(
    private val reactContext: ReactApplicationContext,
) : ReactContextBaseJavaModule(reactContext) {

    private val executor: ExecutorService = Executors.newCachedThreadPool()
    private val activeProcesses = ConcurrentHashMap<String, Process>()
    private val killedFlags = ConcurrentHashMap<String, AtomicBoolean>()

    override fun getName(): String = "NekoShellModule"

    override fun invalidate() {
        killAllInternal()
        executor.shutdownNow()
        super.invalidate()
    }

    private fun readStreamCapped(stream: InputStream): String {
        val out = ByteArrayOutputStream()
        val buf = ByteArray(4096)
        var truncated = false
        try {
            while (true) {
                val n = stream.read(buf)
                if (n < 0) break
                val remaining = MAX_OUTPUT_BYTES - out.size()
                if (remaining > 0) {
                    out.write(buf, 0, minOf(n, remaining))
                } else {
                    truncated = true
                }
            }
        } catch (_: Throwable) {
            // Stream closed on destroyForcibly
        }
        val text = out.toString(StandardCharsets.UTF_8.name())
        return if (truncated) "$text\n...[output truncated at ${MAX_OUTPUT_BYTES / 1024} KB]" else text
    }

    @ReactMethod
    fun exec(taskId: String, command: String, options: ReadableMap?, promise: Promise) {
        executor.execute {
            val startMs = System.currentTimeMillis()
            val killedFlag = AtomicBoolean(false)
            killedFlags[taskId] = killedFlag
            var process: Process? = null
            try {
                val timeoutMs: Long? = if (options != null && options.hasKey("timeoutMs") && !options.isNull("timeoutMs")) {
                    val v = options.getDouble("timeoutMs").toLong()
                    if (v > 0L) v else null
                } else {
                    null
                }
                val cwdPath: String? = if (options != null && options.hasKey("cwd") && !options.isNull("cwd")) {
                    options.getString("cwd")
                } else {
                    null
                }

                val pb = ProcessBuilder("/system/bin/sh", "-c", command)
                val homeDir = reactContext.filesDir
                val cwdFile = if (!cwdPath.isNullOrBlank()) File(cwdPath) else homeDir
                if (cwdFile.exists() && cwdFile.isDirectory) {
                    pb.directory(cwdFile)
                }

                // Populate standard POSIX shell environment variables so `~/`, `$HOME`,
                // `$SHELL`, `$TMPDIR`, and `$SDCARD` work naturally inside `.exec`.
                val env = pb.environment()
                if (homeDir != null) {
                    env["HOME"] = homeDir.absolutePath
                }
                env["SHELL"] = "/system/bin/sh"
                env["TERM"] = "xterm-256color"
                env["LANG"] = "en_US.UTF-8"
                reactContext.cacheDir?.let { env["TMPDIR"] = it.absolutePath }
                try {
                    Environment.getExternalStorageDirectory()?.let { env["SDCARD"] = it.absolutePath }
                } catch (_: Throwable) {
                }
                if (cwdFile != null && cwdFile.exists()) {
                    env["PWD"] = cwdFile.absolutePath
                }

                process = pb.start()
                activeProcesses[taskId] = process

                val stdoutFuture = executor.submit<String> { readStreamCapped(process.inputStream) }
                val stderrFuture = executor.submit<String> { readStreamCapped(process.errorStream) }

                var timedOut = false
                if (timeoutMs != null) {
                    val finished = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        process.waitFor(timeoutMs, TimeUnit.MILLISECONDS)
                    } else {
                        val waitFuture = executor.submit<Int> { process.waitFor() }
                        try {
                            waitFuture.get(timeoutMs, TimeUnit.MILLISECONDS)
                            true
                        } catch (_: java.util.concurrent.TimeoutException) {
                            waitFuture.cancel(true)
                            false
                        }
                    }
                    if (!finished) {
                        timedOut = true
                        process.destroyForcibly()
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                            process.waitFor(2, TimeUnit.SECONDS)
                        }
                    }
                } else {
                    process.waitFor()
                }

                val stdout = try { stdoutFuture.get(5, TimeUnit.SECONDS) } catch (_: Throwable) { "" }
                val stderr = try { stderrFuture.get(5, TimeUnit.SECONDS) } catch (_: Throwable) { "" }
                val exitCode = try { process.exitValue() } catch (_: Throwable) { -1 }
                val durationMs = System.currentTimeMillis() - startMs

                val result = Arguments.createMap().apply {
                    putString("stdout", stdout)
                    putString("stderr", stderr)
                    putInt("exitCode", exitCode)
                    putBoolean("killed", killedFlag.get())
                    putBoolean("timedOut", timedOut)
                    putDouble("durationMs", durationMs.toDouble())
                }
                promise.resolve(result)
            } catch (t: Throwable) {
                promise.reject("SHELL_EXEC_ERROR", t.message ?: "Shell execution failed", t)
            } finally {
                activeProcesses.remove(taskId)
                killedFlags.remove(taskId)
                try {
                    process?.inputStream?.close()
                    process?.errorStream?.close()
                    process?.outputStream?.close()
                } catch (_: Throwable) {
                }
            }
        }
    }

    @ReactMethod
    fun kill(taskId: String, promise: Promise) {
        try {
            val proc = activeProcesses.remove(taskId)
            if (proc != null) {
                killedFlags[taskId]?.set(true)
                try {
                    proc.destroy()
                    proc.destroyForcibly()
                } catch (_: Throwable) {
                }
                promise.resolve(true)
            } else {
                promise.resolve(false)
            }
        } catch (t: Throwable) {
            promise.reject("SHELL_KILL_ERROR", t.message ?: "Failed to kill shell process", t)
        }
    }

    @ReactMethod
    fun killAll(promise: Promise) {
        try {
            promise.resolve(killAllInternal())
        } catch (t: Throwable) {
            promise.reject("SHELL_KILL_ALL_ERROR", t.message ?: "Failed to kill shell processes", t)
        }
    }

    private fun killAllInternal(): Int {
        var count = 0
        val keys = activeProcesses.keys.toList()
        for (taskId in keys) {
            val proc = activeProcesses.remove(taskId)
            if (proc != null) {
                killedFlags[taskId]?.set(true)
                try {
                    proc.destroy()
                    proc.destroyForcibly()
                } catch (_: Throwable) {
                }
                count++
            }
        }
        return count
    }

    companion object {
        private const val MAX_OUTPUT_BYTES = 512 * 1024
    }
}
