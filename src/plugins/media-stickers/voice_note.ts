/**
 * Voice Note plugin (`.vn` / `.voice`): convert any audio or video media into a Telegram voice note
 * (48kHz mono 48kbps Opus OGG + accurate duration + 63-byte 5-bit waveform).
 *
 * Faithful TypeScript port of NekoUB's `plugins/voice_note.py`.
 */
import type { FileDownloadLocation, Message } from '@mtcute/core';
import type { Plugin, PluginContext, PluginHostContext } from '../../engine/types';
import { normalizeVoiceMetadata } from '../../utils/waveform';
import { withTempDir } from './temp-fs';

const CHAT_ACTION_INTERVAL_MS = 4_000;
const MAX_CHAT_ACTION_SENDS = 30;

export type VoiceSourceKind = 'audio' | 'video' | '';

export function classifyVoiceMedia(message: Message | null | undefined): VoiceSourceKind {
  const media = message?.media;
  if (!media) return '';
  if (media.type === 'audio' || media.type === 'voice') {
    return 'audio';
  }
  if (media.type === 'video') {
    return 'video';
  }
  if (media.type === 'document') {
    const mime = (media.mimeType || '').toLowerCase();
    if (mime.startsWith('audio/')) return 'audio';
    if (mime.startsWith('video/')) return 'video';
  }
  return '';
}

export function parseVoiceNoteDeleteFlag(argsText: string): boolean {
  const tokens = argsText.trim() ? argsText.trim().split(/\s+/) : [];
  if (tokens.length === 0) return false;
  if (tokens.length === 1 && tokens[0] === '-d') return true;
  throw new Error(
    'Usage: reply to audio/video with `.vn [-d]`, or send `.vn -d` with media.',
  );
}

function getDownloadableLocation(message: Message): FileDownloadLocation | null {
  const media = message.media;
  if (!media) return null;
  if (
    media.type === 'audio' ||
    media.type === 'voice' ||
    media.type === 'video' ||
    media.type === 'document'
  ) {
    return media;
  }
  return null;
}

function startRecordingActionLoop(
  ctx: PluginContext,
  activeLoops: Set<() => void>,
): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let sends = 0;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    activeLoops.delete(stop);
  };
  activeLoops.add(stop);

  const tick = async () => {
    if (stopped || sends >= MAX_CHAT_ACTION_SENDS) {
      stop();
      return;
    }
    sends++;
    try {
      await ctx.client.sendChatAction(ctx.chatId, 'record_voice');
    } catch {
      stop();
      return;
    }
    if (!stopped && sends < MAX_CHAT_ACTION_SENDS) {
      timer = setTimeout(() => {
        void tick();
      }, CHAT_ACTION_INTERVAL_MS);
    } else {
      stop();
    }
  };

  void tick();
  return stop;
}

export function createVoiceNotePlugin(): Plugin {
  const activeActionStops = new Set<() => void>();

  return {
    id: 'voice_note',
    displayName: 'Voice Note',
    category: 'Media',
    description: 'Convert audio or video media to a voice note.',

    onEnable(_host: PluginHostContext) {
      // Stateless aside from transient chat-action timers.
    },

    onDisable() {
      for (const stop of Array.from(activeActionStops)) {
        stop();
      }
      activeActionStops.clear();
    },

    commands: [
      {
        trigger: 'vn',
        aliases: ['voice'],
        description: 'Convert audio or video media to a voice note.',
        usage: '[-d] (reply to audio/video or attach media)',
        examples: [
          { command: '.vn', description: 'Convert replied audio/video to a voice note.' },
          { command: '.vn -d', description: 'Convert attached media and delete the command message.' },
        ],
        sudo: true,
        share: true,
        grantable: true,
        handler: async (ctx: PluginContext) => {
          let deleteCommand = false;
          try {
            deleteCommand = parseVoiceNoteDeleteFlag(ctx.argsText);
          } catch (err) {
            await ctx.respond(err instanceof Error ? err.message : String(err), {
              parseMode: 'markdown',
            });
            return;
          }

          const reply = await ctx.getReply();
          const source = classifyVoiceMedia(ctx.message)
            ? ctx.message
            : reply && classifyVoiceMedia(reply)
              ? reply
              : null;

          if (!source) {
            await ctx.respond(
              'Reply to an audio or video message, or use `.vn` / `.voice` on one.',
              { parseMode: 'markdown' },
            );
            return;
          }

          const downloadLocation = getDownloadableLocation(source);
          if (!downloadLocation) {
            await ctx.respond('Could not locate media on the target message.');
            return;
          }

          if (!ctx.native.media.isAvailable) {
            await ctx.respond(
              '❌ Native Android media/FFmpeg bridge is unavailable on this device.',
            );
            return;
          }

          const replyToId =
            source.id === ctx.message.id
              ? (reply?.id ?? undefined)
              : source.id;

          const wakeTag = `voice-note:${ctx.chatId}:${ctx.message.id}`;
          try {
            await ctx.native.foregroundService.acquireCommandWakeLock(wakeTag, 120_000);
          } catch {
            // WakeLock is best-effort.
          }

          const stopActionRef: { fn: (() => void) | null } = { fn: null };
          try {
            await withTempDir('nekoub-voice-note-', async (dirPath, fs) => {
              const srcPath = fs.joinPath(dirPath, 'source');
              const dstPath = fs.joinPath(dirPath, 'voice-note.ogg');

              const downloadedPath = await ctx.client.downloadToFile(
                downloadLocation,
                srcPath,
              );
              if (!downloadedPath) {
                await ctx.respond('Could not download the source media.');
                return;
              }

              if (ctx.actorIsOwner && (deleteCommand || source.id !== ctx.message.id)) {
                try {
                  await ctx.delete();
                } catch (delErr) {
                  ctx.log('WARNING', `Could not delete .vn command message: ${String(delErr)}`);
                }
              }

              stopActionRef.fn = startRecordingActionLoop(ctx, activeActionStops);

              const converted = await ctx.native.media.audioToVoiceNote(
                downloadedPath,
                dstPath,
                { bitrateKbps: 48, sampleRate: 48000 },
              );
              const { duration, waveform } = normalizeVoiceMetadata({
                durationSeconds: converted.durationSeconds,
                waveformBase64: converted.waveformBase64,
                waveformBytes: converted.waveformBytes,
              });
              const voiceBytes = await fs.readBytes(converted.path || dstPath);

              await ctx.client.sendVoice(ctx.chatId, {
                file: voiceBytes,
                fileName: 'voice-note.ogg',
                duration,
                waveform,
                replyTo: replyToId,
              });
            });
          } catch (err) {
            const name = err instanceof Error ? err.name : 'Error';
            const detail = err instanceof Error ? err.message : String(err);
            ctx.log('ERROR', `[VOICE_NOTE] Conversion or send failed: ${detail}`);
            await ctx.client.sendText(
              ctx.chatId,
              `Could not make a voice note: ${name}`,
              { replyTo: reply?.id ?? (ctx.actorIsOwner ? undefined : ctx.message.id) },
            );
          } finally {
            stopActionRef.fn?.();
            try {
              await ctx.native.foregroundService.releaseCommandWakeLock(wakeTag);
            } catch {
              // Ignore WakeLock release errors.
            }
          }
        },
      },
    ],
  };
}
