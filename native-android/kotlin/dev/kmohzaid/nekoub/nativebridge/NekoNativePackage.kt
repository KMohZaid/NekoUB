package dev.kmohzaid.nekoub.nativebridge

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

class NekoNativePackage : ReactPackage {
    override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
        listOf(
            NekoCryptoModule(reactContext),
            NekoTcpModule(reactContext),
            NekoPythonModule(reactContext),
            NekoPermissionsModule(reactContext),
            NekoMediaModule(reactContext),
            NekoShellModule(reactContext),
            NekoForegroundModule(reactContext),
            NekoUpdaterModule(reactContext),
        )

    override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
        emptyList()
}
