import { Bytes } from '@fuman/io';
import { ConnectionClosedError } from '@fuman/net';
import { ConditionVariable } from '@fuman/utils';
import {
  IntermediatePacketCodec,
  ObfuscatedPacketCodec,
  type IPacketCodec,
  type ITelegramConnection,
  type TelegramTransport,
} from '@mtcute/core';
import type { BasicDcOption } from '@mtcute/core/utils.js';
import { RnWebSocketTransport, type RnWebSocketTransportOptions } from './ws-transport';

declare const require: ((id: string) => unknown) | undefined;

export type ActiveTransportMode = 'tcp' | 'websocket';

export interface NativeTcpEvent {
  type: 'data' | 'close' | 'error';
  id: number;
  data?: string;
  error?: string;
}

export interface NativeTcpModuleLike {
  connect(socketId: number, host: string, port: number, timeoutMs: number): Promise<void>;
  write(socketId: number, base64Data: string): Promise<void>;
  close(socketId: number): void;
  addListener?(eventName: string): void;
  removeListeners?(count: number): void;
}

export interface TcpEventSubscription {
  remove(): void;
}

export interface NativeTcpEnv {
  mod: NativeTcpModuleLike;
  subscribe(listener: (event: NativeTcpEvent) => void): TcpEventSubscription;
}

// Fast lookup tables for Base64 <-> Uint8Array (portable across Hermes & Node/Vitest)
const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = new Uint8Array(128).fill(255);
for (let i = 0; i < B64_CHARS.length; i++) {
  B64_LOOKUP[B64_CHARS.charCodeAt(i)] = i;
}

export function bytesToBase64(bytes: Uint8Array): string {
  const len = bytes.length;
  if (len === 0) return '';
  const chunks: string[] = [];
  let i = 0;
  for (; i + 2 < len; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    chunks.push(
      B64_CHARS[(n >>> 18) & 63] +
        B64_CHARS[(n >>> 12) & 63] +
        B64_CHARS[(n >>> 6) & 63] +
        B64_CHARS[n & 63],
    );
  }
  const rem = len - i;
  if (rem === 1) {
    const n = bytes[i];
    chunks.push(B64_CHARS[n >>> 2] + B64_CHARS[(n & 3) << 4] + '==');
  } else if (rem === 2) {
    const n = (bytes[i] << 8) | bytes[i + 1];
    chunks.push(
      B64_CHARS[n >>> 10] + B64_CHARS[(n >>> 4) & 63] + B64_CHARS[(n & 15) << 2] + '=',
    );
  }
  return chunks.join('');
}

export function base64ToBytes(b64: string): Uint8Array {
  let end = b64.length;
  while (end > 0 && (b64.charCodeAt(end - 1) <= 32 || b64[end - 1] === '=')) {
    end--;
  }
  if (end === 0) return new Uint8Array(0);

  // Strip whitespace if any (NekoTcpModule uses NO_WRAP, so fast path skips allocation)
  let clean = b64;
  let cleanLen = end;
  for (let k = 0; k < end; k++) {
    if (b64.charCodeAt(k) <= 32) {
      clean = b64.slice(0, end).replace(/\s+/g, '');
      cleanLen = clean.length;
      break;
    }
  }

  const outLen = (cleanLen * 3) >>> 2;
  const out = new Uint8Array(outLen);
  let outPos = 0;
  let acc = 0;
  let bits = 0;

  for (let i = 0; i < cleanLen; i++) {
    const code = clean.charCodeAt(i);
    if (code >= 128) continue;
    const val = B64_LOOKUP[code];
    if (val === 255) continue;
    acc = (acc << 6) | val;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[outPos++] = (acc >>> bits) & 0xff;
    }
  }
  return outPos === out.length ? out : out.subarray(0, outPos);
}

const EVENT_TCP = 'NekoTcpEvent';
let nextSocketId = 1;
let cachedEnv: NativeTcpEnv | null | undefined;

