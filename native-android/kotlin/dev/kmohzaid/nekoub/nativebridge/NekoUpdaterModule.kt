package dev.kmohzaid.nekoub.nativebridge

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.io.BufferedInputStream
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

class NekoUpdaterModule(
    private val reactContext: ReactApplicationContext,
) : ReactContextBaseJavaModule(reactContext) {

    companion object {
        private const val EVENT_PROGRESS = "NekoUpdateDownloadProgress"
        private const val UPDATES_SUBDIR = "updates"
        private const val MAX_REDIRECTS = 6
        private const val CONNECT_TIMEOUT_MS = 20_000
        private const val READ_TIMEOUT_MS = 30_000
    }

    private val downloadExecutor = Executors.newSingleThreadExecutor()
    private val cancelRequested = AtomicBoolean(false)

    override fun getName(): String = "NekoUpdaterModule"

    @ReactMethod
    fun addListener(@Suppress("UNUSED_PARAMETER") eventName: String) {
        // Required for React Native NativeEventEmitter
    }

    @ReactMethod
    fun removeListeners(@Suppress("UNUSED_PARAMETER") count: Int) {
        // Required for React Native NativeEventEmitter
    }

    private fun getUpdatesDir(): File {
        val dir = File(reactContext.cacheDir, UPDATES_SUBDIR)
        if (!dir.exists()) {
            dir.mkdirs()
        }
        return dir
    }

    private fun sanitizeFileName(raw: String): String {
        val cleaned = raw.replace(Regex("[^A-Za-z0-9._-]"), "_")
        return if (cleaned.endsWith(".apk", ignoreCase = true)) cleaned else "$cleaned.apk"
    }

    private fun emitProgress(bytesWritten: Long, totalBytes: Long) {
        val progress = if (totalBytes > 0L) {
            (bytesWritten.toDouble() / totalBytes.toDouble()).coerceIn(0.0, 1.0)
        } else {
            -1.0
        }
        val map = Arguments.createMap().apply {
            putDouble("bytesWritten", bytesWritten.toDouble())
            putDouble("totalBytes", totalBytes.toDouble())
            putDouble("progress", progress)
        }
        try {
            reactContext
                .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                .emit(EVENT_PROGRESS, map)
        } catch (_: Throwable) {
            // Catalyst instance may not be ready
        }
    }

    @ReactMethod
    fun getInstalledInfo(promise: Promise) {
        try {
            val pm = reactContext.packageManager
            val pkgInfo = pm.getPackageInfo(reactContext.packageName, 0)
            val versionCode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                pkgInfo.longVersionCode
            } else {
                @Suppress("DEPRECATION")
                pkgInfo.versionCode.toLong()
            }
            val abis = Arguments.createArray()
            for (abi in Build.SUPPORTED_ABIS) {
                abis.pushString(abi)
            }
            val canInstall = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                pm.canRequestPackageInstalls()
            } else {
                true
            }
            val map = Arguments.createMap().apply {
                putString("versionName", pkgInfo.versionName ?: "")
                putDouble("versionCode", versionCode.toDouble())
                putArray("supportedAbis", abis)
                putBoolean("canInstallPackages", canInstall)
            }
            promise.resolve(map)
        } catch (e: Throwable) {
            promise.reject("E_INSTALLED_INFO", e.message ?: "Failed to read package info", e)
        }
    }

    @ReactMethod
    fun cancelDownload(promise: Promise) {
        cancelRequested.set(true)
        promise.resolve(true)
    }

    @ReactMethod
    fun downloadApk(urlStr: String, fileName: String, promise: Promise) {
        cancelRequested.set(false)
        downloadExecutor.execute {
            val updatesDir = getUpdatesDir()
            val safeName = sanitizeFileName(fileName)
            val tmpFile = File(updatesDir, "$safeName.tmp")
            val finalFile = File(updatesDir, safeName)
            var conn: HttpURLConnection? = null

            try {
                if (tmpFile.exists()) tmpFile.delete()

                var currentUrl = urlStr
                var redirects = 0
                while (true) {
                    val url = URL(currentUrl)
                    val connection = (url.openConnection() as HttpURLConnection).apply {
                        instanceFollowRedirects = false
                        connectTimeout = CONNECT_TIMEOUT_MS
                        readTimeout = READ_TIMEOUT_MS
                        requestMethod = "GET"
                        setRequestProperty("User-Agent", "NekoUB-Android-Updater")
                        setRequestProperty("Accept", "application/vnd.android.package-archive,application/octet-stream,*/*")
                    }
                    connection.connect()
                    val status = connection.responseCode
                    if (status in 300..399) {
                        val location = connection.getHeaderField("Location")
                        connection.disconnect()
                        if (location.isNullOrBlank() || redirects >= MAX_REDIRECTS) {
                            throw IllegalStateException("Redirect failed (HTTP $status)")
                        }
                        currentUrl = URL(url, location).toString()
                        redirects += 1
                        continue
                    }
                    if (status !in 200..299) {
                        connection.disconnect()
                        throw IllegalStateException("Download failed with HTTP $status")
                    }
                    conn = connection
                    break
                }

                val activeConn = conn ?: throw IllegalStateException("No HTTP connection")
                val totalBytes = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                    activeConn.contentLengthLong
                } else {
                    activeConn.contentLength.toLong()
                }

                val digest = MessageDigest.getInstance("SHA-256")
                var bytesWritten = 0L
                var lastEmitMs = 0L
                emitProgress(0L, totalBytes)

                BufferedInputStream(activeConn.inputStream, 32 * 1024).use { input ->
                    FileOutputStream(tmpFile).use { output ->
                        val buffer = ByteArray(32 * 1024)
                        while (true) {
                            if (cancelRequested.get()) {
                                throw InterruptedException("Download cancelled")
                            }
                            val read = input.read(buffer)
                            if (read < 0) break
                            output.write(buffer, 0, read)
                            digest.update(buffer, 0, read)
                            bytesWritten += read

                            val now = System.currentTimeMillis()
                            if (now - lastEmitMs >= 120L) {
                                lastEmitMs = now
                                emitProgress(bytesWritten, totalBytes)
                            }
                        }
                        output.flush()
                    }
                }

                emitProgress(bytesWritten, if (totalBytes > 0L) totalBytes else bytesWritten)

                if (finalFile.exists()) finalFile.delete()
                if (!tmpFile.renameTo(finalFile)) {
                    tmpFile.copyTo(finalFile, overwrite = true)
                    tmpFile.delete()
                }

                val sha256Hex = digest.digest().joinToString("") { "%02x".format(it) }
                val res = Arguments.createMap().apply {
                    putString("path", finalFile.absolutePath)
                    putDouble("bytes", bytesWritten.toDouble())
                    putString("sha256", sha256Hex)
                }
                promise.resolve(res)
            } catch (e: Throwable) {
                try {
                    if (tmpFile.exists()) tmpFile.delete()
                } catch (_: Throwable) {}
                val code = if (e is InterruptedException) "E_CANCELLED" else "E_DOWNLOAD"
                promise.reject(code, e.message ?: "APK download failed", e)
            } finally {
                try {
                    conn?.disconnect()
                } catch (_: Throwable) {}
            }
        }
    }

    @ReactMethod
    fun installApk(apkPath: String, promise: Promise) {
        try {
            val file = File(apkPath)
            if (!file.exists() || file.length() <= 0L) {
                promise.reject("E_NOT_FOUND", "Downloaded APK file does not exist")
                return
            }

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
                !reactContext.packageManager.canRequestPackageInstalls()
            ) {
                val settingsIntent = Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:${reactContext.packageName}"),
                ).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                reactContext.startActivity(settingsIntent)
                val map = Arguments.createMap().apply {
                    putBoolean("started", false)
                    putBoolean("needsPermission", true)
                }
                promise.resolve(map)
                return
            }

            val authority = "${reactContext.packageName}.nekoub.updateprovider"
            val apkUri = FileProvider.getUriForFile(reactContext, authority, file)
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(apkUri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            reactContext.startActivity(intent)

            val map = Arguments.createMap().apply {
                putBoolean("started", true)
                putBoolean("needsPermission", false)
            }
            promise.resolve(map)
        } catch (e: Throwable) {
            promise.reject("E_INSTALL", e.message ?: "Failed to launch APK installer", e)
        }
    }

    @ReactMethod
    fun fileExists(filePath: String, promise: Promise) {
        try {
            val f = File(filePath)
            promise.resolve(f.exists() && f.isFile && f.length() > 0L)
        } catch (_: Throwable) {
            promise.resolve(false)
        }
    }

    @ReactMethod
    fun deleteFile(filePath: String, promise: Promise) {
        try {
            val updatesDir = getUpdatesDir().canonicalFile
            val target = File(filePath).canonicalFile
            if (!target.path.startsWith(updatesDir.path)) {
                promise.resolve(false)
                return
            }
            promise.resolve(if (target.exists()) target.delete() else false)
        } catch (_: Throwable) {
            promise.resolve(false)
        }
    }

    @ReactMethod
    fun cleanupUpdatesDir(keepFileName: String?, promise: Promise) {
        try {
            val dir = getUpdatesDir()
            var removed = 0
            dir.listFiles()?.forEach { file ->
                if (file.isFile && (keepFileName.isNullOrBlank() || file.name != keepFileName)) {
                    if (file.delete()) removed += 1
                }
            }
            promise.resolve(removed)
        } catch (_: Throwable) {
            promise.resolve(0)
        }
    }
}
