import type {
  StickerDuplicateMatch,
  StickerFingerprintKind,
  StickerIndexStore,
  StickerItemRecord,
  StickerPackRecord,
} from '../engine/types';
import type { NekoDatabase } from './database';

interface PackRow {
  pack_id: string;
  short_name: string;
  is_emoji: number;
  is_archived: number;
  updated_at: number;
}

interface ItemRow {
  pack_id: string;
  document_id: string;
  file_unique_id: string | null;
  mime_type: string | null;
  size: number | null;
  is_video: number;
  fingerprint_kind: string | null;
  fingerprint: string | null;
  verified: number;
}

interface DuplicateCandidateRow {
  pack_id: string;
  short_name: string;
  document_id: string;
  fingerprint: string;
}

function mapPack(row: PackRow): StickerPackRecord {
  return {
    packId: row.pack_id,
    shortName: row.short_name,
    isEmoji: row.is_emoji === 1,
    isArchived: row.is_archived === 1,
    updatedAt: row.updated_at,
  };
}

function mapItem(row: ItemRow): StickerItemRecord {
  return {
    packId: row.pack_id,
    documentId: row.document_id,
    fileUniqueId: row.file_unique_id,
    mimeType: row.mime_type,
    size: row.size,
    isVideo: row.is_video === 1,
    fingerprintKind: (row.fingerprint_kind as StickerFingerprintKind | null) ?? null,
    fingerprint: row.fingerprint,
    verified: row.verified === 1,
  };
}

function hexHammingDistance64(hexA: string, hexB: string): number {
  if (hexA.length !== 16 || hexB.length !== 16) return 64;
  let xor = BigInt(`0x${hexA}`) ^ BigInt(`0x${hexB}`);
  let dist = 0;
  while (xor > 0n) {
    xor &= xor - 1n;
    dist += 1;
  }
  return dist;
}

export class SqliteStickerIndexStore implements StickerIndexStore {
  constructor(private readonly db: NekoDatabase) {}

  async getMetadata(key: string): Promise<string | null> {
    const row = await this.db.getFirst<{ value: string }>(
      'SELECT value FROM sticker_index_metadata WHERE key = ?',
      [key],
    );
    return row?.value ?? null;
  }

  async setMetadata(key: string, value: string): Promise<void> {
    await this.db.run(
      'INSERT OR REPLACE INTO sticker_index_metadata (key, value) VALUES (?, ?)',
      [key, value],
    );
  }

  async getKv<T = unknown>(key: string): Promise<T | null> {
    const row = await this.db.getFirst<{ value: string }>(
      'SELECT value FROM sticker_kv WHERE key = ?',
      [key],
    );
    if (!row) return null;
    try {
      return JSON.parse(row.value) as T;
    } catch {
      return null;
    }
  }

  async setKv(key: string, value: unknown): Promise<void> {
    await this.db.run(
      'INSERT OR REPLACE INTO sticker_kv (key, value) VALUES (?, ?)',
      [key, JSON.stringify(value)],
    );
  }

  async getPack(packId: string): Promise<StickerPackRecord | null> {
    const row = await this.db.getFirst<PackRow>(
      'SELECT * FROM sticker_packs WHERE pack_id = ?',
      [packId],
    );
    return row ? mapPack(row) : null;
  }

  async getPackByShortName(shortName: string): Promise<StickerPackRecord | null> {
    const row = await this.db.getFirst<PackRow>(
      'SELECT * FROM sticker_packs WHERE LOWER(short_name) = LOWER(?)',
      [shortName],
    );
    return row ? mapPack(row) : null;
  }

  async listPacks(): Promise<StickerPackRecord[]> {
    const rows = await this.db.getAll<PackRow>(
      'SELECT * FROM sticker_packs ORDER BY short_name ASC',
    );
    return rows.map(mapPack);
  }

