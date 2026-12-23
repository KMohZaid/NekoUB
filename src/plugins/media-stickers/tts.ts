/**
 * Text-to-Speech plugin (`.say` / `.tts`):
 *  - Kokoro 82M Gradio SSE + HLS `.aac` synthesis (all 28 voices)
 *  - Pure-TypeScript Microsoft Edge TTS WebSocket synthesis (`-e` / `--edge` / `-v edge`)
 *  - Multi-voice dialogue mode (`-m`), per-speaker speeds, 0.28s pauses, Opus OGG + 63-byte waveform
 *  - Optional metadata caption (`-i`) and chunked blockquote transcript reply (`-t`)
 *
 * Faithful TypeScript port of NekoUB's `plugins/tts.py`.
 */
import type { Plugin, PluginContext, PluginHostContext } from '../../engine/types';
import {
  DEFAULT_EDGE_VOICE,
  DEFAULT_KOKORO_URL,
  EDGE_VOICE,
  KOKORO_VOICE_NAMES,
  formatTtsHelpHtml,
  parseTtsCommandArgs,
  parseTtsDialogue,
  synthesizeEdgeTts,
  synthesizeKokoro,
  type TtsDialogueTurn,
} from '../../utils/tts-engines';
import { normalizeVoiceMetadata } from '../../utils/waveform';
import { withTempDir, type TempFsAdapter } from './temp-fs';

const CHAT_ACTION_INTERVAL_MS = 4_000;
const MAX_CHAT_ACTION_SENDS = 30;
const FREE_MESSAGE_LIMIT = 3700;
const PREMIUM_MESSAGE_LIMIT = 7700;
const FREE_CAPTION_LIMIT = 1020;
const PREMIUM_CAPTION_LIMIT = 4090;
const INTER_TURN_SILENCE_SECONDS = '0.28';

