package dev.kmohzaid.nekoub.nativebridge

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.ThreadFactory
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class NekoForegroundModule(
    private val reactContext: ReactApplicationContext,
) : ReactContextBaseJavaModule(reactContext) {

    private val commandWakeLocks = ConcurrentHashMap<String, PowerManager.WakeLock>()
    private val bgTimerFutures = ConcurrentHashMap<Int, ScheduledFuture<*>>()
    private val timerThreadCounter = AtomicInteger(1)
    private val bgTimerExecutor = ScheduledThreadPoolExecutor(
        2,
        ThreadFactory { runnable ->
            Thread(runnable, "NekoBgTimer-${timerThreadCounter.getAndIncrement()}").apply {
                isDaemon = true
            }
        },
    ).apply {
        removeOnCancelPolicy = true
    }
    private val activeHeadlessTaskId = AtomicInteger(-1)
    @Volatile
    private var bgTickWakeLock: PowerManager.WakeLock? = null

    init {
        NekoForegroundService.actionListener = { action ->
            if (action == "stopped" || action == "stop_requested") {
                stopKeepAliveHeadlessTask()
            } else if (action == "started") {
                startKeepAliveHeadlessTask()
            }
            emitServiceAction(action)
        }
        if (NekoForegroundService.running.get()) {
            startKeepAliveHeadlessTask()
        }
    }

    override fun getName(): String = "NekoForegroundModule"

    override fun invalidate() {
        NekoForegroundService.actionListener = null
        stopKeepAliveHeadlessTask()
        cancelAllBgTimers()
        bgTimerExecutor.shutdownNow()
        releaseAllCommandWakeLocks()
        releaseBgTickWakeLock()
        super.invalidate()
    }

    /**
     * Keeps React Native's JavaTimerManager awake when MainActivity is paused/backgrounded
     * by registering a persistent HeadlessJS task (`timeout = 0`, `allowedInForeground = true`).
     */
    private fun startKeepAliveHeadlessTask() {
        UiThreadUtil.runOnUiThread {
            try {
                if (activeHeadlessTaskId.get() > 0) return@runOnUiThread
                if (!reactContext.hasActiveReactInstance()) return@runOnUiThread
                val taskConfig = HeadlessJsTaskConfig(
                    HEADLESS_KEEPALIVE_TASK,
                    Arguments.createMap(),
                    0L,
                    true,
                )
                val id = HeadlessJsTaskContext.getInstance(reactContext).startTask(taskConfig)
                activeHeadlessTaskId.set(id)
            } catch (_: Throwable) {
                // Non-fatal; native ScheduledThreadPoolExecutor timers still keep JS alive
            }
        }
    }

    private fun stopKeepAliveHeadlessTask() {
        val taskId = activeHeadlessTaskId.getAndSet(-1)
        if (taskId <= 0) return
        UiThreadUtil.runOnUiThread {
            try {
                HeadlessJsTaskContext.getInstance(reactContext).finishTask(taskId)
            } catch (_: Throwable) {
                // Already finished or context destroyed
            }
        }
    }

    private fun pulseBgTickWakeLock() {
        if (!NekoForegroundService.running.get()) return
        // Skip redundant binder IPC when persistent keep-alive WakeLock is already held
        if (NekoForegroundService.isKeepAliveLockHeld()) return
        try {
            var lock = bgTickWakeLock
            if (lock == null) {
                val pm = reactContext.getSystemService(Context.POWER_SERVICE) as PowerManager
                lock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "NekoUB:BgTimerTick").apply {
                    setReferenceCounted(false)
                }
                bgTickWakeLock = lock
            }
            lock.acquire(4_000L)
        } catch (_: Throwable) {
            // Non-fatal
        }
    }

    private fun releaseBgTickWakeLock() {
        try {
            bgTickWakeLock?.let { if (it.isHeld) it.release() }
        } catch (_: Throwable) {
        } finally {
            bgTickWakeLock = null
        }
    }

    private fun fireBgTimer(timerId: Int) {
        if (!reactContext.hasActiveReactInstance()) return
        try {
            pulseBgTickWakeLock()
            // Direct Bridgeless fast-path (avoids Proxy.newProxyInstance allocation per timer tick)
            reactContext.emitDeviceEvent(EVENT_BG_TIMER_FIRE, timerId)
        } catch (_: Throwable) {
            // React instance tearing down
        }
    }

    @ReactMethod
    fun scheduleBgTimer(timerId: Int, delayMs: Double, repeat: Boolean) {
        bgTimerFutures.remove(timerId)?.cancel(false)
        val clampedDelay = if (delayMs.isFinite()) delayMs.toLong().coerceAtLeast(0L) else 0L
        try {
            val future = if (repeat) {
                val period = maxOf(1L, clampedDelay)
                bgTimerExecutor.scheduleAtFixedRate(
                    { fireBgTimer(timerId) },
                    period,
                    period,
                    TimeUnit.MILLISECONDS,
                )
            } else {
                bgTimerExecutor.schedule(
                    {
                        bgTimerFutures.remove(timerId)
                        fireBgTimer(timerId)
                    },
                    clampedDelay,
                    TimeUnit.MILLISECONDS,
                )
            }
            bgTimerFutures[timerId] = future
        } catch (_: Throwable) {
            // Executor shutting down
        }
    }

    @ReactMethod
    fun cancelBgTimer(timerId: Int) {
        bgTimerFutures.remove(timerId)?.cancel(false)
    }

    private fun cancelAllBgTimers() {
        val ids = bgTimerFutures.keys.toList()
        for (id in ids) {
            bgTimerFutures.remove(id)?.cancel(false)
        }
    }

    private fun emitServiceAction(action: String) {
        if (!reactContext.hasActiveReactInstance()) return
        try {
            reactContext.emitDeviceEvent(EVENT_SERVICE_ACTION, action)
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
                true
            }

            requestNotificationPermissionIfNeeded()

            val intent = Intent(reactContext, NekoForegroundService::class.java).apply {
                action = NekoForegroundService.ACTION_START
                putExtra(NekoForegroundService.EXTRA_TITLE, title)
                putExtra(NekoForegroundService.EXTRA_TEXT, text)
                putExtra(NekoForegroundService.EXTRA_CHANNEL_NAME, channelName)
                putExtra(NekoForegroundService.EXTRA_KEEP_WAKELOCK, keepWakeLock)
            }
            ContextCompat.startForegroundService(reactContext, intent)
            startKeepAliveHeadlessTask()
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
            stopKeepAliveHeadlessTask()
            releaseAllCommandWakeLocks()
            releaseBgTickWakeLock()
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
    fun getBackgroundDiagnostics(promise: Promise) {
        try {
            val pm = reactContext.getSystemService(Context.POWER_SERVICE) as PowerManager
            val batteryIgnored = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                pm.isIgnoringBatteryOptimizations(reactContext.packageName)
            } else {
                true
            }
            val powerSaveMode = pm.isPowerSaveMode
            val restrictBg = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                val cm = reactContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
                cm?.restrictBackgroundStatus ?: ConnectivityManager.RESTRICT_BACKGROUND_STATUS_DISABLED
            } else {
                1
            }

            val result = Arguments.createMap().apply {
                putBoolean("fgServiceRunning", NekoForegroundService.running.get())
                putBoolean("batteryOptimizationIgnored", batteryIgnored)
                putBoolean("wakeLockHeld", NekoForegroundService.isKeepAliveLockHeld())
                putBoolean("wifiLockHeld", NekoForegroundService.isWifiLockHeld())
                putBoolean("powerSaveMode", powerSaveMode)
                putInt("restrictBackgroundStatus", restrictBg)
                putInt("headlessTaskId", activeHeadlessTaskId.get())
            }
            promise.resolve(result)
        } catch (t: Throwable) {
            promise.reject("DIAG_ERROR", t.message ?: "Failed to query background diagnostics", t)
        }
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
        const val EVENT_BG_TIMER_FIRE = "NekoBgTimerFire"
        const val HEADLESS_KEEPALIVE_TASK = "NekoUBKeepAlive"
        private const val MIN_WAKELOCK_MS = 1_000L
        private const val MAX_WAKELOCK_MS = 600_000L // 10 min safety ceiling
        private const val REQ_POST_NOTIFICATIONS = 42013
    }
}
