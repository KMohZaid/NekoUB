/**
 * Cross-environment temp file adapter for media/sticker plugins.
 *
 * On React Native / Expo Android: backed by `expo-file-system` v19 (`Paths.cache`, `Directory`, `File`),
 * returning clean POSIX filesystem paths (no `file://` prefix) for native FFmpeg/Bitmap modules.
 * In Vitest / unit tests: inject an in-memory or Node adapter via `setTempFsAdapter`.
 */

export interface TempFsAdapter {
  createTempDir(prefix: string): Promise<string>;
  joinPath(dir: string, ...segments: string[]): string;
  writeBytes(filePath: string, data: Uint8Array): Promise<void>;
  writeText(filePath: string, text: string): Promise<void>;
  readBytes(filePath: string): Promise<Uint8Array>;
  fileSize(filePath: string): Promise<number>;
  remove(targetPath: string): Promise<void>;
}

export function stripFileScheme(uriOrPath: string): string {
  if (uriOrPath.startsWith('file://')) {
    return uriOrPath.slice('file://'.length);
  }
  return uriOrPath;
}

export function toFileUri(pathOrUri: string): string {
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(pathOrUri)) {
    return pathOrUri;
  }
  return pathOrUri.startsWith('/') ? `file://${pathOrUri}` : `file:///${pathOrUri}`;
}

export function joinPosixPath(base: string, ...segments: string[]): string {
  let result = base.replace(/\/+$/, '');
  for (const seg of segments) {
    const clean = seg.replace(/^\/+/, '').replace(/\/+$/, '');
    if (clean) {
      result = result ? `${result}/${clean}` : clean;
    }
  }
  return result;
}

function randomSuffix(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

interface ExpoFsLike {
  Paths: { cache: { uri: string } };
  Directory: new (...uris: string[]) => {
    uri: string;
    exists: boolean;
    create(opts?: { intermediates?: boolean; idempotent?: boolean }): void;
    delete(): void;
  };
  File: new (...uris: string[]) => {
    uri: string;
    exists: boolean;
    size?: number | null;
    write(content: string | Uint8Array): void;
    bytes(): Promise<Uint8Array>;
    delete(): void;
  };
}

let cachedExpoFs: ExpoFsLike | null | undefined;

function getExpoFs(): ExpoFsLike | null {
  if (cachedExpoFs !== undefined) return cachedExpoFs;
  try {
    // Lazy require avoids breaking non-RN environments during module evaluation,
    // while keeping Metro static resolution happy for Expo Android bundles.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('expo-file-system') as ExpoFsLike;
    if (mod && mod.Paths && mod.File && mod.Directory) {
      cachedExpoFs = mod;
      return cachedExpoFs;
    }
  } catch {
    // Not in Expo runtime.
  }
  cachedExpoFs = null;
  return null;
}

function createDefaultExpoAdapter(): TempFsAdapter {
  const ensureExpo = (): ExpoFsLike => {
    const fs = getExpoFs();
    if (!fs) {
      throw new Error(
        'expo-file-system is unavailable; call setTempFsAdapter() in non-Expo environments.',
      );
    }
    return fs;
  };

  return {
    async createTempDir(prefix: string): Promise<string> {
      const fs = ensureExpo();
      const cacheRoot = stripFileScheme(fs.Paths.cache.uri).replace(/\/+$/, '');
      const dirPath = joinPosixPath(cacheRoot, `${prefix}${randomSuffix()}`);
      const dir = new fs.Directory(toFileUri(dirPath));
      dir.create({ intermediates: true, idempotent: true });
      return dirPath;
    },

    joinPath: joinPosixPath,

    async writeBytes(filePath: string, data: Uint8Array): Promise<void> {
      const fs = ensureExpo();
      const file = new fs.File(toFileUri(filePath));
      file.write(data);
    },

    async writeText(filePath: string, text: string): Promise<void> {
      const fs = ensureExpo();
      const file = new fs.File(toFileUri(filePath));
      file.write(text);
    },

    async readBytes(filePath: string): Promise<Uint8Array> {
      const fs = ensureExpo();
      const file = new fs.File(toFileUri(filePath));
      return await file.bytes();
    },

    async fileSize(filePath: string): Promise<number> {
      const fs = ensureExpo();
      const file = new fs.File(toFileUri(filePath));
      if (typeof file.size === 'number') {
        return file.size;
      }
      const bytes = await file.bytes();
      return bytes.byteLength;
    },

    async remove(targetPath: string): Promise<void> {
      const fs = ensureExpo();
      const uri = toFileUri(targetPath);
      try {
        const dir = new fs.Directory(uri);
        if (dir.exists) {
          dir.delete();
          return;
        }
      } catch {
        // Not a directory; try as file.
      }
      try {
        const file = new fs.File(uri);
        if (file.exists) {
          file.delete();
        }
      } catch {
        // Best-effort cleanup.
      }
    },
  };
}

let activeAdapter: TempFsAdapter | null = null;

export function setTempFsAdapter(adapter: TempFsAdapter | null): void {
  activeAdapter = adapter;
}

export function getTempFs(): TempFsAdapter {
  if (!activeAdapter) {
    activeAdapter = createDefaultExpoAdapter();
  }
  return activeAdapter;
}

/**
 * Create a scoped temp directory, run `fn(dirPath, fs)`, and remove the directory in `finally`.
 */
export async function withTempDir<T>(
  prefix: string,
  fn: (dirPath: string, fs: TempFsAdapter) => Promise<T>,
): Promise<T> {
  const fs = getTempFs();
  const dirPath = await fs.createTempDir(prefix);
  try {
    return await fn(dirPath, fs);
  } finally {
    try {
      await fs.remove(dirPath);
    } catch {
      // Best-effort temp cleanup.
    }
  }
}
