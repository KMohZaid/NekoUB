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

const DC_SUBDOMAINS: Readonly<Record<number, string>> = {
  1: 'pluto',
  2: 'venus',
  3: 'aurora',
  4: 'vesta',
  5: 'flora',
};

interface RnWebSocketEvent {
  data?: unknown;
  code?: number;
  reason?: string;
  error?: unknown;
  message?: string;
}

class RnWebSocketConnection implements ITelegramConnection {
  #buffer = Bytes.alloc(0);
  #cv = new ConditionVariable();
  #error: Error | null = null;

  constructor(private readonly socket: WebSocket) {
    socket.addEventListener('message', (rawEvent: unknown) => {
      const event = rawEvent as RnWebSocketEvent;
      if (event.data instanceof ArrayBuffer) {
        const u8 = new Uint8Array(event.data);
        this.#buffer.writeSync(u8.length).set(u8);
        this.#buffer.disposeWriteSync();
        this.#cv.notify();
      } else if (ArrayBuffer.isView(event.data)) {
        const u8 = new Uint8Array(
          event.data.buffer,
          event.data.byteOffset,
          event.data.byteLength,
        );
        this.#buffer.writeSync(u8.length).set(u8);
        this.#buffer.disposeWriteSync();
        this.#cv.notify();
      }
    });

    socket.addEventListener('close', (rawEvent: unknown) => {
      if (this.#error) return;
      const event = rawEvent as RnWebSocketEvent;
      this.#error = new ConnectionClosedError(
        `WebSocket closed (${event.code ?? 0}: ${event.reason ?? ''})`,
      );
      this.#cv.notify();
    });

    socket.addEventListener('error', (rawEvent: unknown) => {
      if (this.#error) return;
      const event = rawEvent as RnWebSocketEvent;
      this.#error =
        event.error instanceof Error
          ? event.error
          : new Error(event.message ?? 'WebSocket connection error');
      this.#cv.notify();
    });
  }

  get remoteAddress(): string {
    return this.socket.url;
  }

  get localAddress(): string {
    throw new Error('.localAddress is not available for WebSocket connections');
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

    // Android OkHttp WebSocket bridge requires an exact ArrayBuffer slice so
    // non-zero byteOffset subarrays never corrupt outgoing MTProto frames.
    const exactBuffer =
      bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
        ? bytes.buffer
        : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);

    this.socket.send(exactBuffer as ArrayBuffer);
  }

  close(): void {
    if (!this.#error) {
      this.#error = new ConnectionClosedError('Connection closed by client');
    }
    this.#cv.notify();
    try {
      this.socket.close();
    } catch {
      // Ignore already-closed socket errors
    }
  }
}

export interface RnWebSocketTransportOptions {
  baseDomain?: string;
  subdomains?: Readonly<Record<number, string>>;
}

/**
 * React Native WebSocket MTProto transport using built-in Android OkHttp WebSocket.
 * Connects to `wss://{pluto|venus|aurora|vesta|flora}.web.telegram.org/apiws`
 * with subprotocol `binary` and `ObfuscatedPacketCodec(IntermediatePacketCodec)`.
 */
export class RnWebSocketTransport implements TelegramTransport {
  private readonly baseDomain: string;
  private readonly subdomains: Readonly<Record<number, string>>;

  constructor(options: RnWebSocketTransportOptions = {}) {
    this.baseDomain = options.baseDomain ?? 'web.telegram.org';
    this.subdomains = options.subdomains ?? DC_SUBDOMAINS;
  }

  async connect(dc: BasicDcOption, abortSignal: AbortSignal): Promise<ITelegramConnection> {
    const subdomain = this.subdomains[dc.id];
    if (!subdomain) {
      throw new Error(`Unsupported Telegram DC id for WebSocket transport: ${dc.id}`);
    }
    const url = `wss://${subdomain}.${this.baseDomain}/apiws${dc.testMode ? '_test' : ''}`;

    const socket = await new Promise<WebSocket>((resolve, reject) => {
      if (abortSignal.aborted) {
        reject(abortSignal.reason ?? new DOMException('Aborted', 'AbortError'));
        return;
      }

      const ws = new WebSocket(url, ['binary']);
      ws.binaryType = 'arraybuffer';

      const cleanup = (): void => {
        ws.removeEventListener('open', onOpen);
        ws.removeEventListener('error', onError);
        abortSignal.removeEventListener('abort', onAbort);
      };

      const onOpen = (): void => {
        cleanup();
        resolve(ws);
      };

      const onError = (rawEvent: unknown): void => {
        cleanup();
        const event = rawEvent as RnWebSocketEvent;
        reject(
          event.error instanceof Error
            ? event.error
            : new Error(event.message ?? `WebSocket connection failed (${url})`),
        );
      };

      const onAbort = (): void => {
        cleanup();
        try {
          ws.close();
        } catch {
          // ignore
        }
        reject(abortSignal.reason ?? new DOMException('Aborted', 'AbortError'));
      };

      ws.addEventListener('open', onOpen);
      ws.addEventListener('error', onError);
      abortSignal.addEventListener('abort', onAbort, { once: true });
    });

    return new RnWebSocketConnection(socket);
  }

  packetCodec(): IPacketCodec {
    return new ObfuscatedPacketCodec(new IntermediatePacketCodec());
  }
}
