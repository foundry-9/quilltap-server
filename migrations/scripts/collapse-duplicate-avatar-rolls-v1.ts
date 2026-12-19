/**
 * Migration: Collapse Duplicate Avatar Rolls
 *
 * Brings existing avatars into the configuration cache
 * (`docs/developer/features/complete/avatar-configuration-cache.md`): one image per
 * character per configuration, instead of a fresh provider call — and a fresh
 * stored image — every time a character put the same coat back on.
 *
 * Pre-cache rows cannot reproduce the full-fidelity key: the LoRAs and stored
 * profile options in force at generation time are recorded nowhere. They get
 * the v0 key derived from `(generationModel, generationPrompt)` instead, which
 * is exactly what this migration groups on. The `v` discriminator in the key
 * format means a v0 key can never collide with a v1 one.
 *
 * Per group:
 *
 *   - survivor = newest `createdAt`; it receives the v0 `generationKey`;
 *   - every reference to a non-survivor is repointed to the survivor:
 *     `chats.characterAvatars`, `characters.avatarOverrides`, and
 *     `chat_messages.attachments`;
 *   - the Lantern announcement that attached a deleted roll quotes its uuid
 *     inline ("catalogued under uuid `…`"), so that uuid is substituted in
 *     `content` and `opaqueContent` too. A mechanical id swap, not a rewrite:
 *     without it the message names a file that no longer exists, to the reader
 *     and to any model that later reads the transcript;
 *   - non-survivors are then deleted — the `files` row, and in the mount-index
 *     DB the victim's **own** link and its chunks, plus (when that link was the
 *     last one for the file) the `doc_mount_files`, `doc_mount_blobs` and
 *     `doc_mount_documents` rows. Explicitly, not via `ON DELETE CASCADE`:
 *     tables generated from the Zod schema carry no foreign keys at all.
 *     Only the roll's own link is ours — a plate the operator copied into a
 *     character's album is two links over one set of bytes, and the album's
 *     copy is theirs to keep. See {@link dropVictimRollLink}.
 *
 * A group of one keeps its row and gains a key — including rows no chat
 * references any more. An orphaned roll is a perfectly good cache entry for its
 * configuration, and keeping it means the next chat to wear that outfit costs
 * nothing.
 *
 * **This is destructive and visible.** The duplicates are not redundant bytes;
 * they are different seeds of one prompt. Chats that displayed an older roll
 * now display the survivor, irreversibly. Measured on the instance this was
 * written against: 1786 avatar rows / 282 MB collapsing to 889 survivors,
 * freeing roughly 141 MB of `quilltap-mount-index.db`.
 *
 * Resumable rather than transactional: grouping reads every avatar row
 * regardless of whether it is already keyed, so a re-run after an interrupted
 * pass picks the same survivor and finishes the work that remains. A row the
 * runtime keyed since (any key but its own v0 one) is left exactly as it is.
 *
 * Migration ID: collapse-duplicate-avatar-rolls-v1
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import { reportProgress } from '../lib/progress';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  sqliteTableExists,
  sqliteColumnExists,
  openMountIndexDbIfPresent,
} from '../lib/database-utils';
import { deriveLegacyAvatarCacheKey } from '../../lib/image-gen/avatar-cache';
import { isPhotosRelativePath } from '../../lib/photos/photos-paths';
import { gcOrphanedFileRow } from '../../lib/mount-index/orphan-store-reaper';
import { textToBlob } from '../../lib/database/text-compression';

const MIGRATION_ID = 'collapse-duplicate-avatar-rolls-v1';

/** Matches what the avatar handler names its output: `avatar_<Name>_<ts>.webp`. */
const AVATAR_FILENAME_PREDICATE = `originalFilename LIKE 'avatar\\_%' ESCAPE '\\'`;

interface AvatarRow {
  id: string;
  generationPrompt: string | null;
  generationModel: string | null;
  generationKey: string | null;
  storageKey: string | null;
  createdAt: string;
  /** JSON arrays of ids; null where the column does not exist. */
  tags: string | null;
  linkedTo: string | null;
}

function hasColumn(db: DatabaseType, table: string, column: string): boolean {
  return (db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).some(
    (c) => c.name === column,
  );
}

function hasTable(db: DatabaseType, table: string): boolean {
  return db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(table) !== undefined;
}

