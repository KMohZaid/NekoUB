/**
 * Mandatory Hermes runtime polyfills for @mtcute/core + @fuman/* on React Native Android.
 *
 * MUST be imported as the very first line of `index.js` before React, HeadlessJS,
 * or any @mtcute/* module loads.
 *
 * Covers all 6 verified Hermes/RN runtime gaps:
 *  1. crypto.getRandomValues (Android SecureRandom via react-native-get-random-values)
 *  2. ReadableStream / WritableStream / TransformStream (upload-file.js unguarded instanceof)
 *  3. TextEncoder (with encodeInto) & TextDecoder (@fuman/utils + @fuman/net)
 *  4. performance.now & finite performance.timeOrigin (prevents NaN MTProto msg_id)
 *  5. DOMException (download-iterable.js + AbortController)
 *  6. AbortSignal.prototype.throwIfAborted & AbortSignal.any (@mtcute/core + @fuman/net)
 */
import 'react-native-get-random-values';
import 'web-streams-polyfill/polyfill';
import 'fast-text-encoding';

const g = globalThis as unknown as Record<string, unknown>;

// 1. Ensure TextEncoder.prototype.encodeInto exists (@fuman/net/websocket.js)
interface TextEncoderLike {
  encode(input?: string): Uint8Array;
  encodeInto?: (
    source: string,
    destination: Uint8Array,
  ) => { read: number; written: number };
}

const TextEncoderCtor = g.TextEncoder as
  | { prototype: TextEncoderLike }
  | undefined;

if (TextEncoderCtor && typeof TextEncoderCtor.prototype.encodeInto !== 'function') {
  TextEncoderCtor.prototype.encodeInto = function encodeInto(
    source: string,
    destination: Uint8Array,
  ): { read: number; written: number } {
    const encoded = this.encode(source);
    const written = Math.min(encoded.length, destination.length);
    destination.set(encoded.subarray(0, written));
    return { read: source.length, written };
  };
}

// 2. Ensure performance.now() & finite performance.timeOrigin > 0
//    CRITICAL: @mtcute/core/network/mtproto-session.js computes
//    `_timeOffset = Math.floor(performance.timeOrigin / 1e3)`.
//    If timeOrigin is undefined or 0, MTProto msg_id becomes NaN/corrupted.
interface PerformanceLike {
  now(): number;
  timeOrigin?: number;
}

const perf = g.performance as PerformanceLike | undefined;
if (!perf || typeof perf.now !== 'function') {
  const bootTime = Date.now();
  g.performance = {
    timeOrigin: bootTime,
    now: () => Date.now() - bootTime,
  };
} else if (
  typeof perf.timeOrigin !== 'number' ||
  !Number.isFinite(perf.timeOrigin) ||
  perf.timeOrigin <= 0
) {
  const computedOrigin = Date.now() - perf.now();
  try {
    Object.defineProperty(perf, 'timeOrigin', {
      value: computedOrigin,
      configurable: true,
      writable: false,
    });
  } catch {
    perf.timeOrigin = computedOrigin;
  }
}

// 3. DOMException (used by @mtcute/core download-iterable.js & AbortController)
if (typeof g.DOMException === 'undefined') {
  class PolyfillDOMException extends Error {
    override name: string;

    constructor(message = '', name = 'Error') {
      super(message);
      this.name = name;
    }
  }
  g.DOMException = PolyfillDOMException;
}

// 4. AbortSignal.prototype.throwIfAborted & AbortSignal.any
interface AbortSignalLike {
  readonly aborted: boolean;
  readonly reason?: unknown;
  addEventListener(
    type: 'abort',
    listener: (ev: { target?: AbortSignalLike | null }) => void,
    options?: { once?: boolean },
  ): void;
  removeEventListener(
    type: 'abort',
    listener: (ev: { target?: AbortSignalLike | null }) => void,
  ): void;
  throwIfAborted?: () => void;
}

interface AbortSignalCtorLike {
  prototype: AbortSignalLike;
  any?: (signals: Iterable<AbortSignalLike>) => AbortSignalLike;
}

const AbortSignalCtor = g.AbortSignal as AbortSignalCtorLike | undefined;
if (AbortSignalCtor) {
  if (typeof AbortSignalCtor.prototype.throwIfAborted !== 'function') {
    AbortSignalCtor.prototype.throwIfAborted = function throwIfAborted(): void {
      if (this.aborted) {
        const DOMExc = g.DOMException as new (msg?: string, name?: string) => Error;
        throw this.reason ?? new DOMExc('The operation was aborted.', 'AbortError');
      }
    };
  }

  if (typeof AbortSignalCtor.any !== 'function') {
    AbortSignalCtor.any = function any(
      signals: Iterable<AbortSignalLike>,
    ): AbortSignalLike {
      const AbortControllerCtor = g.AbortController as new () => {
        signal: AbortSignalLike;
        abort(reason?: unknown): void;
      };
      const controller = new AbortControllerCtor();
      const list = Array.from(signals);

      for (const sig of list) {
        if (sig.aborted) {
          controller.abort(sig.reason);
          return controller.signal;
        }
      }

      const onAbort = (ev: { target?: AbortSignalLike | null }) => {
        for (const sig of list) {
          sig.removeEventListener('abort', onAbort);
        }
        controller.abort(ev?.target?.reason);
      };

      for (const sig of list) {
        sig.addEventListener('abort', onAbort, { once: true });
      }

      return controller.signal;
    };
  }
}

// 5. queueMicrotask safety fallback (@mtcute/core/utils/early-timer.js)
if (typeof g.queueMicrotask !== 'function') {
  g.queueMicrotask = (cb: () => void) => {
    void Promise.resolve().then(cb);
  };
}

export {};
