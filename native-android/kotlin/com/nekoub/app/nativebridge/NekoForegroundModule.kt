package com.nekoub.app.nativebridge

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.util.concurrent.ConcurrentHashMap

class NekoForegroundModule(
    private val reactContext: ReactApplicationContext,
) : ReactContextBaseJavaModule(reactContext) {

    private val commandWakeLocks = ConcurrentHashMap<String, PowerManager.WakeLock>()

    init {
        NekoForegroundService.actionListener = { action ->
            emitServiceAction(action)
        }
    }

    override fun getName(): String = "NekoForegroundModule"

    override fun invalidate() {
        NekoForegroundService.actionListener = null
        releaseAllCommandWakeLocks()
        super.invalidate()
    }

    private fun emitServiceAction(action: String) {
        if (!reactContext.hasActiveReactInstance()) return
        try {
            reactContext
                .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                .emit(EVENT_SERVICE_ACTION, action)
        } catch (_: Throwable) {
            // React instance tearing down
        }
    }

    @ReactMethod
    fun addListener(eventName: String) {
        // Required for React Native NativeEventEmitter
    }

    @ReactMethod
    fun removeListeners(count: Int) {
        // Required for React Native NativeEventEmitter
    }

    @ReactMethod
    fun start(options: ReadableMap, promise: Promise) {
        try {
            val title = if (options.hasKey("title") && !options.isNull("title")) {
                options.getString("title") ?: "NekoUB"
            } else {
                "NekoUB"
            }
            val text = if (options.hasKey("text") && !options.isNull("text")) {
                options.getString("text") ?: "Userbot active"
            } else {
                "Userbot active"
            }
            val channelName = if (options.hasKey("channelName") && !options.isNull("channelName")) {
                options.getString("channelName") ?: "NekoUB Userbot Service"
            } else {
                "NekoUB Userbot Service"
            }
            val keepWakeLock = if (options.hasKey("keepWakeLock") && !options.isNull("keepWakeLock")) {
                options.getBoolean("keepWakeLock")
            } else {
                false
            }

            // Prompt POST_NOTIFICATIONS on Android 13+ if activity is foreground & not granted yet
            requestNotificationPermissionIfNeeded()

            val intent = Intent(reactContext, NekoForegroundService::class.java).apply {
                action = NekoForegroundService.ACTION_START
                putExtra(NekoForegroundService.EXTRA_TITLE, title)
                putExtra(NekoForegroundService.EXTRA_TEXT, text)
                putExtra(NekoForegroundService.EXTRA_CHANNEL_NAME, channelName)
                putExtra(NekoForegroundService.EXTRA_KEEP_WAKELOCK, keepWakeLock)
            }
            ContextCompat.startForegroundService(reactContext, intent)
            promise.resolve(null)
        } catch (t: Throwable) {
            promise.reject("FGS_START_ERROR", t.message ?: "Failed to start foreground service", t)
        }
    }

    @ReactMethod
    fun stop(promise: Promise) {
        try {
            val intent = Intent(reactContext, NekoForegroundService::class.java).apply {
                action = NekoForegroundService.ACTION_STOP
            }
            if (NekoForegroundService.running.get()) {
                reactContext.startService(intent)
            } else {
                reactContext.stopService(intent)
            }
            releaseAllCommandWakeLocks()
            promise.resolve(null)
        } catch (t: Throwable) {
            promise.reject("FGS_STOP_ERROR", t.message ?: "Failed to stop foreground service", t)
        }
    }

    @ReactMethod
    fun isRunning(promise: Promise) {
        promise.resolve(NekoForegroundService.running.get())
    }

    @ReactMethod
    fun updateNotification(title: String, text: String, promise: Promise) {
        try {
            NekoForegroundService.latestTitle = title
            NekoForegroundService.latestText = text
            if (NekoForegroundService.running.get()) {
                val intent = Intent(reactContext, NekoForegroundService::class.java).apply {
                    action = NekoForegroundService.ACTION_UPDATE
                    putExtra(NekoForegroundService.EXTRA_TITLE, title)
                    putExtra(NekoForegroundService.EXTRA_TEXT, text)
                }
                reactContext.startService(intent)
            }
            promise.resolve(null)
        } catch (t: Throwable) {
            promise.reject("FGS_UPDATE_ERROR", t.message ?: "Failed to update notification", t)
        }
    }

    @ReactMethod
    fun isBatteryOptimizationIgnored(promise: Promise) {
        try {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
                promise.resolve(true)
                return
            }
            val pm = reactContext.getSystemService(Context.POWER_SERVICE) as PowerManager
            promise.resolve(pm.isIgnoringBatteryOptimizations(reactContext.packageName))
        } catch (t: Throwable) {
            promise.reject("BATTERY_CHECK_ERROR", t.message ?: "Failed to check battery optimization", t)
        }
    }

    @ReactMethod
    fun requestBatteryOptimizationExemption(promise: Promise) {
        try {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
                promise.resolve(null)
                return
            }
            val pm = reactContext.getSystemService(Context.POWER_SERVICE) as PowerManager
            if (pm.isIgnoringBatteryOptimizations(reactContext.packageName)) {
                promise.resolve(null)
                return
            }

            val directIntent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                data = Uri.parse("package:${reactContext.packageName}")
            }
            val fallbackIntent = Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)

            val activity = reactContext.currentActivity
            val launched = try {
                if (activity != null) {
                    activity.startActivity(directIntent)
                } else {
                    directIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    reactContext.startActivity(directIntent)
                }
                true
            } catch (_: Throwable) {
                false
            }

            if (!launched) {
                if (activity != null) {
                    activity.startActivity(fallbackIntent)
                } else {
                    fallbackIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    reactContext.startActivity(fallbackIntent)
                }
            }
            promise.resolve(null)
        } catch (t: Throwable) {
            promise.reject("BATTERY_REQUEST_ERROR", t.message ?: "Failed to open battery settings", t)
        }
    }

    @ReactMethod
    fun acquireCommandWakeLock(tag: String, timeoutMs: Double, promise: Promise) {
        try {
            val safeTag = tag.ifBlank { "cmd" }
            val clampedTimeout = timeoutMs.toLong().coerceIn(MIN_WAKELOCK_MS, MAX_WAKELOCK_MS)
            val pm = reactContext.getSystemService(Context.POWER_SERVICE) as PowerManager

            commandWakeLocks.remove(safeTag)?.let { existing ->
                try {
                    if (existing.isHeld) existing.release()
                } catch (_: Throwable) {
                }
            }

            val lock = pm.newWakeLock(
                PowerManager.PARTIAL_WAKE_LOCK,
                "NekoUB:Cmd:$safeTag",
            ).apply {
                setReferenceCounted(false)
                acquire(clampedTimeout)
            }
            commandWakeLocks[safeTag] = lock
            promise.resolve(null)
        } catch (t: Throwable) {
            promise.reject("WAKELOCK_ACQUIRE_ERROR", t.message ?: "Failed to acquire wakelock", t)
        }
    }

    @ReactMethod
    fun releaseCommandWakeLock(tag: String, promise: Promise) {
        try {
            val safeTag = tag.ifBlank { "cmd" }
            commandWakeLocks.remove(safeTag)?.let { lock ->
                try {
                    if (lock.isHeld) lock.release()
                } catch (_: Throwable) {
                }
            }
            promise.resolve(null)
        } catch (t: Throwable) {
            promise.reject("WAKELOCK_RELEASE_ERROR", t.message ?: "Failed to release wakelock", t)
        }
    }

    @ReactMethod
    fun setAutoStartOnBoot(enabled: Boolean, promise: Promise) {
        try {
            reactContext
                .getSharedPreferences(NekoForegroundService.PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putBoolean(NekoForegroundService.PREF_AUTO_START_ON_BOOT, enabled)
                .apply()
            promise.resolve(null)
        } catch (t: Throwable) {
            promise.reject("BOOT_PREF_ERROR", t.message ?: "Failed to save boot preference", t)
        }
    }

    @ReactMethod
    fun requestNotificationPermission(promise: Promise) {
        try {
            val granted = requestNotificationPermissionIfNeeded()
            promise.resolve(granted)
        } catch (t: Throwable) {
            promise.reject("NOTIF_PERM_ERROR", t.message ?: "Failed to request notification permission", t)
        }
    }

    private fun requestNotificationPermissionIfNeeded(): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return true
        val alreadyGranted = ContextCompat.checkSelfPermission(
            reactContext,
            Manifest.permission.POST_NOTIFICATIONS,
        ) == PackageManager.PERMISSION_GRANTED
        if (alreadyGranted) return true

        val activity = reactContext.currentActivity
        if (activity != null) {
            ActivityCompat.requestPermissions(
                activity,
                arrayOf(Manifest.permission.POST_NOTIFICATIONS),
                REQ_POST_NOTIFICATIONS,
            )
        }
        return false
    }

    private fun releaseAllCommandWakeLocks() {
        val keys = commandWakeLocks.keys.toList()
        for (key in keys) {
            commandWakeLocks.remove(key)?.let { lock ->
                try {
                    if (lock.isHeld) lock.release()
                } catch (_: Throwable) {
                }
            }
        }
    }

    companion object {
        const val EVENT_SERVICE_ACTION = "NekoForegroundAction"
        private const val MIN_WAKELOCK_MS = 1_000L
        private const val MAX_WAKELOCK_MS = 600_000L // 10 min safety ceiling
        private const val REQ_POST_NOTIFICATIONS = 42013
    }
}
