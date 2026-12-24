package dev.kmohzaid.nekoub.nativebridge

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import com.facebook.react.ReactApplication
import java.lang.ref.WeakReference
import java.util.concurrent.atomic.AtomicBoolean

class NekoForegroundService : Service() {

    private var keepAliveWakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null

    override fun onCreate() {
        super.onCreate()
        activeInstance = WeakReference(this)
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        activeInstance = WeakReference(this)
        when (intent?.action) {
            ACTION_STOP -> {
                actionListener?.invoke("stop_requested")
                stopSelfClean()
                return START_NOT_STICKY
            }
            ACTION_NOTIFICATION_DISMISSED -> {
                if (running.get()) {
                    repostSelfNotification()
                }
                return START_STICKY
            }
            ACTION_RECONNECT -> {
                actionListener?.invoke("reconnect")
                updateOngoingNotification(latestTitle, "Reconnecting to Telegram…")
                return START_STICKY
            }
            ACTION_UPDATE -> {
                val title = intent.getStringExtra(EXTRA_TITLE) ?: latestTitle
                val text = intent.getStringExtra(EXTRA_TEXT) ?: latestText
                latestTitle = title
                latestText = text
                if (running.get()) {
                    updateOngoingNotification(title, text)
                }
                return START_STICKY
            }
            else -> {
                val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                val persistedKeepWakeLock = prefs.getBoolean(PREF_KEEP_WAKELOCK, true)
                val isStickyRestart = intent == null
                val isBootAutoStart = intent?.action == ACTION_BOOT_AUTOSTART

                val title = intent?.getStringExtra(EXTRA_TITLE) ?: latestTitle
                val text = intent?.getStringExtra(EXTRA_TEXT)
                    ?: if (isStickyRestart || isBootAutoStart) "Reconnecting userbot in background…" else latestText
                val channelName = intent?.getStringExtra(EXTRA_CHANNEL_NAME) ?: latestChannelName
                val keepWakeLock = if (intent != null && intent.hasExtra(EXTRA_KEEP_WAKELOCK)) {
                    intent.getBooleanExtra(EXTRA_KEEP_WAKELOCK, persistedKeepWakeLock)
                } else {
                    persistedKeepWakeLock
                }

                latestTitle = title
                latestText = text
                latestChannelName = channelName
                latestKeepWakeLock = keepWakeLock
                prefs.edit().putBoolean(PREF_KEEP_WAKELOCK, keepWakeLock).apply()

                ensureChannel(this, channelName)
                val notification = buildNotification(this, title, text)
                startForegroundCompat(notification)
                updateKeepAliveLocks(keepWakeLock)

                val wasRunning = running.getAndSet(true)
                if (!wasRunning) {
                    actionListener?.invoke("started")
                }

                // If Android restarted the START_STICKY service after OOM or boot auto-start
                // without an Activity, warm up ReactHost headless so the singleton engine starts.
                if (isStickyRestart || isBootAutoStart) {
                    ensureReactHostStartedHeadless()
                }
                return START_STICKY
            }
        }
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        // Keep foreground service & notification alive even if user swipes app from Recents
        if (running.get()) {
            repostSelfNotification()
        }
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        releaseKeepAliveLocks()
        activeInstance = null
        val wasRunning = running.getAndSet(false)
        if (wasRunning) {
            actionListener?.invoke("stopped")
        }
        super.onDestroy()
    }

    private fun ensureReactHostStartedHeadless() {
        Handler(Looper.getMainLooper()).post {
            try {
                val app = application as? ReactApplication ?: return@post
                app.reactHost?.start()
            } catch (_: Throwable) {
                // Best effort; opening the app will also start ReactHost
            }
        }
    }

    private fun repostSelfNotification() {
        try {
            ensureChannel(this, latestChannelName)
            val notification = buildNotification(this, latestTitle, latestText)
            try {
                startForegroundCompat(notification)
            } catch (_: Throwable) {
                // Fall through to NotificationManager.notify
            }
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.notify(NOTIFICATION_ID, notification)
        } catch (_: Throwable) {
            // Best effort
        }
    }