function selectAvatarRows(db: DatabaseType): AvatarRow[] {
  const tags = hasColumn(db, 'files', 'tags') ? 'tags' : 'NULL';
  const linkedTo = hasColumn(db, 'files', 'linkedTo') ? 'linkedTo' : 'NULL';
  return db
    .prepare(
      `SELECT id, generationPrompt, generationModel, generationKey, storageKey, createdAt,
              ${tags} AS tags, ${linkedTo} AS linkedTo
         FROM files
        WHERE ${AVATAR_FILENAME_PREDICATE}
          AND category = 'IMAGE'
          AND generationPrompt IS NOT NULL
          AND generationPrompt != ''`
    )
    .all() as AvatarRow[];
}

function parseIdList(json: string | null): string[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json) as unknown;
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * The character a roll was painted for: the character ids among its `tags`
 * (the avatar job writes `tags: [characterId]`), else among its `linkedTo`
 * (`[chatId, characterId]`). Empty when the row names none.
 *
 * The cache key is the prompt and the model, and two characters can share
 * both (a duplicated or cloned character has the same description and
 * outfit). Grouping by the key alone made every roll of one character a
 * victim of the other's (#732); the runtime lookup refuses to cross
 * characters (`lookupCachedAvatar`), and so must the collapse.
 */
export function avatarRollOwner(
  row: { tags: string | null; linkedTo: string | null },
  characterIds: ReadonlySet<string>,
): string {
  const fromTags = parseIdList(row.tags).filter((id) => characterIds.has(id));
  const owners = fromTags.length > 0 ? fromTags : parseIdList(row.linkedTo).filter((id) => characterIds.has(id));
  return [...new Set(owners)].sort().join(',');
}

/** `mount-blob:<mountPointId>:<blobId>` → its two halves, or null for any other shape. */
function parseMountBlobKey(
  storageKey: string | null
): { mountPointId: string; blobId: string } | null {
  if (!storageKey || !storageKey.startsWith('mount-blob:')) return null;
  const rest = storageKey.slice('mount-blob:'.length);
  const sep = rest.indexOf(':');
  if (sep < 1 || sep === rest.length - 1) return null;
  return { mountPointId: rest.slice(0, sep), blobId: rest.slice(sep + 1) };
}

/** `mount-blob:<mountPointId>:<blobId>` → blobId, or null for any other shape. */
function blobIdFromStorageKey(storageKey: string | null): string | null {
  return parseMountBlobKey(storageKey)?.blobId ?? null;
}

/**
 * Blob ids that a character still names as its portrait (`defaultImageId` is a
 * vault *link* id, so this resolves link → file → blob).
 *
 * The canonical `images/avatar.webp` portrait is a different path from the
 * history rolls collapsed here and is never ours to delete. A row backed by one
 * of these blobs is therefore excluded from the victim list outright rather
 * than skipped at deletion time — skipping late would either strand a `files`
 * row whose bytes survived, or leave it unkeyed and re-trigger this migration
 * on every startup.
 */
function protectedBlobIds(db: DatabaseType, mountDb: DatabaseType | null): Set<string> {
  if (!mountDb) return new Set();

  const linkIds = (
    db
      .prepare(
        "SELECT defaultImageId AS linkId FROM characters WHERE defaultImageId IS NOT NULL AND defaultImageId != ''"
      )
      .all() as Array<{ linkId: string }>
  ).map((r) => r.linkId);

  const protectedIds = new Set<string>();
  // The mount index's tables are created on first access, after the
  // migrations: with no links or blobs table no portrait has bytes here.
  const hasTables = ['doc_mount_file_links', 'doc_mount_blobs'].every(
    (name) => mountDb.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name) !== undefined,
  );
  if (linkIds.length === 0 || !hasTables) return protectedIds;
  const blobsForLink = mountDb.prepare(
    `SELECT b.id AS blobId
       FROM doc_mount_file_links l
       JOIN doc_mount_blobs b ON b.fileId = l.fileId
      WHERE l.id = ?`
  );
  for (const linkId of linkIds) {
    for (const row of blobsForLink.all(linkId) as Array<{ blobId: string }>) {
      protectedIds.add(row.blobId);
    }
  }
  return protectedIds;
}