function resolveNativeTcpEnv(): NativeTcpEnv | null {
  if (cachedEnv !== undefined) return cachedEnv;
  try {
    if (typeof require !== 'function') {
      cachedEnv = null;
      return null;
    }
    const rn = require('react-native') as {
      DeviceEventEmitter?: {
        addListener(event: string, listener: (ev: NativeTcpEvent) => void): TcpEventSubscription;
      };
      NativeModules?: Record<string, unknown>;
      Platform?: { OS?: string };
    };
    if (rn?.Platform?.OS !== 'android') {
      cachedEnv = null;
      return null;
    }
    const mod = rn.NativeModules?.NekoTcpModule as Partial<NativeTcpModuleLike> | undefined;
    if (
      !mod ||
      typeof mod.connect !== 'function' ||
      typeof mod.write !== 'function' ||
      typeof mod.close !== 'function' ||
      !rn.DeviceEventEmitter
    ) {
      cachedEnv = null;
      return null;
    }
    const emitter = rn.DeviceEventEmitter;
    cachedEnv = {
      mod: mod as NativeTcpModuleLike,
      subscribe: (listener) => emitter.addListener(EVENT_TCP, listener),
    };
    return cachedEnv;
  } catch {
    cachedEnv = null;
    return null;
  }
}

export function isNativeTcpAvailable(): boolean {
  return resolveNativeTcpEnv() !== null;
}

class RnTcpConnection implements ITelegramConnection {
  #buffer = Bytes.alloc(0);
  #cv = new ConditionVariable();
  #error: Error | null = null;
  #closed = false;
  #subscription: TcpEventSubscription;