function escapeHtml(text: string): string {
  return (text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeConcatPath(filePath: string): string {
  return filePath.replace(/'/g, "'\\''");
}

function splitTextIntoChunks(text: string, limit: number): string[] {
  const chunks: string[] = [];
  let current = '';
  for (const line of text.split(/\r?\n/)) {
    const pieces: string[] = [];
    if (line.length > limit) {
      let remainder = line;
      while (remainder.length > limit) {
        let splitAt = remainder.lastIndexOf(' ', limit);
        if (splitAt <= 0) splitAt = limit;
        pieces.push(remainder.slice(0, splitAt));
        remainder = remainder.slice(splitAt).trimStart();
      }
      if (remainder) pieces.push(remainder);
    } else {
      pieces.push(line);
    }

    for (const piece of pieces) {
      const candidate = current ? `${current}\n${piece}` : piece;
      if (candidate.length > limit) {
        if (current) chunks.push(current);
        current = piece;
      } else {
        current = candidate;
      }
    }
  }
  if (current) chunks.push(current);
  return chunks.length > 0 ? chunks : [''];
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

async function runFfmpegChecked(
  ctx: PluginContext,
  args: string[],
): Promise<void> {
  const result = await ctx.native.media.runFFmpeg(args);
  if (result.returnCode !== 0) {
    const tail = (result.logs || '').trim().slice(-500);
    throw new Error(tail || `FFmpeg exited with code ${result.returnCode}`);
  }
}

async function synthesizeTurnsToOpus(
  ctx: PluginContext,
  turns: TtsDialogueTurn[],
  dirPath: string,
  fs: TempFsAdapter,
  abortSignal: AbortSignal,
): Promise<string> {
  const kokoroUrl = ctx.config.kokoroBaseUrl || DEFAULT_KOKORO_URL;
  const edgeVoice = ctx.config.ttsEdgeVoice || DEFAULT_EDGE_VOICE;
  const segmentRows: string[] = [];

  for (let i = 0; i < turns.length; i++) {
    if (abortSignal.aborted) {
      throw new Error('TTS synthesis cancelled.');
    }
    const turn = turns[i];
    const indexTag = String(i).padStart(3, '0');
    const wavPath = fs.joinPath(dirPath, `turn-${indexTag}.wav`);

    if (turn.voice === EDGE_VOICE) {
      const mp3Bytes = await synthesizeEdgeTts(turn.text, turn.speed, {
        edgeVoice,
        abortSignal,
      });
      const mp3Path = fs.joinPath(dirPath, `turn-${indexTag}.mp3`);
      await fs.writeBytes(mp3Path, mp3Bytes);
      await runFfmpegChecked(ctx, [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        mp3Path,
        '-ar',
        '24000',
        '-ac',
        '1',
        '-c:a',
        'pcm_s16le',
        wavPath,
      ]);
    } else {
      const aacSegments = await synthesizeKokoro(turn.text, turn.voice, turn.speed, {
        baseUrl: kokoroUrl,
        abortSignal,
      });
      const partRows: string[] = [];
      for (let j = 0; j < aacSegments.length; j++) {
        const partPath = fs.joinPath(
          dirPath,
          `turn-${indexTag}-part-${String(j).padStart(4, '0')}.aac`,
        );
        await fs.writeBytes(partPath, aacSegments[j]);
        partRows.push(`file '${escapeConcatPath(partPath)}'`);
      }
      const inputListPath = fs.joinPath(dirPath, `turn-${indexTag}-input.txt`);
      await fs.writeText(inputListPath, `${partRows.join('\n')}\n`);
      await runFfmpegChecked(ctx, [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'concat',
        '-safe',
        '0',
        '-i',
        inputListPath,
        '-ar',
        '24000',
        '-ac',
        '1',
        '-c:a',
        'pcm_s16le',
        wavPath,
      ]);
    }

    segmentRows.push(`file '${escapeConcatPath(wavPath)}'`);

    if (i + 1 < turns.length) {
      const silencePath = fs.joinPath(dirPath, `silence-${indexTag}.wav`);
      await runFfmpegChecked(ctx, [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'anullsrc=r=24000:cl=mono',
        '-t',
        INTER_TURN_SILENCE_SECONDS,
        '-c:a',
        'pcm_s16le',
        silencePath,
      ]);
      segmentRows.push(`file '${escapeConcatPath(silencePath)}'`);
    }
  }

  const allListPath = fs.joinPath(dirPath, 'all.txt');
  await fs.writeText(allListPath, `${segmentRows.join('\n')}\n`);

  const outputPath = fs.joinPath(dirPath, 'tts.ogg');
  await runFfmpegChecked(ctx, [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'concat',
    '-safe',
    '0',
    '-i',
    allListPath,
    '-c:a',
    'libopus',
    '-b:a',
    '48k',
    '-ar',
    '48000',
    '-ac',
    '1',
    outputPath,
  ]);

  return outputPath;
}

async function isAccountPremium(ctx: PluginContext): Promise<boolean> {
  try {
    const me = await ctx.client.getMe();
    return Boolean(me.isPremium);
  } catch {
    return false;
  }
}

export function createTtsPlugin(): Plugin {
  const activeActionStops = new Set<() => void>();
  const activeAborts = new Set<AbortController>();

  return {
    id: 'tts',
    displayName: 'Text to Speech',
    category: 'Media',
    description: 'Convert text to speech with Kokoro 82M or Microsoft Edge TTS.',

    onEnable(_host: PluginHostContext) {
      // Ready immediately.
    },

    onDisable() {
      for (const stop of Array.from(activeActionStops)) {
        stop();
      }
      activeActionStops.clear();
      for (const ctrl of Array.from(activeAborts)) {
        ctrl.abort();
      }
      activeAborts.clear();
    },

    commands: [
      {
        trigger: 'say',
        aliases: ['tts'],
        description:
          'Convert text or a replied message into a voice note using Kokoro 82M or Edge TTS.',
        usage: '[-m] [-v voice] [-e] [-s speed] [-i] [-t] <text>',
        examples: [
          { command: '.say Hello, how are you?', description: 'Speak text with default Kokoro voice.' },
          { command: '.say -v heart -s 0.9 Hello there!', description: 'Use Heart voice at 0.9x speed.' },
          { command: '.say -e Good morning!', description: 'Speak using Microsoft Edge TTS.' },
          {
            command: '.say -m\nAdam: Hello!\nGeorge 1.1: Hey there!',
            description: 'Multi-voice dialogue.',
          },
        ],
        sudo: true,
        share: true,
        grantable: true,
        handler: async (ctx: PluginContext) => {
          const rawArgs = ctx.argsText;
          const reply = await ctx.getReply();

          if (!rawArgs.trim() && !reply) {
            await ctx.respond(formatTtsHelpHtml(ctx.matchedPrefix), {
              parseMode: 'html',
            });
            return;
          }

          const originalReplyId = reply
            ? reply.id
            : ctx.actorIsOwner
              ? undefined
              : ctx.message.id;
          const replyText = reply?.text || '';

          let parsed;
          try {
            parsed = parseTtsCommandArgs(
              rawArgs,
              ctx.config.ttsDefaultVoice || 'adam',
            );
          } catch (err) {
            await ctx.respond(
              `❌ ${escapeHtml(err instanceof Error ? err.message : String(err))}`,
              { parseMode: 'html' },
            );
            return;
          }

          const text = parsed.text || replyText;
          let turns: TtsDialogueTurn[];
          try {
            if (!text.trim()) {
              throw new Error('Provide text or reply to a text message.');
            }
            turns = parsed.multi
              ? parseTtsDialogue(text)
              : [{ voice: parsed.voice, speed: parsed.speed, text }];
          } catch (err) {
            await ctx.respond(
              `❌ ${escapeHtml(err instanceof Error ? err.message : String(err))}`,
              { parseMode: 'html' },
            );
            return;
          }

          if (!ctx.native.media.isAvailable) {
            await ctx.respond(
              '❌ Native Android media/FFmpeg bridge is unavailable on this device.',
            );
            return;
          }

          if (ctx.actorIsOwner) {
            try {
              await ctx.delete();
            } catch (delErr) {
              ctx.log('WARNING', `[TTS] Could not delete command message: ${String(delErr)}`);
            }
          }

          const abortCtrl = new AbortController();
          activeAborts.add(abortCtrl);
          const stopAction = startRecordingActionLoop(ctx, activeActionStops);
          const wakeTag = `tts:${ctx.chatId}:${ctx.message.id}`;
          const startedAt = Date.now();

          try {
            await ctx.native.foregroundService.acquireCommandWakeLock(wakeTag, 180_000);
          } catch {
            // WakeLock is best-effort.
          }

          try {
            await withTempDir('nekoub-tts-', async (dirPath, fs) => {
              const outputPath = await synthesizeTurnsToOpus(
                ctx,
                turns,
                dirPath,
                fs,
                abortCtrl.signal,
              );
              const meta = await ctx.native.media.extractVoiceMetadata(outputPath);
              const { duration, waveform } = normalizeVoiceMetadata(meta);
              const elapsedSec = (Date.now() - startedAt) / 1000;
              const durationText = `${Math.floor(duration / 60)}:${String(duration % 60).padStart(2, '0')}`;

              const uniqueVoices: string[] = [];
              for (const turn of turns) {
                const label =
                  turn.voice === EDGE_VOICE
                    ? 'Edge TTS'
                    : (KOKORO_VOICE_NAMES[turn.voice] ?? turn.voice);
                if (!uniqueVoices.includes(label)) {
                  uniqueVoices.push(label);
                }
              }
              const voiceLabel = uniqueVoices.join(', ');
              const allEdge = turns.every((t) => t.voice === EDGE_VOICE);

              const metadataLine = allEdge
                ? `Edge TTS · ${text.length} chars · ${voiceLabel} · generated in ${elapsedSec.toFixed(1)}s · speech ${durationText}`
                : `Kokoro 82M${parsed.multi ? ' multi-voice' : ''} · CPU · ${text.length} chars · ${voiceLabel} · generated in ${elapsedSec.toFixed(1)}s · speech ${durationText}`;

              const isPremium = parsed.info || parsed.transcript
                ? await isAccountPremium(ctx)
                : false;

              let caption = parsed.info ? metadataLine : '';
              if (parsed.info && parsed.transcript) {
                const captionLimit = isPremium
                  ? PREMIUM_CAPTION_LIMIT
                  : FREE_CAPTION_LIMIT;
                if (text.length + metadataLine.length + 2 <= captionLimit) {
                  caption = `${metadataLine}\n\n${escapeHtml(text)}`;
                }
              }

              const voiceBytes = await fs.readBytes(outputPath);
              const voiceMsg = await ctx.client.sendVoice(ctx.chatId, {
                file: voiceBytes,
                fileName: 'tts.ogg',
                caption: caption || undefined,
                parseMode: caption ? 'html' : undefined,
                duration,
                waveform,
                replyTo: originalReplyId,
              });

              if (parsed.transcript) {
                const msgLimit = isPremium
                  ? PREMIUM_MESSAGE_LIMIT
                  : FREE_MESSAGE_LIMIT;
                const chunks = splitTextIntoChunks(text, msgLimit);
                for (let idx = 0; idx < chunks.length; idx++) {
                  if (idx > 0) await sleep(1500);
                  const pagination =
                    chunks.length > 1 ? ` (${idx + 1}/${chunks.length})` : '';
                  await ctx.client.replyText(
                    voiceMsg,
                    `<b>Transcription${pagination}:</b>\n<blockquote>${escapeHtml(chunks[idx])}</blockquote>`,
                    { parseMode: 'html' },
                  );
                }
              }
            });
          } catch (err) {
            const name = err instanceof Error ? err.name : 'Error';
            const detail = err instanceof Error ? err.message : String(err);
            ctx.log('ERROR', `[TTS] Synthesis or sending failed: ${detail}`);
            await ctx.client.sendText(
              ctx.chatId,
              `❌ ${escapeHtml(`TTS failed: ${name}: ${detail}`)}`,
              {
                parseMode: 'html',
                replyTo: originalReplyId ?? (ctx.actorIsOwner ? undefined : ctx.message.id),
              },
            );
          } finally {
            stopAction();
            activeAborts.delete(abortCtrl);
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
