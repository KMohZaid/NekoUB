import { ConnectionClosedError } from '@fuman/net';
import type { BasicDcOption } from '@mtcute/core/utils.js';
import { describe, expect, it, vi } from 'vitest';
import {
  RnAutoTransport,
  RnTcpTransport,
  base64ToBytes,
  bytesToBase64,
  type NativeTcpEnv,
  type NativeTcpEvent,
} from '../../src/platform/rn/tcp-transport';

const DC5: BasicDcOption = {
  id: 5,
  ipAddress: '91.108.56.180',
  port: 443,
};

function createFakeTcpEnv(opts?: { failConnect?: boolean; failWrite?: boolean }) {
  const listeners = new Set<(ev: NativeTcpEvent) => void>();
  const connected: Array<{ id: number; host: string; port: number }> = [];
  const written: Array<{ id: number; bytes: Uint8Array }> = [];
  const closed: number[] = [];

  const env: NativeTcpEnv = {
    mod: {
      connect: vi.fn(async (socketId, host, port) => {
        if (opts?.failConnect) {
          throw new Error('ECONNREFUSED');
        }
        connected.push({ id: socketId, host, port });
      }),
      write: vi.fn(async (socketId, b64) => {
        if (opts?.failWrite) {
          throw new Error('EPIPE');
        }
        written.push({ id: socketId, bytes: base64ToBytes(b64) });
      }),
      close: vi.fn((socketId) => {
        closed.push(socketId);
      }),
    },
    subscribe(listener) {
      listeners.add(listener);
      return {
        remove() {
          listeners.delete(listener);
        },
      };
    },
  };

  const emit = (ev: NativeTcpEvent) => {
    for (const l of [...listeners]) l(ev);
  };

  return { env, connected, written, closed, emit };
}

describe('RnTcpTransport & Base64 helpers', () => {
  it('round-trips arbitrary binary buffers across all byte values and padding lengths', () => {
    for (const len of [0, 1, 2, 3, 4, 15, 16, 17, 256, 513]) {
      const src = new Uint8Array(len);
      for (let i = 0; i < len; i++) src[i] = (i * 37 + 13) & 0xff;
      const b64 = bytesToBase64(src);
      expect(b64).toBe(Buffer.from(src).toString('base64'));
      const decoded = base64ToBytes(b64);
      expect(Buffer.from(decoded).equals(Buffer.from(src))).toBe(true);
    }
  });

  it('streams ordered reads and writes over native TCP and propagates EOF / write failures', async () => {
    const fake = createFakeTcpEnv();
    const transport = new RnTcpTransport({ env: fake.env, connectTimeoutMs: 5_000 });
    const ac = new AbortController();

    const conn = await transport.connect(DC5, ac.signal);
    expect(fake.connected).toHaveLength(1);
    expect(fake.connected[0].host).toBe('91.108.56.180');
    expect(fake.connected[0].port).toBe(443);
    expect(conn.remoteAddress).toBe('91.108.56.180:443');

    const socketId = fake.connected[0].id;
    const payload = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    await conn.write(payload);
    expect(fake.written).toHaveLength(1);
    expect(Buffer.from(fake.written[0].bytes).equals(Buffer.from(payload))).toBe(true);

    // Emit two chunks and verify ordered streaming read across small destination buffer
    const readPromise = conn.read(new Uint8Array(3));
    fake.emit({ type: 'data', id: socketId, data: bytesToBase64(new Uint8Array([10, 20, 30, 40])) });
    fake.emit({ type: 'data', id: socketId, data: bytesToBase64(new Uint8Array([50, 60])) });

    const out1 = new Uint8Array(3);
    const n1 = await readPromise;
    expect(n1).toBe(3);

    const out2 = new Uint8Array(10);
    const n2 = await conn.read(out2);
    expect(n2).toBe(3);
    expect(Array.from(out2.subarray(0, n2))).toEqual([40, 50, 60]);
    expect(out1.length).toBe(3);

    // Native EOF rejects pending reads with ConnectionClosedError
    const eofRead = conn.read(new Uint8Array(8));
    fake.emit({ type: 'close', id: socketId, error: 'EOF' });
    await expect(eofRead).rejects.toBeInstanceOf(ConnectionClosedError);
  });

  it('propagates native TCP write errors immediately as ConnectionClosedError', async () => {
    const fake = createFakeTcpEnv({ failWrite: true });
    const transport = new RnTcpTransport({ env: fake.env });
    const conn = await transport.connect(DC5, new AbortController().signal);
    await expect(conn.write(new Uint8Array([1, 2, 3]))).rejects.toBeInstanceOf(ConnectionClosedError);
  });

  it('RnAutoTransport prefers native TCP when available and reports selected mode', async () => {
    const fake = createFakeTcpEnv();
    const selected: Array<{ mode: string; detail: string }> = [];
    const transport = new RnAutoTransport({
      tcp: { env: fake.env },
      onTransportSelected: (mode, detail) => selected.push({ mode, detail }),
    });

    const conn = await transport.connect(DC5, new AbortController().signal);
    expect(transport.mode).toBe('tcp');
    expect(selected).toEqual([{ mode: 'tcp', detail: '91.108.56.180:443' }]);
    conn.close();
    expect(fake.closed).toHaveLength(1);
  });
});
