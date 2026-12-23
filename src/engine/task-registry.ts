import type { RunningTaskEntry } from './types';

/**
 * Tracks active cancellable tasks (`.eval`, `.exec`, `.spam`) so `.kill` and
 * service shutdown can terminate them cleanly.
 */
export class TaskRegistry {
  private readonly tasks = new Map<string, RunningTaskEntry>();
  private readonly listeners = new Set<() => void>();

  register(entry: RunningTaskEntry): void {
    this.tasks.set(entry.key, entry);
    this.notify();
  }

  unregister(key: string): void {
    if (this.tasks.delete(key)) {
      this.notify();
    }
  }

  get(key: string): RunningTaskEntry | undefined {
    return this.tasks.get(key);
  }

  get size(): number {
    return this.tasks.size;
  }

  list(): RunningTaskEntry[] {
    return Array.from(this.tasks.values());
  }

  async killAll(): Promise<RunningTaskEntry[]> {
    const entries = this.list();
    this.tasks.clear();
    this.notify();

    await Promise.all(
      entries.map(async (entry) => {
        try {
          await entry.cancel();
        } catch {
          // Ignore individual task cancel failure
        }
      }),
    );

    return entries;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // Ignore subscriber error
      }
    }
  }
}
