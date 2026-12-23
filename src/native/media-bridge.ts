import type {
  AudioToVoiceNoteOptions,
  FFmpegResult,
  INekoMediaBridge,
  ImageToStickerOptions,
  MediaProbeResult,
  StickerConversionResult,
  VideoToStickerOptions,
  VoiceMetadataResult,
  VoiceNoteConversionResult,
} from './types';

declare const require: ((id: string) => unknown) | undefined;

interface RawNekoMediaModule {
  imageToSticker(
    srcPath: string,
    dstPath: string,
    options: ImageToStickerOptions | null,
  ): Promise<StickerConversionResult>;
  computePhash64(imagePath: string): Promise<string>;
  extractGrayscale32x32(imagePath: string): Promise<number[]>;
  videoToSticker(
    srcPath: string,
    dstPath: string,
    options: VideoToStickerOptions | null,
  ): Promise<StickerConversionResult>;
  runFFmpeg(args: string[]): Promise<FFmpegResult>;
  probeMedia(mediaPath: string): Promise<MediaProbeResult>;
  extractVoiceMetadata(audioPath: string): Promise<VoiceMetadataResult>;
  audioToVoiceNote(
    srcPath: string,
    dstPath: string,
    options: AudioToVoiceNoteOptions | null,
  ): Promise<VoiceNoteConversionResult>;
}

function getNativeMediaModule(): RawNekoMediaModule | null {
  try {
    if (typeof require !== 'function') return null;
    const rn = require('react-native') as {
      NativeModules?: Record<string, unknown>;
      Platform?: { OS?: string };
    };
    if (rn?.Platform?.OS !== 'android') return null;
    const mod = rn?.NativeModules?.NekoMediaModule as RawNekoMediaModule | undefined;
    return mod ?? null;
  } catch {
    return null;
  }
}

function requireModule(mod: RawNekoMediaModule | null): RawNekoMediaModule {
  if (!mod) {
    throw new Error('NekoMediaModule is only available on Android builds with native modules linked.');
  }
  return mod;
}

export function createMediaBridge(): INekoMediaBridge {
  const nativeMod = getNativeMediaModule();

  return {
    get isAvailable(): boolean {
      return nativeMod !== null;
    },

    async imageToSticker(
      srcPath: string,
      dstPath: string,
      options?: ImageToStickerOptions,
    ): Promise<StickerConversionResult> {
      return requireModule(nativeMod).imageToSticker(srcPath, dstPath, options ?? null);
    },

    async computePhash64(imagePath: string): Promise<string> {
      return requireModule(nativeMod).computePhash64(imagePath);
    },

    async extractGrayscale32x32(imagePath: string): Promise<number[]> {
      return requireModule(nativeMod).extractGrayscale32x32(imagePath);
    },

    async videoToSticker(
      srcPath: string,
      dstPath: string,
      options?: VideoToStickerOptions,
    ): Promise<StickerConversionResult> {
      return requireModule(nativeMod).videoToSticker(srcPath, dstPath, options ?? null);
    },

    async runFFmpeg(args: string[]): Promise<FFmpegResult> {
      return requireModule(nativeMod).runFFmpeg(args);
    },

    async probeMedia(mediaPath: string): Promise<MediaProbeResult> {
      return requireModule(nativeMod).probeMedia(mediaPath);
    },

    async extractVoiceMetadata(audioPath: string): Promise<VoiceMetadataResult> {
      return requireModule(nativeMod).extractVoiceMetadata(audioPath);
    },

    async audioToVoiceNote(
      srcPath: string,
      dstPath: string,
      options?: AudioToVoiceNoteOptions,
    ): Promise<VoiceNoteConversionResult> {
      return requireModule(nativeMod).audioToVoiceNote(srcPath, dstPath, options ?? null);
    },
  };
}