/**
 * Drop a victim roll's **own link**, and its bytes only when that link was the
 * last consumer of them.
 *
 * Deliberately *not* `deleteMountBlob`'s verb. A roll the operator has already
 * copied into a character's album is two links over one set of bytes — the
 * roll's own `character-avatars/…` (or `images/history/…`) link, and the
 * album's `photos/…` link — and only the first is ours to take. Deleting by
 * `fileId`, as this once did, took the album photo with the duplicate: the
 * operator kept a plate they liked, and collapsing an unrelated *roll* of the
 * same configuration silently removed the copy they kept. Nothing in the main
 * DB records an album link, so the loss left no trace to notice or undo.
 *
 * This is the rule `deleteAvatarRoll` (`lib/photos/avatar-rolls-service.ts`)
 * follows at runtime — "only the roll's own link is ours" — reached here
 * through the same GC chokepoint (`gcOrphanedFileRow`) the link repository's
 * `deleteWithGC` uses, so all three collect content the same way.
 *
 * A victim whose only surviving link is the album copy drops no link at all
 * and keeps its bytes; its `files` row still goes, exactly as
 * `deleteAvatarRoll` does with a null `rollLink`.
 */
function dropVictimRollLink(
  mountDb: DatabaseType,
  blobId: string,
  rollMountPointId: string | null
): { linkDropped: boolean; bytesFreed: boolean } {
  // The mount index's tables are created on first access, after the
  // migrations (#713): with no blobs or links table this roll has nothing here.
  if (!hasTable(mountDb, 'doc_mount_blobs') || !hasTable(mountDb, 'doc_mount_file_links')) {
    return { linkDropped: false, bytesFreed: false };
  }
  const blob = mountDb
    .prepare('SELECT fileId FROM doc_mount_blobs WHERE id = ?')
    .get(blobId) as { fileId: string } | undefined;
  if (!blob) return { linkDropped: false, bytesFreed: false };

  const links = mountDb
    .prepare('SELECT id, mountPointId, relativePath FROM doc_mount_file_links WHERE fileId = ?')
    .all(blob.fileId) as Array<{ id: string; mountPointId: string; relativePath: string }>;

  // The roll's own link: never one in a `photos/` folder, and — when the
  // storage key names a mount — the one living in that mount.
  const rollLink =
    links.find(
      (l) =>
        !isPhotosRelativePath(l.relativePath) &&
        (!rollMountPointId || l.mountPointId === rollMountPointId)
    ) ?? null;

  if (rollLink) {
    if (hasTable(mountDb, 'doc_mount_chunks')) {
      mountDb.prepare('DELETE FROM doc_mount_chunks WHERE linkId = ?').run(rollLink.id);
    }
    mountDb.prepare('DELETE FROM doc_mount_file_links WHERE id = ?').run(rollLink.id);
  }

  // Bytes go only once nothing links to them any more — a no-op while the
  // album still holds a copy.
  const collected = gcOrphanedFileRow(mountDb, blob.fileId);
  return { linkDropped: rollLink !== null, bytesFreed: (collected?.blobs ?? 0) > 0 };
}

/**
 * Rewrite every `victim → survivor` occurrence in a JSON column.
 *
 * Reports progress per row rather than per *changed* row: this walks every
 * chat and every character whatever the remap contains, and on a large
 * instance that is a second the loading screen would otherwise spend saying
 * nothing.
 */
function repointJsonColumn(
  db: DatabaseType,
  table: string,
  column: string,
  unit: string,
  remap: Map<string, string>,
  rewrite: (parsed: unknown, remap: Map<string, string>) => { value: unknown; changed: boolean }
): number {
  const rows = db
    .prepare(`SELECT id, ${column} AS payload FROM ${table} WHERE ${column} IS NOT NULL`)
    .all() as Array<{ id: string; payload: string }>;

  const update = db.prepare(`UPDATE ${table} SET ${column} = ? WHERE id = ?`);
  let changedCount = 0;

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    reportProgress(i + 1, rows.length, unit);
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.payload);
    } catch {
      continue; // Malformed payloads are left exactly as they are.
    }
    const { value, changed } = rewrite(parsed, remap);
    if (changed) {
      update.run(JSON.stringify(value), row.id);
      changedCount += 1;
    }
  }

  return changedCount;
}