  async upsertPack(pack: StickerPackRecord): Promise<void> {
    await this.db.run(
      `INSERT OR REPLACE INTO sticker_packs (pack_id, short_name, is_emoji, is_archived, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
      [
        pack.packId,
        pack.shortName,
        pack.isEmoji ? 1 : 0,
        pack.isArchived ? 1 : 0,
        pack.updatedAt,
      ],
    );
  }

  async deletePack(packId: string): Promise<void> {
    await this.db.run('DELETE FROM sticker_packs WHERE pack_id = ?', [packId]);
  }

  async getPackItems(packId: string): Promise<StickerItemRecord[]> {
    const rows = await this.db.getAll<ItemRow>(
      'SELECT * FROM sticker_items WHERE pack_id = ?',
      [packId],
    );
    return rows.map(mapItem);
  }

  async replacePackItems(packId: string, items: StickerItemRecord[]): Promise<void> {
    await this.db.transaction(async () => {
      await this.db.run('DELETE FROM sticker_items WHERE pack_id = ?', [packId]);
      for (const item of items) {
        await this.db.run(
          `INSERT OR REPLACE INTO sticker_items (
             pack_id, document_id, file_unique_id, mime_type, size,
             is_video, fingerprint_kind, fingerprint, verified
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            packId,
            item.documentId,
            item.fileUniqueId,
            item.mimeType,
            item.size,
            item.isVideo ? 1 : 0,
            item.fingerprintKind,
            item.fingerprint,
            item.verified ? 1 : 0,
          ],
        );
      }
    });
  }

  async upsertStickerItem(item: StickerItemRecord): Promise<void> {
    await this.db.run(
      `INSERT OR REPLACE INTO sticker_items (
         pack_id, document_id, file_unique_id, mime_type, size,
         is_video, fingerprint_kind, fingerprint, verified
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        item.packId,
        item.documentId,
        item.fileUniqueId,
        item.mimeType,
        item.size,
        item.isVideo ? 1 : 0,
        item.fingerprintKind,
        item.fingerprint,
        item.verified ? 1 : 0,
      ],
    );
  }

  async findDuplicateByUniqueId(
    packIds: string[],
    fileUniqueId: string,
  ): Promise<StickerDuplicateMatch | null> {
    if (packIds.length === 0 || !fileUniqueId) return null;
    const placeholders = packIds.map(() => '?').join(', ');
    const row = await this.db.getFirst<{
      pack_id: string;
      short_name: string;
      document_id: string;
    }>(
      `SELECT i.pack_id, p.short_name, i.document_id
       FROM sticker_items i
       JOIN sticker_packs p ON p.pack_id = i.pack_id
       WHERE i.pack_id IN (${placeholders}) AND i.file_unique_id = ?
       LIMIT 1`,
      [...packIds, fileUniqueId],
    );
    if (!row) return null;
    return {
      packId: row.pack_id,
      shortName: row.short_name,
      documentId: row.document_id,
      matchKind: 'unique_id',
    };
  }

  async findDuplicateBySha256(
    packIds: string[],
    sha256Hex: string,
  ): Promise<StickerDuplicateMatch | null> {
    if (packIds.length === 0 || !sha256Hex) return null;
    const placeholders = packIds.map(() => '?').join(', ');
    const row = await this.db.getFirst<{
      pack_id: string;
      short_name: string;
      document_id: string;
    }>(
      `SELECT i.pack_id, p.short_name, i.document_id
       FROM sticker_items i
       JOIN sticker_packs p ON p.pack_id = i.pack_id
       WHERE i.pack_id IN (${placeholders})
         AND i.fingerprint_kind = 'sha256'
         AND i.fingerprint = ?
       LIMIT 1`,
      [...packIds, sha256Hex.toLowerCase()],
    );
    if (!row) return null;
    return {
      packId: row.pack_id,
      shortName: row.short_name,
      documentId: row.document_id,
      matchKind: 'sha256',
      distance: 0,
    };
  }

  async findDuplicateByPhash64(
    packIds: string[],
    phashHex: string,
    maxHammingDistance = 4,
  ): Promise<StickerDuplicateMatch | null> {
    if (packIds.length === 0 || !phashHex) return null;
    const targetHex = phashHex.toLowerCase().padStart(16, '0');
    const placeholders = packIds.map(() => '?').join(', ');

    const rows = await this.db.getAll<DuplicateCandidateRow>(
      `SELECT i.pack_id, p.short_name, i.document_id, i.fingerprint
       FROM sticker_items i
       JOIN sticker_packs p ON p.pack_id = i.pack_id
       WHERE i.pack_id IN (${placeholders})
         AND i.fingerprint_kind = 'phash64'
         AND i.fingerprint IS NOT NULL`,
      packIds,
    );

    let best: StickerDuplicateMatch | null = null;
    for (const row of rows) {
      const dist = hexHammingDistance64(targetHex, row.fingerprint.toLowerCase());
      if (dist <= maxHammingDistance && (!best || dist < (best.distance ?? 64))) {
        best = {
          packId: row.pack_id,
          shortName: row.short_name,
          documentId: row.document_id,
          matchKind: 'phash64',
          distance: dist,
        };
        if (dist === 0) break;
      }
    }
    return best;
  }

  async clearAll(): Promise<void> {
    await this.db.transaction(async () => {
      await this.db.run('DELETE FROM sticker_items');
      await this.db.run('DELETE FROM sticker_packs');
      await this.db.run('DELETE FROM sticker_index_metadata');
      await this.db.run('DELETE FROM sticker_kv');
    });
  }
}
