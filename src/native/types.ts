/**
 * Frozen TypeScript contracts for NekoUB's native Android modules:
 *  - NekoMediaModule (Bitmap WebP stickers, 32x32 luma pHash64, FFmpegKit VP9/Opus/PCM)
 *  - NekoShellModule (Cancellable /system/bin/sh ProcessBuilder for .exec & .kill)
 *  - NekoForegroundService (Persistent Android FGS, WakeLock, battery optimization)
 *
 * Pure TypeScript only — zero react-native imports so engine & tests stay portable.
 */

// ---------------------------------------------------------------------------
// 1. NekoMediaModule
// ---------------------------------------------------------------------------

export interface ImageToStickerOptions {
  /** Max width/height in pixels (Telegram static sticker spec: 512). */
  maxSide?: number;
  /** Max output file size in bytes (Telegram static sticker spec: 524288 = 512 KB). */
  maxBytes?: number;
  /** Descending WebP lossy quality ladder (default: [90, 80, 70, 60, 50, 40]). */
  qualities?: number[];
}

export interface VideoToStickerOptions {
  /** Square sticker frame side in pixels (Telegram video sticker spec: 512). */
  maxSide?: number;
  /** Target frames per second (Telegram video sticker spec: <= 30). */
  fps?: number;
  /** Max duration in seconds (Telegram video sticker spec: <= 3). */
  maxSeconds?: number;
  /** Max output file size in bytes (Telegram video sticker spec: 261120 ~ 255 KB). */
  maxBytes?: number;
  /** Initial VP9 bitrate in kbps (default: 256; retries lower if > maxBytes). */
  initialBitrateKbps?: number;
}

export interface StickerConversionResult {
  path: string;
  width: number;
  height: number;
  bytes: number;
  /** Quality or bitrate used on the winning pass (optional diagnostic). */
  qualityOrBitrate?: number;
}

export interface FFmpegResult {
  returnCode: number;
  logs: string;
  durationMs: number;
}

export interface MediaProbeResult {
  durationSeconds: number;
  width: number | null;
  height: number | null;
  formatName: string | null;
  audioCodec: string | null;
  videoCodec: string | null;
  sizeBytes: number;
}

export interface VoiceMetadataResult {
  durationSeconds: number;
  /** Base64-encoded 63-byte 5-bit 100-bin Telegram waveform. */
  waveformBase64: string;
  /** Raw 63 bytes (values 0..255) for direct Uint8Array creation. */
  waveformBytes: number[];
}

export interface AudioToVoiceNoteOptions {
  /** Target Opus bitrate in kbps (default: 48). */
  bitrateKbps?: number;
  /** Target sample rate in Hz (default: 48000). */
  sampleRate?: number;
}

export interface VoiceNoteConversionResult {
  path: string;
  bytes: number;
  durationSeconds: number;
  waveformBase64: string;
  waveformBytes: number[];
}

export interface INekoMediaBridge {
  /** Whether native Android media/FFmpeg acceleration is available. */
  readonly isAvailable: boolean;

  /**
   * Convert a static image (JPEG/PNG/WEBP/HEIF/GIF first frame) into a
   * Telegram-compliant 512px WEBP sticker <= 512 KB via Android Bitmap + ExifInterface.
   */
  imageToSticker(
    srcPath: string,
    dstPath: string,
    options?: ImageToStickerOptions,
  ): Promise<StickerConversionResult>;

  /**
   * Compute a 64-bit separable 2D-DCT perceptual hash (16-char lowercase hex)
   * matching NekoUB / kang-extera (EXIF-transposed 32x32 ITU-R 601-2 luma).
   */
  computePhash64(imagePath: string): Promise<string>;

  /**
   * Extract a 32x32 (1024-element, 0..255) EXIF-transposed ITU-R 601-2 luma grid
   * so pure-TS phash64 implementation can also compute or verify hashes.
   */
  extractGrayscale32x32(imagePath: string): Promise<number[]>;

  /**
   * Transcode GIF/video into a Telegram-compliant VP9 WEBM video sticker
   * (512x512 padded with alpha, 30 fps, <= 3s, yuva420p, -auto-alt-ref 0, -an, <= 255 KB).
   */
  videoToSticker(
    srcPath: string,
    dstPath: string,
    options?: VideoToStickerOptions,
  ): Promise<StickerConversionResult>;

