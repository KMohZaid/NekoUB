package dev.kmohzaid.nekoub.nativebridge

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * Re-posts NekoUB's ongoing foreground notification immediately if the user swipes it away
 * on Android 14/15/16. Using a BroadcastReceiver instead of `PendingIntent.getService`
 * avoids Android 14+ `BackgroundServiceStartNotAllowedException` when NekoUB is backgrounded.
 */
class NekoNotificationDismissReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        if (intent?.action != NekoForegroundService.ACTION_NOTIFICATION_DISMISSED) return
        if (!NekoForegroundService.running.get()) return
        NekoForegroundService.repostOngoingNotification(context.applicationContext)
    }
}
