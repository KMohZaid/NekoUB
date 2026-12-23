package com.nekoub.app.nativebridge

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
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import java.util.concurrent.atomic.AtomicBoolean

class NekoForegroundService : Service() {

    private var keepAliveWakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                actionListener?.invoke("stop_requested")
                stopSelfClean()
                return START_NOT_STICKY
            }
            ACTION_NOTIFICATION_DISMISSED -> {
                // Android 14+ allows swiping ongoing FGS notifications; immediately re-post
                // silently while the userbot is running so the status notification stays pinned.
                if (running.get()) {
                    try {
                        ensureChannel(latestChannelName)
                        val notification = buildNotification(latestTitle, latestText)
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
                val title = intent?.getStringExtra(EXTRA_TITLE) ?: latestTitle
                val text = intent?.getStringExtra(EXTRA_TEXT) ?: latestText
                val channelName = intent?.getStringExtra(EXTRA_CHANNEL_NAME) ?: latestChannelName
                val keepWakeLock = intent?.getBooleanExtra(EXTRA_KEEP_WAKELOCK, latestKeepWakeLock)
                    ?: latestKeepWakeLock

                latestTitle = title
                latestText = text
                latestChannelName = channelName
                latestKeepWakeLock = keepWakeLock

                ensureChannel(channelName)
                val notification = buildNotification(title, text)
                startForegroundCompat(notification)
                updateKeepAliveLocks(keepWakeLock)

                val wasRunning = running.getAndSet(true)
                if (!wasRunning) {
                    actionListener?.invoke("started")
                }
                return START_STICKY
            }
        }
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        // Keep foreground service & notification alive even if user swipes app from Recents
        if (running.get()) {
            try {
                ensureChannel(latestChannelName)
                val notification = buildNotification(latestTitle, latestText)
                startForegroundCompat(notification)
            } catch (_: Throwable) {
                // Best effort
            }
        }
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        releaseKeepAliveLocks()
        val wasRunning = running.getAndSet(false)
        if (wasRunning) {
            actionListener?.invoke("stopped")
        }
        super.onDestroy()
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

    private fun ensureChannel(channelName: String) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val existing = nm.getNotificationChannel(CHANNEL_ID)
            if (existing == null || existing.name?.toString() != channelName) {
                val channel = NotificationChannel(
                    CHANNEL_ID,
                    channelName,
                    NotificationManager.IMPORTANCE_LOW,
                ).apply {
                    description = "Keeps the NekoUB Telegram userbot connected in the background"
                    setShowBadge(false)
                    enableLights(false)
                    enableVibration(false)
                    lockscreenVisibility = Notification.VISIBILITY_PUBLIC
                }
                nm.createNotificationChannel(channel)
            }
        }
    }

    private fun resolveSmallIcon(): Int {
        val customIcon = resources.getIdentifier("ic_stat_nekoub", "drawable", packageName)
        if (customIcon != 0) return customIcon
        val appIcon = applicationInfo.icon
        if (appIcon != 0) return appIcon
        return android.R.drawable.stat_notify_sync
    }

    private fun buildNotification(title: String, text: String): Notification {
        val launchIntent = packageManager.getLaunchIntentForPackage(packageName)?.apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val piFlags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        val contentPendingIntent = launchIntent?.let {
            PendingIntent.getActivity(this, 100, it, piFlags)
        }

        val reconnectIntent = Intent(this, NekoForegroundService::class.java).apply {
            action = ACTION_RECONNECT
        }
        val reconnectPendingIntent = PendingIntent.getService(this, 101, reconnectIntent, piFlags)

        val stopIntent = Intent(this, NekoForegroundService::class.java).apply {
            action = ACTION_STOP
        }
        val stopPendingIntent = PendingIntent.getService(this, 102, stopIntent, piFlags)

        val dismissedIntent = Intent(this, NekoForegroundService::class.java).apply {
            action = ACTION_NOTIFICATION_DISMISSED
        }
        val dismissedPendingIntent = PendingIntent.getService(this, 103, dismissedIntent, piFlags)

        val notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(resolveSmallIcon())
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setOngoing(true)
            .setAutoCancel(false)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setShowWhen(false)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setPriority(NotificationCompat.PRIORITY_LOW)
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

    private fun updateOngoingNotification(title: String, text: String) {
        ensureChannel(latestChannelName)
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.notify(NOTIFICATION_ID, buildNotification(title, text))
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
        } catch (_: Throwable) {
            // Non-fatal if device policy restricts persistent wakelock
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
        } catch (_: Throwable) {
            // Non-fatal
        }
    }

    private fun releaseKeepAliveLocks() {
        try {
            keepAliveWakeLock?.let { if (it.isHeld) it.release() }
        } catch (_: Throwable) {
        } finally {
            keepAliveWakeLock = null
        }

        try {
            wifiLock?.let { if (it.isHeld) it.release() }
        } catch (_: Throwable) {
        } finally {
            wifiLock = null
        }
    }

    companion object {
        const val CHANNEL_ID = "nekoub_service"
        const val NOTIFICATION_ID = 42001

        const val ACTION_START = "com.nekoub.app.action.START"
        const val ACTION_UPDATE = "com.nekoub.app.action.UPDATE"
        const val ACTION_RECONNECT = "com.nekoub.app.action.RECONNECT"
        const val ACTION_STOP = "com.nekoub.app.action.STOP"
        const val ACTION_NOTIFICATION_DISMISSED = "com.nekoub.app.action.NOTIFICATION_DISMISSED"

        const val EXTRA_TITLE = "title"
        const val EXTRA_TEXT = "text"
        const val EXTRA_CHANNEL_NAME = "channelName"
        const val EXTRA_KEEP_WAKELOCK = "keepWakeLock"

        const val PREFS_NAME = "nekoub_prefs"
        const val PREF_AUTO_START_ON_BOOT = "autoStartOnBoot"

        val running = AtomicBoolean(false)

        @Volatile
        var latestTitle: String = "NekoUB"

        @Volatile
        var latestText: String = "Userbot active"

        @Volatile
        var latestChannelName: String = "NekoUB Userbot Service"

        @Volatile
        var latestKeepWakeLock: Boolean = false

        @Volatile
        var actionListener: ((String) -> Unit)? = null
    }
}