  /**
   * Execute FFmpeg with an explicit argument array (no shell-quoting issues).
   * Used by .vn (voice_note) and .tts (multi-voice concat / silence / opus).
   */
  runFFmpeg(args: string[]): Promise<FFmpegResult>;

  /** Probe media streams and duration via FFprobeKit. */
  probeMedia(mediaPath: string): Promise<MediaProbeResult>;

  /**
   * Extract audio duration + 63-byte 5-bit 100-bin Telegram voice waveform
   * (decodes 8 kHz mono s16le PCM natively and cleans up temp buffers).
   */
  extractVoiceMetadata(audioPath: string): Promise<VoiceMetadataResult>;

  /**
   * One-shot helper for .vn: convert any audio/video to 48kHz mono 48kbps Opus OGG
   * and extract duration + 63-byte Telegram waveform.
   */
  audioToVoiceNote(
    srcPath: string,
    dstPath: string,
    options?: AudioToVoiceNoteOptions,
  ): Promise<VoiceNoteConversionResult>;
}

// ---------------------------------------------------------------------------
// 2. NekoShellModule
// ---------------------------------------------------------------------------

export interface ShellExecOptions {
  /** Optional kill timeout in milliseconds (default: no timeout / manual .kill). */
  timeoutMs?: number;
  /** Optional working directory (defaults to app files dir). */
  cwd?: string;
}

export interface ShellExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  killed: boolean;
  timedOut: boolean;
  durationMs: number;
}

export interface INekoShellBridge {
  /** Whether /system/bin/sh ProcessBuilder execution is available on this platform. */
  readonly isAvailable: boolean;

  /**
   * Execute a shell command via `/system/bin/sh -c <command>` tracked under `taskId`
   * so `.kill` can terminate it forcibly.
   */
  exec(
    taskId: string,
    command: string,
    options?: ShellExecOptions,
  ): Promise<ShellExecResult>;

  /** Forcibly terminate a running command by `taskId`. Returns true if a process was killed. */
  kill(taskId: string): Promise<boolean>;

  /** Forcibly terminate all running shell commands. Returns number of processes killed. */
  killAll(): Promise<number>;
}

// ---------------------------------------------------------------------------
// 3. NekoForegroundService
// ---------------------------------------------------------------------------

export interface ForegroundServiceStartOptions {
  title: string;
  text: string;
  channelName?: string;
  /** When true, holds a persistent PARTIAL_WAKE_LOCK + WiFi lock ("Aggressive Keep-Alive"). */
  keepWakeLock?: boolean;
}

export type ForegroundServiceAction =
  | 'started'
  | 'stopped'
  | 'reconnect'
  | 'stop_requested';

export interface BackgroundDiagnostics {
  fgServiceRunning: boolean;
  batteryOptimizationIgnored: boolean;
  wakeLockHeld: boolean;
  wifiLockHeld: boolean;
  powerSaveMode: boolean;
  /** ConnectivityManager.RESTRICT_BACKGROUND_STATUS_* (1=disabled, 2=whitelisted, 3=enabled) */
  restrictBackgroundStatus: number;
  headlessTaskId: number;
  bgTimersActive: boolean;
  transportMode: 'tcp' | 'websocket';
}

export interface IForegroundServiceBridge {
  readonly isAvailable: boolean;

  /** Start the persistent Android Foreground Service (foregroundServiceType="specialUse"). */
  start(options: ForegroundServiceStartOptions): Promise<void>;

  /** Stop the Foreground Service and remove its persistent notification. */
  stop(): Promise<void>;

  /** Check whether the Foreground Service is currently active. */
  isRunning(): Promise<boolean>;

  /** Update the persistent notification title and body text without restarting the service. */
  updateNotification(title: string, text: string): Promise<void>;

  /** Check whether the app is currently exempted from Android Doze / Battery Optimization. */
  isBatteryOptimizationIgnored(): Promise<boolean>;

  /** Open Android's system dialog requesting battery optimization exemption. */
  requestBatteryOptimizationExemption(): Promise<void>;

