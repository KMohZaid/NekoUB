package dev.kmohzaid.nekoub.nativebridge

import android.content.Context
import android.net.TrafficStats
import android.os.PowerManager
import android.util.Base64
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.io.IOException
import java.net.InetSocketAddress
import java.net.Socket
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Direct native Android TCP socket bridge for MTProto (`dc.ipAddress:dc.port`).
 *
 * Why this replaces web.telegram.org WebSocket gateway as NekoUB's primary transport:
 *  - Connects straight to Telegram's MTProto DC IP:443 with `TCP_NODELAY` & `SO_KEEPALIVE`
 *    (zero web.telegram.org WebSocket gateway middleman or OkHttp dispatcher quirks).
 *  - Dedicated per-socket reader thread & sequential single-thread writer executor guarantee
 *    strictly ordered byte streams (essential for stateful AES-256-CTR obfuscation) and
 *    immediate `IOException` propagation on half-open / broken pipes.
 *  - Pulses a short `PARTIAL_WAKE_LOCK` on incoming TCP packets if persistent keep-alive
 *    WakeLock is disabled, keeping Hermes awake until the update & reply RPC complete.
 */
class NekoTcpModule(
    private val reactContext: ReactApplicationContext,
) : ReactContextBaseJavaModule(reactContext) {

    private class ManagedSocket(
        val id: Int,
        val socket: Socket,
        val writer: ExecutorService,
        val closed: AtomicBoolean = AtomicBoolean(false),
    )

    private val sockets = ConcurrentHashMap<Int, ManagedSocket>()
    private val connectExecutor: ExecutorService = Executors.newCachedThreadPool { r ->
        Thread(r, "NekoTcpConnect").apply { isDaemon = true }
    }
    @Volatile
    private var rxWakeLock: PowerManager.WakeLock? = null

    override fun getName(): String = "NekoTcpModule"

    override fun invalidate() {
        val ids = sockets.keys.toList()
        for (id in ids) {
            closeInternal(id, emitClose = false, reason = null)
        }
        connectExecutor.shutdownNow()
        releaseRxWakeLock()
        super.invalidate()
    }

    @ReactMethod
    fun addListener(eventName: String) {
        // Required for React Native NativeEventEmitter
    }

    @ReactMethod
    fun removeListeners(count: Int) {
        // Required for React Native NativeEventEmitter
    }

    private fun pulseRxWakeLock() {
        if (!NekoForegroundService.running.get()) return
        if (NekoForegroundService.isKeepAliveLockHeld()) return
        try {
            var lock = rxWakeLock
            if (lock == null) {
                val pm = reactContext.getSystemService(Context.POWER_SERVICE) as PowerManager
                lock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "NekoUB:TcpRx").apply {
                    setReferenceCounted(false)
                }
                rxWakeLock = lock
            }
            lock.acquire(5_000L)
        } catch (_: Throwable) {
            // Non-fatal
        }
    }

    private fun releaseRxWakeLock() {
        try {
            rxWakeLock?.let { if (it.isHeld) it.release() }
        } catch (_: Throwable) {
        } finally {
            rxWakeLock = null
        }
    }

    private fun emitTcpEvent(
        type: String,
        socketId: Int,
        data: String? = null,
        error: String? = null,
    ) {
        if (!reactContext.hasActiveReactInstance()) return
        try {
            val map = Arguments.createMap().apply {
                putString("type", type)
                putInt("id", socketId)
                if (data != null) putString("data", data)
                if (error != null) putString("error", error)
            }
            reactContext.emitDeviceEvent(EVENT_TCP, map)
        } catch (_: Throwable) {
            // React instance tearing down
        }
    }

    @ReactMethod
    fun connect(
        socketId: Int,
        host: String,
        port: Int,
        timeoutMs: Double,
        promise: Promise,
    ) {
        val safeTimeout = if (timeoutMs.isFinite()) {
            timeoutMs.toInt().coerceIn(1_500, 30_000)
        } else {
            8_000
        }

        // Clean up any stale socket with same ID
        closeInternal(socketId, emitClose = false, reason = null)

        val socket = Socket()
        val writer = Executors.newSingleThreadExecutor { r ->
            Thread(r, "NekoTcpWrite-$socketId").apply { isDaemon = true }
        }
        val managed = ManagedSocket(socketId, socket, writer)
        sockets[socketId] = managed

        connectExecutor.execute {
            try {
                TrafficStats.setThreadStatsTag(TRAFFIC_STATS_TAG)
                socket.tcpNoDelay = true
                socket.keepAlive = true
                socket.soTimeout = 0
                socket.connect(InetSocketAddress(host, port), safeTimeout)

                if (managed.closed.get()) {
                    try {
                        socket.close()
                    } catch (_: Throwable) {
                    }
                    promise.reject("TCP_ABORTED", "TCP connection closed before opening")
                    return@execute
                }

                startReaderLoop(managed)
                promise.resolve(null)
            } catch (t: Throwable) {
                closeInternal(socketId, emitClose = false, reason = null)
                promise.reject(
                    "TCP_CONNECT_ERROR",
                    t.message ?: "TCP connect failed ($host:$port)",
                    t,
                )
            }
        }
    }

    private fun startReaderLoop(managed: ManagedSocket) {
        val readerThread = Thread(
            {
                val buf = ByteArray(READ_BUFFER_BYTES)
                try {
                    TrafficStats.setThreadStatsTag(TRAFFIC_STATS_TAG)
                    val input = managed.socket.getInputStream()
                    while (!managed.closed.get()) {
                        val read = input.read(buf)
                        if (read < 0) {
                            closeInternal(managed.id, emitClose = true, reason = "EOF")
                            break
                        }
                        if (read > 0) {
                            pulseRxWakeLock()
                            val b64 = Base64.encodeToString(buf, 0, read, Base64.NO_WRAP)
                            emitTcpEvent("data", managed.id, data = b64)
                        }
                    }
                } catch (e: IOException) {
                    val wasClosed = managed.closed.get()
                    closeInternal(
                        managed.id,
                        emitClose = !wasClosed,
                        reason = if (wasClosed) null else (e.message ?: "TCP read error"),
                    )
                } catch (t: Throwable) {
                    val wasClosed = managed.closed.get()
                    closeInternal(
                        managed.id,
                        emitClose = !wasClosed,
                        reason = if (wasClosed) null else (t.message ?: "Unexpected TCP error"),
                    )
                }
            },
            "NekoTcpRead-${managed.id}",
        ).apply {
            isDaemon = true
        }
        readerThread.start()
    }

    @ReactMethod
    fun write(socketId: Int, base64Data: String, promise: Promise) {
        val managed = sockets[socketId]
        if (managed == null || managed.closed.get()) {
            promise.reject("TCP_CLOSED", "Socket $socketId is closed")
            return
        }
        val bytes = try {
            Base64.decode(base64Data, Base64.DEFAULT)
        } catch (t: Throwable) {
            promise.reject("TCP_DECODE_ERROR", t.message ?: "Invalid base64 payload", t)
            return
        }

        try {
            managed.writer.execute {
                if (managed.closed.get()) {
                    promise.reject("TCP_CLOSED", "Socket $socketId is closed")
                    return@execute
                }
                try {
                    val out = managed.socket.getOutputStream()
                    out.write(bytes)
                    out.flush()
                    promise.resolve(null)
                } catch (t: Throwable) {
                    val msg = t.message ?: "TCP write failed"
                    closeInternal(socketId, emitClose = true, reason = msg)
                    promise.reject("TCP_WRITE_ERROR", msg, t)
                }
            }
        } catch (t: Throwable) {
            promise.reject("TCP_CLOSED", t.message ?: "Socket $socketId writer shut down", t)
        }
    }

    @ReactMethod
    fun close(socketId: Int) {
        closeInternal(socketId, emitClose = false, reason = null)
    }

    private fun closeInternal(socketId: Int, emitClose: Boolean, reason: String?) {
        val managed = sockets.remove(socketId) ?: return
        val firstClose = managed.closed.compareAndSet(false, true)
        try {
            managed.socket.close()
        } catch (_: Throwable) {
            // Ignore close errors
        }
        try {
            managed.writer.shutdownNow()
        } catch (_: Throwable) {
            // Ignore executor shutdown errors
        }
        if (firstClose && emitClose) {
            if (reason != null && reason != "EOF") {
                emitTcpEvent("error", socketId, error = reason)
            } else {
                emitTcpEvent("close", socketId, error = reason)
            }
        }
    }

    companion object {
        const val EVENT_TCP = "NekoTcpEvent"
        private const val READ_BUFFER_BYTES = 16 * 1024
        private const val TRAFFIC_STATS_TAG = 0x4E454B00
    }
}
