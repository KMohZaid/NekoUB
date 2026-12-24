package dev.kmohzaid.nekoub.nativebridge

import android.util.Base64
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.math.BigInteger
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * Native Android BoringSSL/Conscrypt crypto accelerator for MTProto login & 2FA SRP.
 *
 * Eliminates the 60-100s Hermes pure-JS bottleneck on 100,000-iteration PBKDF2-HMAC-SHA512
 * and 2048-bit BigInt modular exponentiations, reducing Telegram 2FA verification to ~150 ms.
 */
class NekoCryptoModule(
    reactContext: ReactApplicationContext,
) : ReactContextBaseJavaModule(reactContext) {

    private val executor: ExecutorService = Executors.newFixedThreadPool(2)
    private val secureRandom = SecureRandom()

    override fun getName(): String = "NekoCryptoModule"

    override fun invalidate() {
        executor.shutdownNow()
        super.invalidate()
    }

    private fun decodeB64(input: String): ByteArray = Base64.decode(input, Base64.DEFAULT)

    private fun encodeB64(bytes: ByteArray): String = Base64.encodeToString(bytes, Base64.NO_WRAP)

    private fun sha256(vararg parts: ByteArray): ByteArray {
        val md = MessageDigest.getInstance("SHA-256")
        for (part in parts) {
            md.update(part)
        }
        return md.digest()
    }

    private fun sh(data: ByteArray, salt: ByteArray): ByteArray = sha256(salt, data, salt)

    private fun ph1(password: ByteArray, salt1: ByteArray, salt2: ByteArray): ByteArray =
        sh(sh(password, salt1), salt2)

    private fun xorBytes(a: ByteArray, b: ByteArray): ByteArray {
        val out = ByteArray(a.size)
        for (i in a.indices) {
            out[i] = (a[i].toInt() xor b[i].toInt()).toByte()
        }
        return out
    }

    private fun bigIntToFixedBytes(value: BigInteger, length: Int): ByteArray {
        val raw = value.toByteArray()
        val out = ByteArray(length)
        var srcOffset = 0
        var srcLen = raw.size
        // Strip leading sign byte (0x00) produced by BigInteger.toByteArray()
        while (srcLen > length && srcOffset < raw.size && raw[srcOffset] == 0.toByte()) {
            srcOffset++
            srcLen--
        }
        if (srcLen > length) {
            throw IllegalArgumentException("BigInteger byte length ($srcLen) exceeds target ($length)")
        }
        System.arraycopy(raw, srcOffset, out, length - srcLen, srcLen)
        return out
    }

    private fun bigIntToMinimalUnsignedBytes(value: BigInteger): ByteArray {
        val raw = value.toByteArray()
        var offset = 0
        while (offset < raw.size - 1 && raw[offset] == 0.toByte()) {
            offset++
        }
        return if (offset == 0) raw else raw.copyOfRange(offset, raw.size)
    }

    /**
     * Exact RFC 2898 PBKDF2-HMAC accepting arbitrary raw binary password ByteArrays
     * (unlike Java PBEKeySpec which requires UTF-8 char[] and corrupts binary SHA-256 keys).
     */
    private fun pbkdf2Hmac(
        password: ByteArray,
        salt: ByteArray,
        iterations: Int,
        keyLen: Int,
        algo: String,
    ): ByteArray {
        if (iterations <= 0) throw IllegalArgumentException("iterations must be > 0")
        if (keyLen <= 0) throw IllegalArgumentException("keyLen must be > 0")

        val macAlgo = when (algo.lowercase()) {
            "sha1", "sha-1" -> "HmacSHA1"
            "sha256", "sha-256" -> "HmacSHA256"
            "sha512", "sha-512" -> "HmacSHA512"
            else -> throw IllegalArgumentException("Unsupported PBKDF2 algorithm: $algo")
        }

        // RFC 2104: an empty HMAC key is equivalent to an all-zero block;
        // SecretKeySpec rejects 0-length arrays, so pass a single 0x00 byte.
        val keyBytes = if (password.isEmpty()) ByteArray(1) else password
        val mac = Mac.getInstance(macAlgo)
        mac.init(SecretKeySpec(keyBytes, macAlgo))

        val hashLen = mac.macLength
        val blocks = (keyLen + hashLen - 1) / hashLen
        val derived = ByteArray(keyLen)
        val blockIdxBuf = ByteArray(4)

        var outPos = 0
        for (block in 1..blocks) {
            blockIdxBuf[0] = (block ushr 24).toByte()
            blockIdxBuf[1] = (block ushr 16).toByte()
            blockIdxBuf[2] = (block ushr 8).toByte()
            blockIdxBuf[3] = block.toByte()

            mac.update(salt)
            mac.update(blockIdxBuf)
            var u = mac.doFinal()
            val t = u.copyOf()

            for (iter in 2..iterations) {
                u = mac.doFinal(u)
                for (j in 0 until hashLen) {
                    t[j] = (t[j].toInt() xor u[j].toInt()).toByte()
                }
            }

            val toCopy = minOf(hashLen, keyLen - outPos)
            System.arraycopy(t, 0, derived, outPos, toCopy)
            outPos += toCopy
        }

        return derived
    }

    private fun pollardRhoBrent(n: BigInteger): BigInteger {
        val two = BigInteger.valueOf(2L)
        if (n.mod(two) == BigInteger.ZERO) return two

        val nMinusOne = n.subtract(BigInteger.ONE)
        val bitLen = maxOf(2, n.bitLength())

        fun randBelowNMinusOne(): BigInteger {
            while (true) {
                val candidate = BigInteger(bitLen, secureRandom).mod(nMinusOne)
                if (candidate > BigInteger.ZERO) return candidate
            }
        }

        while (true) {
            var y = randBelowNMinusOne()
            val c = randBelowNMinusOne()
            val m = 128L
            var g = BigInteger.ONE
            var r = 1L
            var q = BigInteger.ONE
            var ys = y
            var x = y

            while (g == BigInteger.ONE) {
                x = y
                for (i in 0 until r) {
                    y = y.multiply(y).mod(n).add(c).mod(n)
                }
                var k = 0L
                while (k < r && g == BigInteger.ONE) {
                    ys = y
                    val limit = minOf(m, r - k)
                    for (i in 0 until limit) {
                        y = y.multiply(y).mod(n).add(c).mod(n)
                        q = q.multiply(x.subtract(y).abs()).mod(n)
                    }
                    g = q.gcd(n)
                    k += m
                }
                r = r shl 1
            }

            if (g == n) {
                do {
                    ys = ys.multiply(ys).mod(n).add(c).mod(n)
                    g = x.subtract(ys).abs().gcd(n)
                } while (g == BigInteger.ONE)
            }

            if (g > BigInteger.ONE && g < n) {
                return g
            }
        }
    }

    @ReactMethod
    fun pbkdf2(
        passwordBase64: String,
        saltBase64: String,
        iterations: Int,
        keyLen: Int,
        algo: String,
        promise: Promise,
    ) {
        executor.execute {
            try {
                val password = decodeB64(passwordBase64)
                val salt = decodeB64(saltBase64)
                val derived = pbkdf2Hmac(password, salt, iterations, keyLen, algo)
                promise.resolve(encodeB64(derived))
            } catch (t: Throwable) {
                promise.reject("CRYPTO_PBKDF2_ERROR", t.message ?: "PBKDF2 failed", t)
            }
        }
    }

    @ReactMethod
    fun factorizePQ(pqBase64: String, promise: Promise) {
        executor.execute {
            try {
                val pqBytes = decodeB64(pqBase64)
                val pq = BigInteger(1, pqBytes)
                if (pq <= BigInteger.ONE) {
                    throw IllegalArgumentException("Invalid PQ value for factorization")
                }
                val factor = pollardRhoBrent(pq)
                val other = pq.divide(factor)
                val p = if (factor < other) factor else other
                val q = if (factor < other) other else factor

                val arr = Arguments.createArray()
                arr.pushString(encodeB64(bigIntToMinimalUnsignedBytes(p)))
                arr.pushString(encodeB64(bigIntToMinimalUnsignedBytes(q)))
                promise.resolve(arr)
            } catch (t: Throwable) {
                promise.reject("CRYPTO_FACTORIZE_ERROR", t.message ?: "PQ factorization failed", t)
            }
        }
    }

    /**
     * Complete Telegram 2FA SRP-6a parameter derivation matching
     * `@mtcute/core/utils/crypto/password.js#computeSrpParams` bit-for-bit.
     */
    @ReactMethod
    fun computeSrpParams(
        passwordUtf8: String,
        salt1Base64: String,
        salt2Base64: String,
        gInt: Int,
        pBase64: String,
        srpBBase64: String,
        promise: Promise,
    ) {
        executor.execute {
            try {
                val passwordBytes = passwordUtf8.toByteArray(StandardCharsets.UTF_8)
                val salt1 = decodeB64(salt1Base64)
                val salt2 = decodeB64(salt2Base64)
                val pBytes = decodeB64(pBase64)
                val srpBBytes = decodeB64(srpBBase64)

                val g = BigInteger.valueOf(gInt.toLong())
                val gBytes = bigIntToFixedBytes(g, 256)
                val p = BigInteger(1, pBytes)
                val gB = BigInteger(1, srpBBytes)

                val aBytes = ByteArray(256)
                secureRandom.nextBytes(aBytes)
                val a = BigInteger(1, aBytes)

                val gA = g.modPow(a, p)
                val gABytes = bigIntToFixedBytes(gA, 256)

                val kBytes = sha256(pBytes, gBytes)
                val uBytes = sha256(gABytes, srpBBytes)

                // PH2 = SH(PBKDF2(PH1(password, salt1, salt2), salt1, 100000, 64, sha512), salt2)
                val ph1Bytes = ph1(passwordBytes, salt1, salt2)
                val pbkdf = pbkdf2Hmac(ph1Bytes, salt1, 100_000, 64, "sha512")
                val xBytes = sh(pbkdf, salt2)

                val k = BigInteger(1, kBytes)
                val u = BigInteger(1, uBytes)
                val x = BigInteger(1, xBytes)

                val v = g.modPow(x, p)
                val kV = k.multiply(v).mod(p)
                // Java BigInteger.mod(p) always returns a value in [0, p - 1]
                val t = gB.subtract(kV).mod(p)
                val sA = t.modPow(a.add(u.multiply(x)), p)
                val kABytes = sha256(bigIntToFixedBytes(sA, 256))

                val m1Bytes = sha256(
                    xorBytes(sha256(pBytes), sha256(gBytes)),
                    sha256(salt1),
                    sha256(salt2),
                    gABytes,
                    srpBBytes,
                    kABytes,
                )

                val result = Arguments.createMap().apply {
                    putString("a", encodeB64(gABytes))
                    putString("m1", encodeB64(m1Bytes))
                }
                promise.resolve(result)
            } catch (t: Throwable) {
                promise.reject("CRYPTO_SRP_ERROR", t.message ?: "SRP derivation failed", t)
            }
        }
    }
}
