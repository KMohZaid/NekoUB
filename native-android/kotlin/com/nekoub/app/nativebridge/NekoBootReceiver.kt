package com.nekoub.app.nativebridge

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.content.ContextCompat

class NekoBootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return
        if (action != Intent.ACTION_BOOT_COMPLETED && action != Intent.ACTION_MY_PACKAGE_REPLACED) {
            return
        }

        val prefs = context.getSharedPreferences(
            NekoForegroundService.PREFS_NAME,
            Context.MODE_PRIVATE,
        )
        val autoStart = prefs.getBoolean(NekoForegroundService.PREF_AUTO_START_ON_BOOT, false)
        if (!autoStart) return

        val serviceIntent = Intent(context, NekoForegroundService::class.java).apply {
            this.action = NekoForegroundService.ACTION_START
            putExtra(NekoForegroundService.EXTRA_TITLE, "NekoUB")
            putExtra(NekoForegroundService.EXTRA_TEXT, "Tap to reconnect userbot after reboot")
            putExtra(NekoForegroundService.EXTRA_CHANNEL_NAME, "NekoUB Userbot Service")
            putExtra(NekoForegroundService.EXTRA_KEEP_WAKELOCK, false)
        }

        try {
            ContextCompat.startForegroundService(context, serviceIntent)
        } catch (_: Throwable) {
            // Android 14/15 may block specialUse FGS start directly from BOOT_COMPLETED
            // unless battery optimization exemption is active; fail silently rather than crashing.
        }
    }
}
