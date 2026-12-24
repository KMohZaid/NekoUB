package dev.kmohzaid.nekoub.nativebridge

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.os.Build
import android.util.Base64
import androidx.exifinterface.media.ExifInterface
import com.arthenica.ffmpegkit.FFmpegKit
import com.arthenica.ffmpegkit.FFprobeKit
import com.arthenica.ffmpegkit.ReturnCode
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.ReadableMap
import java.io.File
import java.io.FileOutputStream
import java.util.Locale
import java.util.UUID
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

class NekoMediaModule(
    private val reactContext: ReactApplicationContext,
) : ReactContextBaseJavaModule(reactContext) {

    private val executor: ExecutorService = Executors.newFixedThreadPool(2)

    override fun getName(): String = "NekoMediaModule"

    override fun invalidate() {
        executor.shutdownNow()
        super.invalidate()
    }

    private fun normalizePath(raw: String): String {
        return if (raw.startsWith("file://")) {
            raw.removePrefix("file://")
        } else {
            raw
        }
    }

    private fun ensureParentDir(file: File) {
        val parent = file.parentFile
        if (parent != null && !parent.exists()) {
            parent.mkdirs()
        }
    }

    private fun decodeBitmapWithExif(path: String): Bitmap {
        val file = File(path)
        if (!file.exists()) {
            throw IllegalArgumentException("Source media file does not exist: $path")
        }

        val opts = BitmapFactory.Options().apply {
            inPreferredConfig = Bitmap.Config.ARGB_8888
        }
        var bitmap = BitmapFactory.decodeFile(path, opts)

        // Fallback via FFmpeg single-frame PNG extraction for formats BitmapFactory cannot decode (e.g. WebM/video)
        if (bitmap == null) {
            val tempFrame = File(reactContext.cacheDir, "neko-frame-${UUID.randomUUID()}.png")
            try {
                val session = FFmpegKit.executeWithArguments(
                    arrayOf(
                        "-y",
                        "-hide_banner",
                        "-loglevel", "error",
                        "-i", path,
                        "-frames:v", "1",
                        tempFrame.absolutePath,
                    ),
                )
                if (!ReturnCode.isSuccess(session.returnCode) || !tempFrame.exists()) {
                    throw IllegalStateException(
                        "Failed to decode media frame: ${session.failStackTrace ?: session.allLogsAsString}",
                    )
                }
                bitmap = BitmapFactory.decodeFile(tempFrame.absolutePath, opts)
                    ?: throw IllegalStateException("BitmapFactory could not decode extracted frame for $path")
            } finally {
                tempFrame.delete()
            }
        }

        val orientation = try {
            ExifInterface(path).getAttributeInt(
                ExifInterface.TAG_ORIENTATION,
                ExifInterface.ORIENTATION_NORMAL,
            )
        } catch (_: Throwable) {
            ExifInterface.ORIENTATION_NORMAL
        }

        val matrix = Matrix()
        when (orientation) {
            ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> matrix.setScale(-1f, 1f)
            ExifInterface.ORIENTATION_ROTATE_180 -> matrix.setRotate(180f)
            ExifInterface.ORIENTATION_FLIP_VERTICAL -> {
                matrix.setRotate(180f)
                matrix.postScale(-1f, 1f)
            }
            ExifInterface.ORIENTATION_TRANSPOSE -> {
                matrix.setRotate(90f)
                matrix.postScale(-1f, 1f)
            }
            ExifInterface.ORIENTATION_ROTATE_90 -> matrix.setRotate(90f)
            ExifInterface.ORIENTATION_TRANSVERSE -> {
                matrix.setRotate(-90f)
                matrix.postScale(-1f, 1f)
            }
            ExifInterface.ORIENTATION_ROTATE_270 -> matrix.setRotate(-90f)
            else -> return bitmap
        }

        val rotated = Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height, matrix, true)
        if (rotated !== bitmap) {
            bitmap.recycle()
        }
        return rotated
    }

    private fun extractLuma32x32Internal(path: String): IntArray {
        val src = decodeBitmapWithExif(path)
        var scaled: Bitmap? = null
        try {
            scaled = Bitmap.createScaledBitmap(src, DCT_SIZE, DCT_SIZE, true)
            val argb = IntArray(DCT_SIZE * DCT_SIZE)
            scaled.getPixels(argb, 0, DCT_SIZE, 0, 0, DCT_SIZE, DCT_SIZE)
            val luma = IntArray(DCT_SIZE * DCT_SIZE)
            for (i in argb.indices) {
                val px = argb[i]
                val r = (px ushr 16) and 0xFF
                val g = (px ushr 8) and 0xFF
                val b = px and 0xFF
                // Exact Pillow / kang-extera ITU-R 601-2 luma formula
                luma[i] = (299 * r + 587 * g + 114 * b) / 1000
            }
            return luma
        } finally {
            if (scaled != null && scaled !== src) {
                scaled.recycle()
            }
            src.recycle()
        }
    }

    private fun computePhash64FromLuma(pixels: IntArray): String {
        val rowSums = Array(DCT_SIZE) { DoubleArray(8) }
        for (y in 0 until DCT_SIZE) {
            val rowOffset = y * DCT_SIZE
            for (u in 0 until 8) {
                val cosU = DCT_COS[u]
                var sum = 0.0
                for (x in 0 until DCT_SIZE) {
                    sum += pixels[rowOffset + x] * cosU[x]
                }
                rowSums[y][u] = sum
            }
        }

        val coeffs = DoubleArray(64)
        var idx = 0
        for (v in 0 until 8) {
            val cosV = DCT_COS[v]
            for (u in 0 until 8) {
                var sum = 0.0
                for (y in 0 until DCT_SIZE) {
                    sum += rowSums[y][u] * cosV[y]
                }
                coeffs[idx++] = sum
            }
        }

        val acSorted = coeffs.copyOfRange(1, 64)
        acSorted.sort()
        val median = acSorted[acSorted.size / 2]

        var hash = 0L
        for (i in 0 until 64) {
            if (coeffs[i] > median) {
                hash = hash or (1L shl i)
            }
        }
        return String.format(Locale.US, "%016x", hash)
    }

    @ReactMethod
    fun imageToSticker(srcPath: String, dstPath: String, options: ReadableMap?, promise: Promise) {
        executor.execute {
            try {
                val src = normalizePath(srcPath)
                val dst = normalizePath(dstPath)
                val maxSide = if (options != null && options.hasKey("maxSide") && !options.isNull("maxSide")) {
                    options.getInt("maxSide").coerceAtLeast(16)
                } else {
                    DEFAULT_STICKER_SIDE
                }
                val maxBytes = if (options != null && options.hasKey("maxBytes") && !options.isNull("maxBytes")) {
                    options.getDouble("maxBytes").toLong().coerceAtLeast(1024L)
                } else {
                    DEFAULT_MAX_STATIC_BYTES
                }
                val qualities: IntArray = if (options != null && options.hasKey("qualities") && !options.isNull("qualities")) {
                    val arr = options.getArray("qualities")
                    if (arr != null && arr.size() > 0) {
                        IntArray(arr.size()) { i -> arr.getInt(i).coerceIn(1, 100) }
                    } else {
                        DEFAULT_WEBP_QUALITIES
                    }
                } else {
                    DEFAULT_WEBP_QUALITIES
                }

                val dstFile = File(dst)
                ensureParentDir(dstFile)

                val decoded = decodeBitmapWithExif(src)
                var scaled: Bitmap? = null
                try {
                    val w = decoded.width
                    val h = decoded.height
                    if (w <= 0 || h <= 0) {
                        throw IllegalArgumentException("Source image has invalid dimensions: ${w}x${h}")
                    }
                    val scale = maxSide.toDouble() / max(w, h).toDouble()
                    val outW = max(1, (w * scale).roundToInt())
                    val outH = max(1, (h * scale).roundToInt())

                    scaled = if (outW == w && outH == h) {
                        decoded
                    } else {
                        Bitmap.createScaledBitmap(decoded, outW, outH, true)
                    }

                    val compressFormat = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                        Bitmap.CompressFormat.WEBP_LOSSY
                    } else {
                        @Suppress("DEPRECATION")
                        Bitmap.CompressFormat.WEBP
                    }

                    for (q in qualities) {
                        FileOutputStream(dstFile).use { fos ->
                            val ok = scaled.compress(compressFormat, q, fos)
                            fos.flush()
                            if (!ok) {
                                throw IllegalStateException("Bitmap.compress(WEBP, quality=$q) returned false")
                            }
                        }
                        val size = dstFile.length()
                        if (size in 1..maxBytes) {
                            val result = Arguments.createMap().apply {
                                putString("path", dstFile.absolutePath)
                                putInt("width", outW)
                                putInt("height", outH)
                                putDouble("bytes", size.toDouble())
                                putInt("qualityOrBitrate", q)
                            }
                            promise.resolve(result)
                            return@execute
                        }
                    }

                    throw IllegalStateException("Converted WEBP exceeds Telegram's ${maxBytes / 1024} KB sticker limit")
                } finally {
                    if (scaled != null && scaled !== decoded) {
                        scaled.recycle()
                    }
                    decoded.recycle()
                }
            } catch (t: Throwable) {
                promise.reject("IMAGE_TO_STICKER_ERROR", t.message ?: "Static sticker conversion failed", t)
            }
        }
    }

    @ReactMethod
    fun extractGrayscale32x32(imagePath: String, promise: Promise) {
        executor.execute {
            try {
                val luma = extractLuma32x32Internal(normalizePath(imagePath))
                val arr = Arguments.createArray()
                for (value in luma) {
                    arr.pushInt(value)
                }
                promise.resolve(arr)
            } catch (t: Throwable) {
                promise.reject("GRAYSCALE_ERROR", t.message ?: "Failed to extract 32x32 grayscale", t)
            }
        }
    }

    @ReactMethod
    fun computePhash64(imagePath: String, promise: Promise) {
        executor.execute {
            try {
                val luma = extractLuma32x32Internal(normalizePath(imagePath))
                val hex = computePhash64FromLuma(luma)
                promise.resolve(hex)
            } catch (t: Throwable) {
                promise.reject("PHASH_ERROR", t.message ?: "Failed to compute phash64", t)
            }
        }
    }

    @ReactMethod
    fun videoToSticker(srcPath: String, dstPath: String, options: ReadableMap?, promise: Promise) {
        executor.execute {
            try {
                val src = normalizePath(srcPath)
                val dst = normalizePath(dstPath)
                val maxSide = if (options != null && options.hasKey("maxSide") && !options.isNull("maxSide")) {
                    options.getInt("maxSide").coerceAtLeast(16)
                } else {
                    DEFAULT_STICKER_SIDE
                }
                val fps = if (options != null && options.hasKey("fps") && !options.isNull("fps")) {
                    options.getInt("fps").coerceIn(1, 30)
                } else {
                    30
                }
                val maxSeconds = if (options != null && options.hasKey("maxSeconds") && !options.isNull("maxSeconds")) {
                    options.getDouble("maxSeconds").coerceIn(0.2, 3.0)
                } else {
                    3.0
                }
                val maxBytes = if (options != null && options.hasKey("maxBytes") && !options.isNull("maxBytes")) {
                    options.getDouble("maxBytes").toLong().coerceAtLeast(8192L)
                } else {
                    DEFAULT_MAX_VIDEO_BYTES
                }
                var bitrateKbps = if (options != null && options.hasKey("initialBitrateKbps") && !options.isNull("initialBitrateKbps")) {
                    options.getInt("initialBitrateKbps").coerceAtLeast(40)
                } else {
                    256
                }

                val dstFile = File(dst)
                ensureParentDir(dstFile)

                // Detect whether the input actually carries an alpha channel (e.g. transparent GIF/WebP/WebM).
                // Telegram GIFs are opaque H.264 MP4s (yuv420p) — keeping them yuv420p avoids unnecessary alpha
                // overhead and prevents FFmpeg 8's libvpx-vp9 from mis-tagging RGB/GBR color_space in Profile 0.
                val hasAlpha = try {
                    val probe = FFprobeKit.getMediaInformation(src).mediaInformation
                    val fmt = (probe?.format ?: "").lowercase(Locale.US)
                    val firstVideo = probe?.streams?.firstOrNull {
                        it.type?.equals("video", ignoreCase = true) == true
                    }
                    val pix = firstVideo?.allProperties?.optString("pix_fmt", "")?.lowercase(Locale.US) ?: ""
                    fmt.contains("gif") ||
                        fmt.contains("webp") ||
                        pix.contains("yuva") ||
                        pix.contains("rgba") ||
                        pix.contains("bgra") ||
                        pix.contains("argb") ||
                        pix.contains("abgr") ||
                        pix.contains("pal8") ||
                        pix.contains("gbrap")
                } catch (_: Throwable) {
                    false
                }
                val outPixFmt = if (hasAlpha) "yuva420p" else "yuv420p"

                // Telegram video sticker spec: one side exactly 512px, other <= 512px (even dims for 4:2:0).
                // Avoid `pad=...:color=black@0` which forces RGBA/GBR color space in FFmpeg 8 and breaks
                // VP9 Profile 0 (`zero_bit out of range: 1` -> blank sticker in Telegram).
                val filters = "scale=w=if(gte(iw\\,ih)\\,$maxSide\\,-2):h=if(gte(iw\\,ih)\\,-2\\,$maxSide):flags=lanczos," +
                    "fps=$fps,setsar=1,format=$outPixFmt"
                val maxSecStr = String.format(Locale.US, "%.2f", maxSeconds)

                var lastError = "ffmpeg failed"
                for (attempt in 0 until 3) {
                    if (dstFile.exists()) dstFile.delete()
                    val args = arrayOf(
                        "-y",
                        "-hide_banner",
                        "-loglevel", "error",
                        "-i", src,
                        "-t", maxSecStr,
                        "-vf", filters,
                        "-c:v", "libvpx-vp9",
                        "-profile:v", "0",
                        "-pix_fmt", outPixFmt,
                        "-colorspace", "bt709",
                        "-color_primaries", "bt709",
                        "-color_trc", "bt709",
                        "-color_range", "tv",
                        "-b:v", "${bitrateKbps}k",
                        "-auto-alt-ref", "0",
                        "-an",
                        "-f", "webm",
                        dstFile.absolutePath,
                    )
                    val session = FFmpegKit.executeWithArguments(args)
                    if (!ReturnCode.isSuccess(session.returnCode)) {
                        val logs = (session.allLogsAsString ?: "").trim().lines()
                        lastError = logs.takeLast(3).joinToString(" ").ifBlank { "ffmpeg exited with ${session.returnCode}" }
                        break
                    }

                    val size = dstFile.length()
                    if (size in 1..maxBytes) {
                        var outW = maxSide
                        var outH = maxSide
                        try {
                            val outInfo = FFprobeKit.getMediaInformation(dstFile.absolutePath).mediaInformation
                            val vStream = outInfo?.streams?.firstOrNull {
                                it.type?.equals("video", ignoreCase = true) == true
                            }
                            outW = vStream?.width?.toInt() ?: maxSide
                            outH = vStream?.height?.toInt() ?: maxSide
                        } catch (_: Throwable) {
                            // Keep maxSide fallback
                        }
                        val result = Arguments.createMap().apply {
                            putString("path", dstFile.absolutePath)
                            putInt("width", outW)
                            putInt("height", outH)
                            putDouble("bytes", size.toDouble())
                            putInt("qualityOrBitrate", bitrateKbps)
                        }
                        promise.resolve(result)
                        return@execute
                    }

                    if (size > maxBytes && attempt < 2) {
                        val ratio = maxBytes.toDouble() / size.toDouble()
                        bitrateKbps = max(40, floor(bitrateKbps * ratio * 0.85).toInt())
                    } else {
                        lastError = "Converted WEBM ($size bytes) exceeds Telegram's ${maxBytes / 1024} KB video sticker limit"
                    }
                }

                promise.reject("VIDEO_TO_STICKER_ERROR", lastError)
            } catch (t: Throwable) {
                promise.reject("VIDEO_TO_STICKER_ERROR", t.message ?: "Video sticker conversion failed", t)
            }
        }
    }

    @ReactMethod
    fun runFFmpeg(args: ReadableArray, promise: Promise) {
        executor.execute {
            try {
                val startMs = System.currentTimeMillis()
                val cmdArgs = Array(args.size()) { i -> args.getString(i) ?: "" }
                val session = FFmpegKit.executeWithArguments(cmdArgs)
                val durationMs = System.currentTimeMillis() - startMs
                val result = Arguments.createMap().apply {
                    putInt("returnCode", session.returnCode?.value ?: -1)
                    putString("logs", session.allLogsAsString ?: "")
                    putDouble("durationMs", durationMs.toDouble())
                }
                promise.resolve(result)
            } catch (t: Throwable) {
                promise.reject("FFMPEG_ERROR", t.message ?: "FFmpeg execution failed", t)
            }
        }
    }

    @ReactMethod
    fun probeMedia(mediaPath: String, promise: Promise) {
        executor.execute {
            try {
                val path = normalizePath(mediaPath)
                val file = File(path)
                val session = FFprobeKit.getMediaInformation(path)
                val info = session.mediaInformation
                val duration = info?.duration?.toDoubleOrNull() ?: 0.0
                val formatName = info?.format

                var width: Int? = null
                var height: Int? = null
                var videoCodec: String? = null
                var audioCodec: String? = null

                val streams = info?.streams
                if (streams != null) {
                    for (stream in streams) {
                        val type = stream.type?.lowercase(Locale.US)
                        if (type == "video" && videoCodec == null) {
                            videoCodec = stream.codec
                            width = stream.width?.toInt()
                            height = stream.height?.toInt()
                        } else if (type == "audio" && audioCodec == null) {
                            audioCodec = stream.codec
                        }
                    }
                }

                val result = Arguments.createMap().apply {
                    putDouble("durationSeconds", duration)
                    if (width != null) putInt("width", width) else putNull("width")
                    if (height != null) putInt("height", height) else putNull("height")
                    if (formatName != null) putString("formatName", formatName) else putNull("formatName")
                    if (audioCodec != null) putString("audioCodec", audioCodec) else putNull("audioCodec")
                    if (videoCodec != null) putString("videoCodec", videoCodec) else putNull("videoCodec")
                    putDouble("sizeBytes", if (file.exists()) file.length().toDouble() else 0.0)
                }
                promise.resolve(result)
            } catch (t: Throwable) {
                promise.reject("PROBE_ERROR", t.message ?: "FFprobe failed", t)
            }
        }
    }

    private data class VoiceMeta(
        val durationSeconds: Double,
        val waveform: ByteArray,
    )

    private fun extractVoiceMetadataInternal(path: String): VoiceMeta {
        val probeSession = FFprobeKit.getMediaInformation(path)
        var durationSeconds = probeSession.mediaInformation?.duration?.toDoubleOrNull() ?: 0.0

        val pcmFile = File(reactContext.cacheDir, "neko-pcm-${UUID.randomUUID()}.s16le")
        try {
            val session = FFmpegKit.executeWithArguments(
                arrayOf(
                    "-y",
                    "-v", "error",
                    "-i", path,
                    "-ac", "1",
                    "-ar", "8000",
                    "-f", "s16le",
                    "-acodec", "pcm_s16le",
                    pcmFile.absolutePath,
                ),
            )
            if (!ReturnCode.isSuccess(session.returnCode) || !pcmFile.exists()) {
                throw IllegalStateException(
                    "PCM waveform decode failed: ${session.allLogsAsString}",
                )
            }

            val pcm = pcmFile.readBytes()
            val sampleCount = pcm.size / 2
            if (durationSeconds <= 0.0 && sampleCount > 0) {
                durationSeconds = sampleCount.toDouble() / 8000.0
            }

            val peaks = IntArray(100)
            var maxPeak = 0
            if (sampleCount > 0) {
                for (bin in 0 until 100) {
                    val start = (bin.toLong() * sampleCount / 100L).toInt()
                    val end = max(start + 1, ((bin + 1).toLong() * sampleCount / 100L).toInt())
                    var peak = 0
                    val limit = min(end, sampleCount)
                    for (s in start until limit) {
                        val lo = pcm[s * 2].toInt() and 0xFF
                        val hi = pcm[s * 2 + 1].toInt()
                        val sample = (hi shl 8) or lo
                        val mag = abs(sample)
                        if (mag > peak) peak = mag
                    }
                    peaks[bin] = peak
                    if (peak > maxPeak) maxPeak = peak
                }
            }

            val denom = if (maxPeak > 0) maxPeak.toDouble() else 1.0
            val waveform = ByteArray(63)
            for (i in 0 until 100) {
                val level = min(31, (peaks[i].toDouble() * 31.0 / denom).roundToInt())
                val bitOffset = i * 5
                val byteIndex = bitOffset / 8
                val shift = bitOffset % 8
                val shifted = level shl shift
                waveform[byteIndex] = (waveform[byteIndex].toInt() or (shifted and 0xFF)).toByte()
                if (byteIndex + 1 < waveform.size) {
                    waveform[byteIndex + 1] =
                        (waveform[byteIndex + 1].toInt() or ((shifted ushr 8) and 0xFF)).toByte()
                }
            }

            return VoiceMeta(durationSeconds, waveform)
        } finally {
            pcmFile.delete()
        }
    }

    @ReactMethod
    fun extractVoiceMetadata(audioPath: String, promise: Promise) {
        executor.execute {
            try {
                val meta = extractVoiceMetadataInternal(normalizePath(audioPath))
                val wfBytes = Arguments.createArray()
                for (b in meta.waveform) {
                    wfBytes.pushInt(b.toInt() and 0xFF)
                }
                val result = Arguments.createMap().apply {
                    putDouble("durationSeconds", meta.durationSeconds)
                    putString("waveformBase64", Base64.encodeToString(meta.waveform, Base64.NO_WRAP))
                    putArray("waveformBytes", wfBytes)
                }
                promise.resolve(result)
            } catch (t: Throwable) {
                promise.reject("VOICE_METADATA_ERROR", t.message ?: "Failed to extract voice metadata", t)
            }
        }
    }

    @ReactMethod
    fun audioToVoiceNote(srcPath: String, dstPath: String, options: ReadableMap?, promise: Promise) {
        executor.execute {
            try {
                val src = normalizePath(srcPath)
                val dst = normalizePath(dstPath)
                val bitrateKbps = if (options != null && options.hasKey("bitrateKbps") && !options.isNull("bitrateKbps")) {
                    options.getInt("bitrateKbps").coerceIn(12, 128)
                } else {
                    48
                }
                val sampleRate = if (options != null && options.hasKey("sampleRate") && !options.isNull("sampleRate")) {
                    options.getInt("sampleRate")
                } else {
                    48000
                }

                val dstFile = File(dst)
                ensureParentDir(dstFile)

                val session = FFmpegKit.executeWithArguments(
                    arrayOf(
                        "-y",
                        "-hide_banner",
                        "-loglevel", "error",
                        "-i", src,
                        "-vn",
                        "-c:a", "libopus",
                        "-b:a", "${bitrateKbps}k",
                        "-ar", sampleRate.toString(),
                        "-ac", "1",
                        dstFile.absolutePath,
                    ),
                )
                if (!ReturnCode.isSuccess(session.returnCode) || !dstFile.exists()) {
                    val logs = (session.allLogsAsString ?: "").trim().lines().takeLast(3).joinToString(" ")
                    throw IllegalStateException(logs.ifBlank { "Opus conversion failed" })
                }

                val meta = extractVoiceMetadataInternal(dstFile.absolutePath)
                val wfBytes = Arguments.createArray()
                for (b in meta.waveform) {
                    wfBytes.pushInt(b.toInt() and 0xFF)
                }

                val result = Arguments.createMap().apply {
                    putString("path", dstFile.absolutePath)
                    putDouble("bytes", dstFile.length().toDouble())
                    putDouble("durationSeconds", meta.durationSeconds)
                    putString("waveformBase64", Base64.encodeToString(meta.waveform, Base64.NO_WRAP))
                    putArray("waveformBytes", wfBytes)
                }
                promise.resolve(result)
            } catch (t: Throwable) {
                promise.reject("AUDIO_TO_VN_ERROR", t.message ?: "Voice note conversion failed", t)
            }
        }
    }

    companion object {
        private const val DCT_SIZE = 32
        private const val DEFAULT_STICKER_SIDE = 512
        private const val DEFAULT_MAX_STATIC_BYTES = 512L * 1024L
        private const val DEFAULT_MAX_VIDEO_BYTES = 255L * 1024L
        private val DEFAULT_WEBP_QUALITIES = intArrayOf(90, 80, 70, 60, 50, 40)

        private val DCT_COS: Array<DoubleArray> = Array(8) { k ->
            DoubleArray(DCT_SIZE) { i ->
                cos((2 * i + 1) * k * PI / (2.0 * DCT_SIZE))
            }
        }
    }
}
