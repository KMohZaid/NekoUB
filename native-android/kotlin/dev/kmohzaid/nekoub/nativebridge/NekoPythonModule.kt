package dev.kmohzaid.nekoub.nativebridge

import android.os.Environment
import com.chaquo.python.Python
import com.chaquo.python.android.AndroidPlatform
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Embedded CPython 3.12 bridge powered by Chaquopy for NekoUB `.eval`.
 *
 * Lazily boots Chaquopy on first call (zero app cold-start penalty), runs Python
 * evaluations on background worker threads, and supports cooperative + async
 * `KeyboardInterrupt` cancellation via `.kill`.
 */
class NekoPythonModule(
    private val reactContext: ReactApplicationContext,
) : ReactContextBaseJavaModule(reactContext) {

    private val executor: ExecutorService = Executors.newCachedThreadPool { r ->
        Thread(r, "NekoPythonEval").apply { isDaemon = true }
    }
    private val activeThreads = ConcurrentHashMap<String, Thread>()
    private val killedFlags = ConcurrentHashMap<String, AtomicBoolean>()
    private val initLock = Any()

    override fun getName(): String = "NekoPythonModule"

    override fun invalidate() {
        killAllInternal()
        executor.shutdownNow()
        super.invalidate()
    }

    private fun ensurePython(): Python {
        if (!Python.isStarted()) {
            synchronized(initLock) {
                if (!Python.isStarted()) {
                    Python.start(AndroidPlatform(reactContext.applicationContext))
                }
            }
        }
        return Python.getInstance()
    }

    @ReactMethod
    fun getVersion(promise: Promise) {
        executor.execute {
            try {
                val py = ensurePython()
                val mod = py.getModule("nekoub_eval")
                val version = mod.callAttr("get_python_version").toString()
                promise.resolve(version)
            } catch (t: Throwable) {
                promise.reject("PYTHON_VERSION_ERROR", t.message ?: "Failed to query Python version", t)
            }
        }
    }

    @ReactMethod
    fun evalCode(taskId: String, code: String, contextJson: String?, promise: Promise) {
        executor.execute {
            val startMs = System.currentTimeMillis()
            val killedFlag = AtomicBoolean(false)
            killedFlags[taskId] = killedFlag
            activeThreads[taskId] = Thread.currentThread()
            try {
                val py = ensurePython()
                val mod = py.getModule("nekoub_eval")
                val cwd = reactContext.filesDir?.absolutePath ?: ""
                val sdcard = try {
                    Environment.getExternalStorageDirectory()?.absolutePath ?: "/storage/emulated/0"
                } catch (_: Throwable) {
                    "/storage/emulated/0"
                }

                val rawJson = mod.callAttr(
                    "run_eval",
                    taskId,
                    code,
                    contextJson ?: "{}",
                    cwd,
                    sdcard,
                ).toString()

                val parsed = JSONObject(rawJson)
                val result = Arguments.createMap().apply {
                    putString("stdout", parsed.optString("stdout", ""))
                    putString("stderr", parsed.optString("stderr", ""))
                    putBoolean("killed", parsed.optBoolean("killed", false) || killedFlag.get())
                    putDouble(
                        "durationMs",
                        parsed.optDouble("durationMs", (System.currentTimeMillis() - startMs).toDouble()),
                    )
                    val ver = parsed.optString("pythonVersion", "")
                    if (ver.isNotEmpty()) putString("pythonVersion", ver)
                }
                promise.resolve(result)
            } catch (t: Throwable) {
                if (killedFlag.get()) {
                    val result = Arguments.createMap().apply {
                        putString("stdout", "")
                        putString("stderr", "")
                        putBoolean("killed", true)
                        putDouble("durationMs", (System.currentTimeMillis() - startMs).toDouble())
                    }
                    promise.resolve(result)
                } else {
                    promise.reject("PYTHON_EVAL_ERROR", t.message ?: "Python evaluation failed", t)
                }
            } finally {
                activeThreads.remove(taskId)
                killedFlags.remove(taskId)
            }
        }
    }

    @ReactMethod
    fun kill(taskId: String, promise: Promise) {
        executor.execute {
            try {
                promise.resolve(killSingle(taskId))
            } catch (t: Throwable) {
                promise.reject("PYTHON_KILL_ERROR", t.message ?: "Failed to cancel Python task", t)
            }
        }
    }

    @ReactMethod
    fun killAll(promise: Promise) {
        executor.execute {
            try {
                promise.resolve(killAllInternal())
            } catch (t: Throwable) {
                promise.reject("PYTHON_KILL_ALL_ERROR", t.message ?: "Failed to cancel Python tasks", t)
            }
        }
    }

    private fun killSingle(taskId: String): Boolean {
        killedFlags[taskId]?.set(true)
        var cancelled = false
        if (Python.isStarted()) {
            try {
                val py = Python.getInstance()
                val mod = py.getModule("nekoub_eval")
                cancelled = mod.callAttr("cancel_eval", taskId).toBoolean()
            } catch (_: Throwable) {
                // Best effort
            }
        }
        val thread = activeThreads.remove(taskId)
        if (thread != null) {
            try {
                thread.interrupt()
            } catch (_: Throwable) {
            }
            cancelled = true
        }
        return cancelled
    }

    private fun killAllInternal(): Int {
        var count = 0
        val ids = activeThreads.keys.toList()
        for (id in ids) {
            if (killSingle(id)) count++
        }
        return count
    }
}
