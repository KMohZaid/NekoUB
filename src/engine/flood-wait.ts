import { parseFloodWaitSeconds } from './error-utils';

export function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return err instanceof Error && err.name === 'AbortError';
}

export function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'));
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface FloodWaitRetryOptions {
  signal?: AbortSignal;
  maxWaitSeconds?: number;
  onFloodWait?: (secondsRemaining: number) => void;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export async function withFloodWaitRetry<T>(
  operation: () => Promise<T>,
  options: FloodWaitRetryOptions = {},
): Promise<T> {
  const { signal, maxWaitSeconds = 180, onFloodWait, sleep = sleepWithSignal } = options;
  let hadFloodWait = false;

  while (true) {
    if (signal?.aborted) {
      if (hadFloodWait) onFloodWait?.(0);
      throw new DOMException('Aborted', 'AbortError');
    }

    try {
      const result = await operation();
      if (hadFloodWait) onFloodWait?.(0);
      return result;
    } catch (err) {
      if (isAbortError(err, signal)) {
        if (hadFloodWait) onFloodWait?.(0);
        throw err;
      }

      const waitSeconds = parseFloodWaitSeconds(err);
      if (waitSeconds === null || waitSeconds > maxWaitSeconds) {
        if (hadFloodWait) onFloodWait?.(0);
        throw err;
      }

      hadFloodWait = true;
      for (let remaining = waitSeconds; remaining > 0; remaining--) {
        onFloodWait?.(remaining);
        await sleep(1000, signal);
      }
      onFloodWait?.(0);
      hadFloodWait = false;
    }
  }
}