/**
 * Every `generationKey` this pass leaves on more than one row must be one it
 * doubled up on purpose.
 *
 * Run **in-pass**, with the run's own set of deliberate keeps, and not as an
 * after-the-fact census: the protection is `characters.defaultImageId`, which
 * the operator can repoint at any time, so reconstructing "was this keep
 * legitimate?" from a later snapshot answers a different question and reports
 * false positives for every portrait that has since moved or whose character
 * has gone. The only moment the invariant is checkable is the one in which the
 * decisions were made.
 *
 * Reports rather than throws. A surprise here means the *next* pass has
 * something to look at, not that the collapse just done should be abandoned.
 */
function unexplainedDuplicateKeys(db: DatabaseType, keptDeliberately: Set<string>): string[] {
  const rows = db
    .prepare(
      `SELECT id, generationKey AS key, createdAt FROM files
        WHERE generationKey IS NOT NULL AND generationKey != ''
          AND generationKey IN (
                SELECT generationKey FROM files
                 WHERE generationKey IS NOT NULL AND generationKey != ''
                 GROUP BY generationKey HAVING COUNT(*) > 1)`
    )
    .all() as Array<{ id: string; key: string; createdAt: string }>;

  const byKey = new Map<string, Array<{ id: string; createdAt: string }>>();
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    reportProgress(i + 1, rows.length, 'portraits checked');
    const bucket = byKey.get(row.key);
    if (bucket) bucket.push(row);
    else byKey.set(row.key, [row]);
  }

  const unexplained: string[] = [];
  let examined = 0;
  for (const bucket of byKey.values()) {
    examined += 1;
    reportProgress(examined, byKey.size, 'configurations checked');
    // The newest holder is the survivor and needs no excuse; every other row
    // sharing its key must be one this pass chose to keep.
    const [, ...rest] = [...bucket].sort((a, b) =>
      String(b.createdAt).localeCompare(String(a.createdAt))
    );
    for (const row of rest) {
      if (!keptDeliberately.has(row.id)) unexplained.push(row.id);
    }
  }
  return unexplained;
}

/**
 * What the pass *kept*, said out loud. The summary used to count only what it
 * collapsed, so every deliberate keep was invisible in the one record that
 * outlives the logs — leaving a later reader to rediscover the protected
 * branch from the residue and mistake it for damage.
 */
function keptClause(protectedKeptCount: number): string {
  if (protectedKeptCount === 0) return '';
  return protectedKeptCount === 1
    ? '; kept 1 roll still serving as a character portrait'
    : `; kept ${protectedKeptCount} rolls still serving as character portraits`;
}

function reportCensus(db: DatabaseType, protectedKept: string[]): void {
  const unexplained = unexplainedDuplicateKeys(db, new Set(protectedKept));
  if (unexplained.length === 0) return;
  logger.warn('Avatar rolls share a generation key this pass did not choose to double up', {
    context: 'migration.collapse-duplicate-avatar-rolls',
    unexplainedCount: unexplained.length,
    fileIds: unexplained.slice(0, 20),
  });
}