    private fun stopSelfClean() {
        releaseKeepAliveLocks()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE)
        } else {
            @Suppress("DEPRECATION")
            stopForeground(true)
        }
        val wasRunning = running.getAndSet(false)
        if (wasRunning) {
            actionListener?.invoke("stopped")
        }
        stopSelf()
    }

    private fun startForegroundCompat(notification: Notification) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            ServiceCompat.startForeground(
                this,
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE,
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    private fun updateOngoingNotification(title: String, text: String) {
        ensureChannel(this, latestChannelName)
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.notify(NOTIFICATION_ID, buildNotification(this, title, text))
    }

    private fun updateKeepAliveLocks(enabled: Boolean) {
        if (!enabled) {
            releaseKeepAliveLocks()
            return
        }
        try {
            if (keepAliveWakeLock == null || keepAliveWakeLock?.isHeld != true) {
                val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
                keepAliveWakeLock = pm.newWakeLock(
                    PowerManager.PARTIAL_WAKE_LOCK,
                    "NekoUB:KeepAliveWakeLock",
                ).apply {
                    setReferenceCounted(false)
                    acquire()
                }
            }
            wakeLockHeldFlag.set(keepAliveWakeLock?.isHeld == true)
        } catch (_: Throwable) {
            wakeLockHeldFlag.set(false)
        }

        try {
            if (wifiLock == null || wifiLock?.isHeld != true) {
                val wm = applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
                if (wm != null) {
                    val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        WifiManager.WIFI_MODE_FULL_LOW_LATENCY
                    } else {
                        @Suppress("DEPRECATION")
                        WifiManager.WIFI_MODE_FULL_HIGH_PERF
                    }
                    wifiLock = wm.createWifiLock(mode, "NekoUB:WifiLock").apply {
                        setReferenceCounted(false)
                        acquire()
                    }
                }
            }
            wifiLockHeldFlag.set(wifiLock?.isHeld == true)
        } catch (_: Throwable) {
            wifiLockHeldFlag.set(false)
        }
    }

    private fun releaseKeepAliveLocks() {
        try {
            keepAliveWakeLock?.let { if (it.isHeld) it.release() }
        } catch (_: Throwable) {
        } finally {
            keepAliveWakeLock = null
            wakeLockHeldFlag.set(false)
        }

        try {
            wifiLock?.let { if (it.isHeld) it.release() }
        } catch (_: Throwable) {
        } finally {
            wifiLock = null
            wifiLockHeldFlag.set(false)
        }
    }

    companion object {
        private const val LEGACY_CHANNEL_ID = "nekoub_service"
        const val CHANNEL_ID = "nekoub_service_v2"
        const val NOTIFICATION_ID = 42001

        const val ACTION_START = "dev.kmohzaid.nekoub.action.START"
        const val ACTION_BOOT_AUTOSTART = "dev.kmohzaid.nekoub.action.BOOT_AUTOSTART"
        const val ACTION_UPDATE = "dev.kmohzaid.nekoub.action.UPDATE"
        const val ACTION_RECONNECT = "dev.kmohzaid.nekoub.action.RECONNECT"
        const val ACTION_STOP = "dev.kmohzaid.nekoub.action.STOP"
        const val ACTION_NOTIFICATION_DISMISSED = "dev.kmohzaid.nekoub.action.NOTIFICATION_DISMISSED"

        const val EXTRA_TITLE = "title"
        const val EXTRA_TEXT = "text"
        const val EXTRA_CHANNEL_NAME = "channelName"
        const val EXTRA_KEEP_WAKELOCK = "keepWakeLock"

        const val PREFS_NAME = "nekoub_prefs"
        const val PREF_AUTO_START_ON_BOOT = "autoStartOnBoot"
        const val PREF_KEEP_WAKELOCK = "keepWakeLock"

        val running = AtomicBoolean(false)
        private val wakeLockHeldFlag = AtomicBoolean(false)
        private val wifiLockHeldFlag = AtomicBoolean(false)

        @Volatile
        private var activeInstance: WeakReference<NekoForegroundService>? = null

        @Volatile
        var latestTitle: String = "NekoUB"

        @Volatile
        var latestText: String = "Userbot active"

        @Volatile
        var latestChannelName: String = "NekoUB Userbot Service"

        @Volatile
        var latestKeepWakeLock: Boolean = true

        @Volatile
        var actionListener: ((String) -> Unit)? = null

        fun isKeepAliveLockHeld(): Boolean = wakeLockHeldFlag.get()

        fun isWifiLockHeld(): Boolean = wifiLockHeldFlag.get()

        fun ensureChannel(context: Context, channelName: String) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
                try {
                    if (nm.getNotificationChannel(LEGACY_CHANNEL_ID) != null) {
                        nm.deleteNotificationChannel(LEGACY_CHANNEL_ID)
                    }
                } catch (_: Throwable) {
                    // Best effort cleanup of v1 channel
                }
                val existing = nm.getNotificationChannel(CHANNEL_ID)
                if (existing == null || existing.name?.toString() != channelName) {
                    val channel = NotificationChannel(
                        CHANNEL_ID,
                        channelName,
                        NotificationManager.IMPORTANCE_DEFAULT,
                    ).apply {
                        description = "Keeps the NekoUB Telegram userbot connected in the background"
                        setSound(null, null)
                        setShowBadge(false)
                        enableLights(false)
                        enableVibration(false)
                        lockscreenVisibility = Notification.VISIBILITY_PUBLIC
                    }
                    nm.createNotificationChannel(channel)
                }
            }
        }

        private fun resolveSmallIcon(context: Context): Int {
            val customIcon = context.resources.getIdentifier("ic_stat_nekoub", "drawable", context.packageName)
            if (customIcon != 0) return customIcon
            val appIcon = context.applicationInfo.icon
            if (appIcon != 0) return appIcon
            return android.R.drawable.stat_notify_sync
        }

        fun buildNotification(context: Context, title: String, text: String): Notification {
            val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)?.apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
            val piFlags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            val contentPendingIntent = launchIntent?.let {
                PendingIntent.getActivity(context, 100, it, piFlags)
            }

            val reconnectIntent = Intent(context, NekoForegroundService::class.java).apply {
                action = ACTION_RECONNECT
            }
            val reconnectPendingIntent = PendingIntent.getService(context, 101, reconnectIntent, piFlags)

            val stopIntent = Intent(context, NekoForegroundService::class.java).apply {
                action = ACTION_STOP
            }
            val stopPendingIntent = PendingIntent.getService(context, 102, stopIntent, piFlags)

            // BroadcastReceiver avoids Android 14+ BackgroundServiceStartNotAllowedException on swipe-dismiss
            val dismissedIntent = Intent(context, NekoNotificationDismissReceiver::class.java).apply {
                action = ACTION_NOTIFICATION_DISMISSED
            }
            val dismissedPendingIntent = PendingIntent.getBroadcast(context, 103, dismissedIntent, piFlags)

            val notification = NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(resolveSmallIcon(context))
                .setContentTitle(title)
                .setContentText(text)
                .setStyle(NotificationCompat.BigTextStyle().bigText(text))
                .setOngoing(true)
                .setAutoCancel(false)
                .setOnlyAlertOnce(true)
                .setSilent(true)
                .setShowWhen(false)
                .setCategory(NotificationCompat.CATEGORY_SERVICE)
                .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
                .setDeleteIntent(dismissedPendingIntent)
                .apply {
                    if (contentPendingIntent != null) {
                        setContentIntent(contentPendingIntent)
                    }
                }
                .addAction(0, "Reconnect", reconnectPendingIntent)
                .addAction(0, "Stop", stopPendingIntent)
                .build()

            notification.flags = notification.flags or
                Notification.FLAG_ONGOING_EVENT or
                Notification.FLAG_NO_CLEAR

            return notification
        }

        fun repostOngoingNotification(context: Context) {
            if (!running.get()) return
            val service = activeInstance?.get()
            if (service != null) {
                service.repostSelfNotification()
                return
            }
            try {
                ensureChannel(context, latestChannelName)
                val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
                nm.notify(NOTIFICATION_ID, buildNotification(context, latestTitle, latestText))
            } catch (_: Throwable) {
                // Best effort
            }
        }
    }
}