  /** Query live Android background keep-alive diagnostics (WakeLock, Battery Saver, HeadlessJS, etc.). */
  getBackgroundDiagnostics?(): Promise<BackgroundDiagnostics>;

  /**
   * Acquire a command-scoped PARTIAL_WAKE_LOCK (with safety timeout, default 120s)
   * while running heavy background commands (FFmpeg, uploads, AI calls).
   */
  acquireCommandWakeLock(tag: string, timeoutMs?: number): Promise<void>;

  /** Release a previously acquired command-scoped PARTIAL_WAKE_LOCK. */
  releaseCommandWakeLock(tag: string): Promise<void>;

  /** Subscribe to notification quick-actions ('reconnect', 'stop_requested') and lifecycle events. */
  onServiceAction(listener: (action: ForegroundServiceAction) => void): () => void;
}

// ---------------------------------------------------------------------------
// 4. NekoPythonModule (Chaquopy Embedded CPython 3.12)
// ---------------------------------------------------------------------------

export interface PythonEvalContext {
  chatId: number;
  senderId: number | null;
  messageId: number;
  text: string;
  argsText: string;
  isOutgoing: boolean;
  reply: {
    id: number;
    chatId: number;
    senderId: number | null;
    text: string;
  } | null;
  me: {
    id: number;
    firstName: string;
    lastName: string | null;
    username: string | null;
    displayName: string;
  } | null;
}

export interface PythonEvalResult {
  stdout: string;
  stderr: string;
  killed: boolean;
  durationMs: number;
  pythonVersion?: string;
}

export interface INekoPythonBridge {
  readonly isAvailable: boolean;
  getVersion(): Promise<string | null>;
  eval(taskId: string, code: string, context: PythonEvalContext): Promise<PythonEvalResult>;
  kill(taskId: string): Promise<boolean>;
  killAll(): Promise<number>;
}

// ---------------------------------------------------------------------------
// 5. NekoPermissionsModule (Optional Android Permissions)
// ---------------------------------------------------------------------------

export interface AndroidPermissionsStatus {
  allFilesAccess: boolean;
  mediaAccess: boolean;
  notifications: boolean;
  batteryUnrestricted: boolean;
  sdkInt: number;
}

export interface INekoPermissionsBridge {
  readonly isAvailable: boolean;
  getStatus(): Promise<AndroidPermissionsStatus>;
  requestAllFilesAccess(): Promise<boolean>;
  requestMediaPermissions(): Promise<boolean>;
  requestNotifications(): Promise<boolean>;
  openAppSettings(): Promise<void>;
}

// ---------------------------------------------------------------------------
// 6. NekoUpdaterModule (In-App APK Downloader & Installer)
// ---------------------------------------------------------------------------

export interface InstalledAppInfo {
  versionName: string;
  versionCode: number;
  supportedAbis: string[];
  canInstallPackages: boolean;
}

export interface ApkDownloadProgress {
  bytesWritten: number;
  totalBytes: number;
  /** 0..1 when Content-Length is known, or -1 if indeterminate. */
  progress: number;
}

export interface ApkDownloadResult {
  path: string;
  bytes: number;
  sha256: string;
}

export interface ApkInstallResult {
  started: boolean;
  needsPermission: boolean;
}

export interface INekoUpdaterBridge {
  readonly isAvailable: boolean;
  getInstalledInfo(): Promise<InstalledAppInfo>;
  downloadApk(
    url: string,
    fileName: string,
    onProgress?: (progress: ApkDownloadProgress) => void,
  ): Promise<ApkDownloadResult>;
  cancelDownload(): Promise<void>;
  installApk(apkPath: string): Promise<ApkInstallResult>;
  fileExists(filePath: string): Promise<boolean>;
  deleteFile(filePath: string): Promise<boolean>;
  cleanupUpdatesDir(keepFileName?: string | null): Promise<number>;
}

// ---------------------------------------------------------------------------
// 7. Unified Native Bridge
// ---------------------------------------------------------------------------

export interface INekoNativeBridge {
  media: INekoMediaBridge;
  shell: INekoShellBridge;
  foregroundService: IForegroundServiceBridge;
  python?: INekoPythonBridge;
  permissions?: INekoPermissionsBridge;
  updater?: INekoUpdaterBridge;
}