  constructor(
    private readonly socketId: number,
    private readonly address: string,
    private readonly env: NativeTcpEnv,
  ) {
    this.#subscription = env.subscribe((ev) => {
      if (!ev || ev.id !== this.socketId) return;
      if (ev.type === 'data') {
        if (!ev.data || this.#error) return;
        const u8 = base64ToBytes(ev.data);
        if (u8.length > 0) {
          this.#buffer.writeSync(u8.length).set(u8);
          this.#buffer.disposeWriteSync();
          this.#cv.notify();
        }
      } else if (ev.type === 'close') {
        if (!this.#error) {
          this.#error = new ConnectionClosedError(
            ev.error ? `TCP closed (${ev.error})` : 'TCP connection closed',
          );
        }
        this.#closed = true;
        this.#subscription.remove();
        this.#cv.notify();
      } else if (ev.type === 'error') {
        if (!this.#error) {
          this.#error = new ConnectionClosedError(ev.error || 'TCP socket error');
        }
        this.#closed = true;
        this.#subscription.remove();
        this.#cv.notify();
      }
    });
  }

  get remoteAddress(): string {
    return this.address;
  }

  get localAddress(): string {
    throw new Error('.localAddress is not available for native TCP connections');
  }

  async read(into: Uint8Array): Promise<number> {
    if (this.#buffer.available === 0) {
      if (this.#error) throw this.#error;
      await this.#cv.wait();
      if (this.#buffer.available === 0 && this.#error) {
        throw this.#error;
      }
    }
    const size = Math.min(this.#buffer.available, into.length);
    into.set(this.#buffer.readSync(size));
    this.#buffer.reclaim();
    return size;
  }

  async write(bytes: Uint8Array): Promise<void> {
    if (this.#error) throw this.#error;
    if (!bytes.length) return;
    try {
      await this.env.mod.write(this.socketId, bytesToBase64(bytes));
    } catch (err) {
      const wrapped =
        err instanceof Error ? new ConnectionClosedError(err.message) : new ConnectionClosedError('TCP write error');
      if (!this.#error) {
        this.#error = wrapped;
      }
      this.#cv.notify();
      throw wrapped;
    }
  }

  close(): void {
    if (!this.#error) {
      this.#error = new ConnectionClosedError('Connection closed by client');
    }
    if (!this.#closed) {
      this.#closed = true;
      this.#subscription.remove();
      try {
        this.env.mod.close(this.socketId);
      } catch {
        // Ignore already-closed native socket
      }
    }
    this.#cv.notify();
  }
}

export interface RnTcpTransportOptions {
  connectTimeoutMs?: number;
  env?: NativeTcpEnv;
}

/**
 * Direct Android native TCP MTProto transport backed by `NekoTcpModule` (`java.net.Socket`).
 * Uses `ObfuscatedPacketCodec(IntermediatePacketCodec)` directly to `dc.ipAddress:dc.port`.
 */
export class RnTcpTransport implements TelegramTransport {
  private readonly connectTimeoutMs: number;
  private readonly customEnv?: NativeTcpEnv;

  constructor(options: RnTcpTransportOptions = {}) {
    this.connectTimeoutMs = options.connectTimeoutMs ?? 7_000;
    this.customEnv = options.env;
  }

  async connect(dc: BasicDcOption, abortSignal: AbortSignal): Promise<ITelegramConnection> {
    const env = this.customEnv ?? resolveNativeTcpEnv();
    if (!env) {
      throw new Error('Native Android NekoTcpModule is unavailable');
    }
    if (abortSignal.aborted) {
      throw abortSignal.reason ?? new DOMException('Aborted', 'AbortError');
    }

    const socketId = nextSocketId++;
    if (nextSocketId > 0x7fff_0000) nextSocketId = 1;
    const address = `${dc.ipAddress}:${dc.port}`;

    // Attach listener BEFORE connect resolves so early server frames can never be dropped
    const conn = new RnTcpConnection(socketId, address, env);

    const onAbort = (): void => {
      conn.close();
    };
    abortSignal.addEventListener('abort', onAbort, { once: true });

    try {
      await env.mod.connect(socketId, dc.ipAddress, dc.port, this.connectTimeoutMs);
      if (abortSignal.aborted) {
        conn.close();
        throw abortSignal.reason ?? new DOMException('Aborted', 'AbortError');
      }
      return conn;
    } catch (err) {
      conn.close();
      throw err;
    } finally {
      abortSignal.removeEventListener('abort', onAbort);
    }
  }

  packetCodec(): IPacketCodec {
    return new ObfuscatedPacketCodec(new IntermediatePacketCodec());
  }
}

export interface RnAutoTransportOptions {
  tcp?: RnTcpTransportOptions;
  webSocket?: RnWebSocketTransportOptions;
  onTransportSelected?: (mode: ActiveTransportMode, detail: string) => void;
}

let globalActiveTransportMode: ActiveTransportMode = 'websocket';

export function getActiveTransportMode(): ActiveTransportMode {
  return globalActiveTransportMode;
}

/**
 * Android-first hybrid MTProto transport:
 *  1. Connects directly via native Android TCP (`dc.ipAddress:dc.port`, `TCP_NODELAY`,
 *     `SO_KEEPALIVE`, RX WakeLock pulse) — matching Telegram Android / Termux reliability.
 *  2. Automatically falls back to `RnWebSocketTransport` (`wss://*.web.telegram.org/apiws`)
 *     on non-Android hosts or restrictive networks blocking raw TCP port 443.
 *
 * Both transports share the identical `ObfuscatedPacketCodec(IntermediatePacketCodec)`.
 */
export class RnAutoTransport implements TelegramTransport {
  private readonly tcp: RnTcpTransport;
  private readonly ws: RnWebSocketTransport;
  private readonly tcpEnvOverride?: NativeTcpEnv;
  private readonly onTransportSelected?: (mode: ActiveTransportMode, detail: string) => void;
  private activeMode: ActiveTransportMode = 'websocket';

  constructor(options: RnAutoTransportOptions = {}) {
    this.tcpEnvOverride = options.tcp?.env;
    this.tcp = new RnTcpTransport(options.tcp);
    this.ws = new RnWebSocketTransport(options.webSocket);
    this.onTransportSelected = options.onTransportSelected;
  }

  get mode(): ActiveTransportMode {
    return this.activeMode;
  }

  async connect(dc: BasicDcOption, abortSignal: AbortSignal): Promise<ITelegramConnection> {
    const canTryTcp = Boolean(this.tcpEnvOverride) || isNativeTcpAvailable();
    if (canTryTcp) {
      try {
        const conn = await this.tcp.connect(dc, abortSignal);
        this.activeMode = 'tcp';
        globalActiveTransportMode = 'tcp';
        this.onTransportSelected?.('tcp', `${dc.ipAddress}:${dc.port}`);
        return conn;
      } catch (err) {
        if (abortSignal.aborted) throw err;
        // Fall through to WebSocket gateway when raw TCP is blocked by carrier/firewall
      }
    }

    const conn = await this.ws.connect(dc, abortSignal);
    this.activeMode = 'websocket';
    globalActiveTransportMode = 'websocket';
    this.onTransportSelected?.('websocket', conn.remoteAddress);
    return conn;
  }

  packetCodec(): IPacketCodec {
    return new ObfuscatedPacketCodec(new IntermediatePacketCodec());
  }
}
