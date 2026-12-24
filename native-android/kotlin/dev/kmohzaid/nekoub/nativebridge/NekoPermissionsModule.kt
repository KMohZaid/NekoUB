package dev.kmohzaid.nekoub.nativebridge

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.PowerManager
import android.provider.Settings
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

/**
 * Optional Android permissions manager surfaced in NekoUB Settings -> Optional Permissions.
 *
 * Allows users to grant/manage:
 *  - All Files Access (`MANAGE_EXTERNAL_STORAGE` on Android 11+) so `.exec` & `.eval`
 *    can read/write `/storage/emulated/0` without `Permission denied`.
 *  - Scoped Media Access (`READ_MEDIA_IMAGES`/`VIDEO`/`AUDIO` on Android 13+).
 *  - Notifications (`POST_NOTIFICATIONS` on Android 13+).
 *  - Unrestricted Battery Optimization (`REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`).
 */
class NekoPermissionsModule(
    private val reactContext: ReactApplicationContext,
) : ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = "NekoPermissionsModule"

    private fun hasPerm(permission: String): Boolean =
        ContextCompat.checkSelfPermission(reactContext, permission) == PackageManager.PERMISSION_GRANTED

    private fun isAllFilesGranted(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            Environment.isExternalStorageManager()
        } else {
            hasPerm(Manifest.permission.READ_EXTERNAL_STORAGE) &&
                hasPerm(Manifest.permission.WRITE_EXTERNAL_STORAGE)
        }
    }

    private fun isMediaGranted(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            hasPerm(Manifest.permission.READ_MEDIA_IMAGES) &&
                hasPerm(Manifest.permission.READ_MEDIA_VIDEO) &&
                hasPerm(Manifest.permission.READ_MEDIA_AUDIO)
        } else {
            hasPerm(Manifest.permission.READ_EXTERNAL_STORAGE)
        }
    }

    private fun isNotificationsGranted(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            hasPerm(Manifest.permission.POST_NOTIFICATIONS)
        } else {
            true
        }
    }

    private fun isBatteryUnrestricted(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            val pm = reactContext.getSystemService(Context.POWER_SERVICE) as PowerManager
            pm.isIgnoringBatteryOptimizations(reactContext.packageName)
        } else {
            true
        }
    }

    private fun launchIntentSafe(primary: Intent, fallback: Intent? = null) {
        val activity = reactContext.currentActivity
        val startedPrimary = try {
            if (activity != null) {
                activity.startActivity(primary)
            } else {
                primary.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                reactContext.startActivity(primary)
            }
            true
        } catch (_: Throwable) {
            false
        }
        if (!startedPrimary && fallback != null) {
            if (activity != null) {
                activity.startActivity(fallback)
            } else {
                fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                reactContext.startActivity(fallback)
            }
        }
    }

    @ReactMethod
    fun getPermissionsStatus(promise: Promise) {
        try {
            val map = Arguments.createMap().apply {
                putBoolean("allFilesAccess", isAllFilesGranted())
                putBoolean("mediaAccess", isMediaGranted())
                putBoolean("notifications", isNotificationsGranted())
                putBoolean("batteryUnrestricted", isBatteryUnrestricted())
                putInt("sdkInt", Build.VERSION.SDK_INT)
            }
            promise.resolve(map)
        } catch (t: Throwable) {
            promise.reject("PERM_STATUS_ERROR", t.message ?: "Failed to read permissions", t)
        }
    }

    @ReactMethod
    fun requestAllFilesAccess(promise: Promise) {
        try {
            if (isAllFilesGranted()) {
                promise.resolve(true)
                return
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                val direct = Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION).apply {
                    data = Uri.parse("package:${reactContext.packageName}")
                }
                val fallback = Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION)
                launchIntentSafe(direct, fallback)
                promise.resolve(false)
            } else {
                val activity = reactContext.currentActivity
                if (activity != null) {
                    ActivityCompat.requestPermissions(
                        activity,
                        arrayOf(
                            Manifest.permission.READ_EXTERNAL_STORAGE,
                            Manifest.permission.WRITE_EXTERNAL_STORAGE,
                        ),
                        REQ_STORAGE_LEGACY,
                    )
                }
                promise.resolve(false)
            }
        } catch (t: Throwable) {
            promise.reject("PERM_ALL_FILES_ERROR", t.message ?: "Failed to open All Files Access settings", t)
        }
    }

    @ReactMethod
    fun requestMediaPermissions(promise: Promise) {
        try {
            if (isMediaGranted()) {
                promise.resolve(true)
                return
            }
            val activity = reactContext.currentActivity
            if (activity == null) {
                openAppSettingsInternal()
                promise.resolve(false)
                return
            }
            val perms = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                arrayOf(
                    Manifest.permission.READ_MEDIA_IMAGES,
                    Manifest.permission.READ_MEDIA_VIDEO,
                    Manifest.permission.READ_MEDIA_AUDIO,
                )
            } else {
                arrayOf(
                    Manifest.permission.READ_EXTERNAL_STORAGE,
                    Manifest.permission.WRITE_EXTERNAL_STORAGE,
                )
            }
            ActivityCompat.requestPermissions(activity, perms, REQ_MEDIA)
            promise.resolve(false)
        } catch (t: Throwable) {
            promise.reject("PERM_MEDIA_ERROR", t.message ?: "Failed to request media permissions", t)
        }
    }

    @ReactMethod
    fun requestNotifications(promise: Promise) {
        try {
            if (isNotificationsGranted()) {
                promise.resolve(true)
                return
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                val activity = reactContext.currentActivity
                if (activity != null) {
                    ActivityCompat.requestPermissions(
                        activity,
                        arrayOf(Manifest.permission.POST_NOTIFICATIONS),
                        REQ_NOTIFICATIONS,
                    )
                } else {
                    val intent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                        putExtra(Settings.EXTRA_APP_PACKAGE, reactContext.packageName)
                    }
                    launchIntentSafe(intent)
                }
            }
            promise.resolve(false)
        } catch (t: Throwable) {
            promise.reject("PERM_NOTIF_ERROR", t.message ?: "Failed to request notifications", t)
        }
    }

    @ReactMethod
    fun openAppSettings(promise: Promise) {
        try {
            openAppSettingsInternal()
            promise.resolve(null)
        } catch (t: Throwable) {
            promise.reject("PERM_APP_SETTINGS_ERROR", t.message ?: "Failed to open app settings", t)
        }
    }

    private fun openAppSettingsInternal() {
        val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
            data = Uri.parse("package:${reactContext.packageName}")
        }
        launchIntentSafe(intent)
    }

    companion object {
        private const val REQ_STORAGE_LEGACY = 42021
        private const val REQ_MEDIA = 42022
        private const val REQ_NOTIFICATIONS = 42023
    }
}