export const collapseDuplicateAvatarRollsMigration: Migration = {
  id: MIGRATION_ID,
  description: 'Collapse duplicate avatar rolls to one image per configuration',
  introducedInVersion: '4.10.0',
  dependsOn: ['add-file-generation-key-column-v1'],
  // A failed pass leaves every undeleted victim unkeyed and writes no ledger
  // row, so the next boot's shouldRun finds the work and finishes it. Not
  // worth keeping the server down for (bug 175).
  resumable: true,

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;
    if (!sqliteTableExists('files')) return false;
    if (!sqliteColumnExists('files', 'generationKey')) return false;

    const db = getSQLiteDatabase();
    const pending = db
      .prepare(
        `SELECT 1 FROM files
          WHERE ${AVATAR_FILENAME_PREDICATE}
            AND category = 'IMAGE'
            AND generationPrompt IS NOT NULL
            AND generationPrompt != ''
            AND generationKey IS NULL
          LIMIT 1`
      )
      .get();

    return pending !== undefined;
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    const db = getSQLiteDatabase();
    let mountDb: DatabaseType | null = null;

    try {
      // Opened before grouping: which rolls are off-limits decides who can be a
      // victim, not merely what gets deleted.
      mountDb = openMountIndexDbIfPresent();
      const protectedIds = protectedBlobIds(db, mountDb);

      const rows = selectAvatarRows(db);

      const characterIds = new Set(
        hasTable(db, 'characters')
          ? (db.prepare('SELECT id FROM characters').all() as Array<{ id: string }>).map((r) => r.id)
          : [],
      );

      // Whether a roll's bytes can still be read. Only a `mount-blob:` key can
      // be checked here; anything else is taken to have them.
      const blobExists =
        mountDb && hasTable(mountDb, 'doc_mount_blobs')
          ? mountDb.prepare('SELECT 1 FROM doc_mount_blobs WHERE id = ?')
          : null;
      const hasBytes = (row: AvatarRow): boolean => {
        const blobId = blobIdFromStorageKey(row.storageKey);
        if (!blobId || !blobExists) return true;
        return blobExists.get(blobId) !== undefined;
      };

      // Group by the v0 key: the most faithful reconstruction available for a
      // row generated before the cache existed. A group is one character's
      // rolls of one configuration; the key stored on the rows stays the
      // configuration's alone.
      const groups = new Map<string, AvatarRow[]>();
      const keyOfGroup = new Map<string, string>();
      // Rows that already carry a key other than their v0 one. The runtime
      // wrote it (a pass that failed leaves the server running, and the next
      // start runs this again), and it names a configuration the v0 key
      // cannot see — LoRAs, profile options. Such a row is its own group and
      // keeps its key: grouping it on v0 merged differently configured rolls,
      // deleted the older and overwrote the survivor's key.
      const alreadyKeyed: string[] = [];
      for (let i = 0; i < rows.length; i += 1) {
        const row = rows[i];
        reportProgress(i + 1, rows.length, 'portraits examined');
        const key = deriveLegacyAvatarCacheKey({
          modelName: row.generationModel,
          prompt: row.generationPrompt ?? '',
        });
        if (row.generationKey && row.generationKey !== key) {
          alreadyKeyed.push(row.id);
          continue;
        }
        const groupId = `${key}\u0000${avatarRollOwner(row, characterIds)}`;
        keyOfGroup.set(groupId, key);
        const bucket = groups.get(groupId);
        if (bucket) bucket.push(row);
        else groups.set(groupId, [row]);
      }
      if (alreadyKeyed.length > 0) {
        logger.debug('Leaving avatar rolls that already carry a newer key alone', {
          context: 'migration.collapse-duplicate-avatar-rolls',
          count: alreadyKeyed.length,
          fileIds: alreadyKeyed.slice(0, 20),
        });
      }

      // Survivor per group, and the victim → survivor remap driving every
      // repoint below.
      const remap = new Map<string, string>();
      const survivors: Array<{ id: string; key: string }> = [];
      const victims: AvatarRow[] = [];
      // Rows deliberately keyed alongside their survivor because they were
      // still a character's portrait when this pass ran. Recorded here, at the
      // moment of the decision, because it cannot be reconstructed later:
      // `characters.defaultImageId` is mutable, so a portrait moved after the
      // fact makes a perfectly correct keep look like an unexplained duplicate.
      const protectedKept: string[] = [];

      for (const [groupId, bucket] of groups) {
        const key = keyOfGroup.get(groupId) as string;
        const ordered = [...bucket].sort((a, b) =>
          String(b.createdAt).localeCompare(String(a.createdAt))
        );
        // The newest roll whose bytes are still there. Every reference is
        // about to be repointed at the survivor, and the others' bytes freed:
        // a survivor with no bytes would leave the whole group showing nothing.
        const survivor = ordered.find(hasBytes) ?? ordered[0];
        if (survivor !== ordered[0]) {
          logger.info('Newest avatar roll has no bytes; keeping the newest one that has', {
            context: 'migration.collapse-duplicate-avatar-rolls',
            newestFileId: ordered[0].id,
            survivorFileId: survivor.id,
          });
        }
        const rest = ordered.filter((row) => row !== survivor);
        survivors.push({ id: survivor.id, key });
        for (const victim of rest) {
          const blobId = blobIdFromStorageKey(victim.storageKey);
          if (blobId && protectedIds.has(blobId)) {
            // Still serving as a character's portrait. It keeps its row and its
            // bytes, and is keyed alongside the survivor — it is a perfectly
            // truthful image of this configuration, and the lookup prefers the
            // newest holder of a key anyway.
            survivors.push({ id: victim.id, key });
            protectedKept.push(victim.id);
            logger.info('Keeping avatar roll still serving as a character portrait', {
              context: 'migration.collapse-duplicate-avatar-rolls',
              fileId: victim.id,
            });
            continue;
          }
          remap.set(victim.id, survivor.id);
          victims.push(victim);
        }
      }

      logger.info('Collapsing avatar rolls', {
        context: 'migration.collapse-duplicate-avatar-rolls',
        avatarRows: rows.length,
        configurations: groups.size,
        victims: victims.length,
      });

      // ---- 1. Key the survivors -------------------------------------------
      const setKey = db.prepare('UPDATE files SET generationKey = ? WHERE id = ?');
      for (let i = 0; i < survivors.length; i += 1) {
        setKey.run(survivors[i].key, survivors[i].id);
        reportProgress(i + 1, survivors.length, 'portraits');
      }

      if (victims.length === 0) {
        const durationMs = Date.now() - startTime;
        reportCensus(db, protectedKept);
        return {
          id: MIGRATION_ID,
          success: true,
          itemsAffected: rows.length,
          message:
            `Keyed ${survivors.length} avatar configurations; nothing to collapse` +
            keptClause(protectedKept.length),
          durationMs,
          timestamp: new Date().toISOString(),
        };
      }

      // ---- 2. Repoint every reference to a victim --------------------------
      // chats.characterAvatars: { [characterId]: { imageId, ... } }
      const chatsChanged = repointJsonColumn(db, 'chats', 'characterAvatars', 'chats', remap, (parsed, map) => {
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return { value: parsed, changed: false };
        }
        let changed = false;
        const next: Record<string, unknown> = {};
        for (const [characterId, entry] of Object.entries(parsed as Record<string, unknown>)) {
          if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
            const record = entry as Record<string, unknown>;
            const imageId = typeof record.imageId === 'string' ? record.imageId : null;
            const survivor = imageId ? map.get(imageId) : undefined;
            if (survivor) {
              next[characterId] = { ...record, imageId: survivor };
              changed = true;
              continue;
            }
          }
          next[characterId] = entry;
        }
        return { value: next, changed };
      });

      // characters.avatarOverrides: [{ chatId, imageId }]
      const charactersChanged = repointJsonColumn(
        db,
        'characters',
        'avatarOverrides',
        'characters',
        remap,
        (parsed, map) => {
          if (!Array.isArray(parsed)) return { value: parsed, changed: false };
          let changed = false;
          const next = parsed.map((entry) => {
            if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
              const record = entry as Record<string, unknown>;
              const imageId = typeof record.imageId === 'string' ? record.imageId : null;
              const survivor = imageId ? map.get(imageId) : undefined;
              if (survivor) {
                changed = true;
                return { ...record, imageId: survivor };
              }
            }
            return entry;
          });
          return { value: next, changed };
        }
      );

      // chat_messages.attachments: [fileId, ...] — plus the uuid the Lantern
      // quoted inline, which must name the file actually attached.
      const messageRows = db
        .prepare(
          // content / opaqueContent are compressed-text columns: read through
          // qt_text() and write back through textToBlob(). This migration is
          // ordered BEFORE compress-chat-message-text-v1, so on any real
          // instance it has already run against plaintext — the codec here is
          // what makes it safe to replay on a database that has since been
          // compressed. See lib/database/text-compression.ts.
          `SELECT id, attachments, qt_text(content) AS content, qt_text(opaqueContent) AS opaqueContent
             FROM chat_messages
            WHERE attachments IS NOT NULL AND attachments != '[]'`
        )
        .all() as Array<{
          id: string;
          attachments: string;
          content: string | null;
          opaqueContent: string | null;
        }>;

      const updateMessage = db.prepare(
        'UPDATE chat_messages SET attachments = ?, content = ?, opaqueContent = ? WHERE id = ?'
      );
      let messagesChanged = 0;

      for (let i = 0; i < messageRows.length; i += 1) {
        const row = messageRows[i];
        let attachments: unknown;
        try {
          attachments = JSON.parse(row.attachments);
        } catch {
          continue;
        }
        if (!Array.isArray(attachments)) continue;

        const swapped: string[] = [];
        // Only the ids this message actually carried — substituting the whole
        // remap into every message would scan the full victim list per row.
        const swappedHere: Array<[string, string]> = [];
        for (const entry of attachments) {
          const survivor = typeof entry === 'string' ? remap.get(entry) : undefined;
          if (survivor) {
            swapped.push(survivor);
            swappedHere.push([entry as string, survivor]);
          } else {
            swapped.push(entry as string);
          }
        }

        if (swappedHere.length > 0) {
          let content = row.content;
          let opaqueContent = row.opaqueContent;
          for (const [victimId, survivorId] of swappedHere) {
            if (content?.includes(victimId)) {
              content = content.split(victimId).join(survivorId);
            }
            if (opaqueContent?.includes(victimId)) {
              opaqueContent = opaqueContent.split(victimId).join(survivorId);
            }
          }
          updateMessage.run(
            JSON.stringify(swapped),
            content === null ? null : textToBlob(content),
            opaqueContent === null ? null : textToBlob(opaqueContent),
            row.id,
          );
          messagesChanged += 1;
        }

        reportProgress(i + 1, messageRows.length, 'messages');
      }

      // ---- 3. Delete the victims -------------------------------------------
      const deleteFileRow = db.prepare('DELETE FROM files WHERE id = ?');
      let blobsDeleted = 0;

      let albumCopiesKept = 0;
      let victimsLeft = 0;

      for (let i = 0; i < victims.length; i += 1) {
        const victim = victims[i];
        const parsed = parseMountBlobKey(victim.storageKey);
        const blobId = parsed?.blobId ?? null;

        if (mountDb && parsed) {
          try {
            const { linkDropped, bytesFreed } = dropVictimRollLink(
              mountDb,
              parsed.blobId,
              parsed.mountPointId
            );
            if (bytesFreed) {
              blobsDeleted += 1;
            } else if (linkDropped) {
              // The bytes stayed because the operator had kept this plate in a
              // character's album. That copy is theirs, not the cache's.
              albumCopiesKept += 1;
            }
          } catch (error) {
            // A blob that refuses to go is not a reason to abandon the pass.
            // The files row stays too, unkeyed, and the pass reports failure
            // below so that the next boot runs again and retries the pair.
            victimsLeft += 1;
            logger.warn('Failed to delete avatar blob, leaving its file row in place', {
              context: 'migration.collapse-duplicate-avatar-rolls',
              fileId: victim.id,
              blobId,
              error: error instanceof Error ? error.message : String(error),
            });
            reportProgress(i + 1, victims.length, 'duplicate portraits');
            continue;
          }
        }

        deleteFileRow.run(victim.id);
        reportProgress(i + 1, victims.length, 'duplicate portraits');
      }

      const durationMs = Date.now() - startTime;

      logger.info('Collapsed duplicate avatar rolls', {
        context: 'migration.collapse-duplicate-avatar-rolls',
        configurations: groups.size,
        rowsKeyed: survivors.length,
        victimsDeleted: victims.length,
        protectedKept: protectedKept.length,
        albumCopiesKept,
        blobsDeleted,
        chatsChanged,
        charactersChanged,
        messagesChanged,
        durationMs,
      });

      reportCensus(db, protectedKept);

      if (victimsLeft > 0) {
        // No ledger row: this migration is resumable, the victims left behind
        // are still unkeyed, so the next boot's shouldRun finds them (#732).
        return {
          id: MIGRATION_ID,
          success: false,
          itemsAffected: rows.length - victimsLeft,
          message: `Collapsed avatar rolls, but ${victimsLeft} duplicate(s) could not be removed; the next start retries`,
          error: `${victimsLeft} duplicate avatar roll(s) could not be removed`,
          durationMs,
          timestamp: new Date().toISOString(),
        };
      }

      return {
        id: MIGRATION_ID,
        success: true,
        // Every avatar row this pass touched: keyed, deleted, or both.
        itemsAffected: rows.length,
        message:
          `Collapsed ${rows.length} avatar rolls to ${groups.size} configurations ` +
          `(${blobsDeleted} images freed; repointed ${chatsChanged} chats, ` +
          `${charactersChanged} characters, ${messagesChanged} messages)` +
          keptClause(protectedKept.length),
        durationMs,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const durationMs = Date.now() - startTime;
      const errorMessage = error instanceof Error ? error.message : String(error);

      logger.error('Failed to collapse duplicate avatar rolls', {
        context: 'migration.collapse-duplicate-avatar-rolls',
        error: errorMessage,
      });

      return {
        id: MIGRATION_ID,
        success: false,
        itemsAffected: 0,
        message: 'Failed to collapse duplicate avatar rolls',
        error: errorMessage,
        durationMs,
        timestamp: new Date().toISOString(),
      };
    } finally {
      mountDb?.close();
    }
  },
};
