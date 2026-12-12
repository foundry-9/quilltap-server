/**
 * Rewriting the stored-file references the main database holds, from retired
 * `files.id`s to document-store link ids (refactor 4.17 file identity spec
 * §5.2, §5.4).
 *
 * One function per holder in §5.2's main-database rows, each taking a raw
 * better-sqlite3 handle and a {@link ReferenceRetargeter} that says, for one
 * id, which link it should become (or that it stays as it is). Two callers:
 * the migration `retarget-file-references-to-links-v1` (step 2, every row the
 * alias map covers) and the boot step `settleLegacyFileReferences`
 * (`lib/startup/`), after it has filed the disk-keyed rows into a store.
 *
 * Rules every holder keeps:
 *
 * - **One table per transaction.** A holder reads its candidate rows, then
 *   writes the changed ones inside one transaction, calling the progress
 *   callback after each batch. A failure rolls that table back alone.
 * - **Leave what needs no change exactly as it is.** A value that is already
 *   a link id, or names nothing the retargeter knows (bytes that are gone, a
 *   deleted link, a stranger), is not touched, and a row with nothing to
 *   change is not written.
 * - **JSON is parsed and re-serialised in JS**, never rewritten by SQL string
 *   replacement. A value that does not parse, or is not the shape the column
 *   holds, is left alone and counted (`unparseable`).
 * - **Idempotent.** Running a holder again over its own output changes
 *   nothing: every value it wrote is a link id.
 *
 * Not touched here, by design: `files.linkedTo` (Step B), `characters.archiveFileId`
 * (an archive bundle, not a stored file), and ids in message prose or old
 * tool results (text; read through aliases instead). Chat message content is
 * a compressed column and is never read.
 *
 * Server-only (and the migration).
 *
 * @module files/retarget-references
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import { logger } from '@/lib/logger';
import { storedFileUrl } from '@/lib/files/stored-file-ref';
import { parseJsonOr } from '@/lib/utils/safe-json';

const LOG_CONTEXT = 'files.retarget-references';

/** How many rows a holder writes between progress reports. */
const BATCH_SIZE = 500;

/** Which link a stored reference should hold instead of the id it holds. */
export interface ReferenceRetargeter {
  /** The link `id` should become, or null to leave it exactly as it is. */
  retarget(id: string): string | null;
  /**
   * The same for a chat attachment, which may also hold a content id
   * (`doc_mount_files.id`, older chats): that becomes the content's oldest link.
   */
  retargetAttachment(id: string): string | null;
}

/** What the retargeter is built from. */
export interface ReferenceRetargeterInput {
  /** Is this id a link that exists now? A value that is one is left alone. */
  isLink: (id: string) => boolean;
  /** Retired `files.id` → the link it was re-addressed to (the alias table). */
  aliases: ReadonlyMap<string, string>;
  /** Content id → the oldest link holding it, for attachments only. */
  oldestLinkByContentId?: ReadonlyMap<string, string>;
}

/**
 * The retargeter both callers use: an id that is a link stays; a retired
 * `files.id` becomes its alias's link while that link exists; an attachment
 * holding a content id becomes the content's oldest link; anything else stays.
 */
export function buildReferenceRetargeter(input: ReferenceRetargeterInput): ReferenceRetargeter {
  const retarget = (id: string): string | null => {
    if (input.isLink(id)) return null;
    const target = input.aliases.get(id);
    return target && input.isLink(target) ? target : null;
  };
  return {
    retarget,
    retargetAttachment: (id) => {
      const aliased = retarget(id);
      if (aliased || input.isLink(id)) return aliased;
      return input.oldestLinkByContentId?.get(id) ?? null;
    },
  };
}

/** What one holder did. */
export interface HolderRewriteResult {
  /** `table.column` (with the JSON path for a JSON holder). */
  holder: string;
  /** Rows read as candidates. */
  scanned: number;
  /** Rows written. */
  rewritten: number;
  /** Values that did not parse, or were not the shape the column holds: left alone. */
  unparseable: number;
  /** Set when the table or column is not in this database: nothing was read. */
  absent?: true;
}

/** Called after each batch a holder writes (and once when it has nothing to write). */
export type HolderProgress = (done: number, total: number, holder: string) => void;

/** The outcome of transforming one stored value. */
type ValueOutcome = { kind: 'same' } | { kind: 'unparseable' } | { kind: 'changed'; value: string };

const SAME: ValueOutcome = { kind: 'same' };
const UNPARSEABLE: ValueOutcome = { kind: 'unparseable' };

/** One column of one table, and how a value in it is rewritten. */
interface ColumnHolder {
  holder: string;
  table: string;
  column: string;
  /** Extra SQL condition narrowing the candidates (beyond `column IS NOT NULL`). */
  where?: string;
  transform(value: string, retargeter: ReferenceRetargeter): ValueOutcome;
}

function columnExists(db: DatabaseType, table: string, column: string): boolean {
  const columns = db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>;
  return columns.some(c => c.name === column);
}

/** Read the candidates, then write what changed, in one transaction per table. */
function rewriteColumn(
  db: DatabaseType,
  spec: ColumnHolder,
  retargeter: ReferenceRetargeter,
  onProgress?: HolderProgress,
): HolderRewriteResult {
  const result: HolderRewriteResult = { holder: spec.holder, scanned: 0, rewritten: 0, unparseable: 0 };
  if (!columnExists(db, spec.table, spec.column)) {
    logger.debug('Reference holder not in this database; nothing to rewrite', { context: LOG_CONTEXT, holder: spec.holder });
    onProgress?.(0, 0, spec.holder);
    return { ...result, absent: true };
  }

  const rows = db
    .prepare(
      `SELECT "id" AS id, "${spec.column}" AS value FROM "${spec.table}"
        WHERE "${spec.column}" IS NOT NULL${spec.where ? ` AND ${spec.where}` : ''}`,
    )
    .all() as Array<{ id: string; value: unknown }>;
  result.scanned = rows.length;

  const changes: Array<{ id: string; value: string }> = [];
  for (const row of rows) {
    if (typeof row.value !== 'string') {
      result.unparseable++;
      continue;
    }
    const outcome = spec.transform(row.value, retargeter);
    if (outcome.kind === 'unparseable') result.unparseable++;
    else if (outcome.kind === 'changed') changes.push({ id: row.id, value: outcome.value });
  }

  const update = db.prepare(`UPDATE "${spec.table}" SET "${spec.column}" = ? WHERE "id" = ?`);
  db.transaction(() => {
    for (let start = 0; start < changes.length; start += BATCH_SIZE) {
      for (const change of changes.slice(start, start + BATCH_SIZE)) {
        result.rewritten += update.run(change.value, change.id).changes;
      }
      onProgress?.(Math.min(start + BATCH_SIZE, changes.length), changes.length, spec.holder);
    }
  })();
  if (changes.length === 0) onProgress?.(0, 0, spec.holder);

  logger.debug('Reference holder rewritten', { context: LOG_CONTEXT, ...result });
  if (result.unparseable > 0) {
    logger.warn('Reference holder had values that do not parse; they were left as they were', {
      context: LOG_CONTEXT,
      holder: spec.holder,
      unparseable: result.unparseable,
    });
  }
  return result;
}

/** What {@link parseJson} answers for a value that does not parse. */
const NOT_JSON: unique symbol = Symbol('not JSON');

/** Parse a JSON column value; {@link NOT_JSON} when it does not parse. A blank value is `null`. */
function parseJson(value: string): unknown {
  if (value.trim() === '') return null;
  return parseJsonOr<unknown>(value, NOT_JSON);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A plain id column: the value itself is the reference. */
function idColumn(table: string, column: string): ColumnHolder {
  return {
    holder: `${table}.${column}`,
    table,
    column,
    transform: (value, r) => {
      const next = r.retarget(value);
      return next ? { kind: 'changed', value: next } : SAME;
    },
  };
}

/**
 * A JSON column whose value is an array of objects, each holding a reference
 * under `key`. `rewriteEntry` may change more of the entry than the id.
 */
function jsonArrayOfObjects(
  table: string,
  column: string,
  key: string,
  retargetId: (r: ReferenceRetargeter, id: string) => string | null,
  rewriteEntry: (entry: Record<string, unknown>, next: string) => Record<string, unknown> = (entry, next) => ({ ...entry, [key]: next }),
): ColumnHolder {
  return {
    holder: `${table}.${column}[].${key}`,
    table,
    column,
    where: `"${column}" NOT IN ('', '[]', 'null')`,
    transform: (value, r) => {
      const parsed = parseJson(value);
      if (parsed === null) return SAME;
      if (!Array.isArray(parsed)) return UNPARSEABLE;
      let changed = false;
      const next = parsed.map(entry => {
        if (!isPlainObject(entry) || typeof entry[key] !== 'string') return entry;
        const target = retargetId(r, entry[key] as string);
        if (!target) return entry;
        changed = true;
        return rewriteEntry(entry, target);
      });
      return changed ? { kind: 'changed', value: JSON.stringify(next) } : SAME;
    },
  };
}

// ============================================================================
// The holders (spec §5.2, main database)
// ============================================================================

/** `characters.defaultImageId`: the portrait. */
export function rewriteCharacterDefaultImages(db: DatabaseType, r: ReferenceRetargeter, onProgress?: HolderProgress): HolderRewriteResult {
  return rewriteColumn(db, idColumn('characters', 'defaultImageId'), r, onProgress);
}

/** `characters.avatarOverrides[].imageId`: a character's avatar in one chat. */
export function rewriteCharacterAvatarOverrides(db: DatabaseType, r: ReferenceRetargeter, onProgress?: HolderProgress): HolderRewriteResult {
  return rewriteColumn(db, jsonArrayOfObjects('characters', 'avatarOverrides', 'imageId', (rt, id) => rt.retarget(id)), r, onProgress);
}

/** `chats.characterAvatars{}.imageId`: the avatar the avatar job bound per character. */
export function rewriteChatCharacterAvatars(db: DatabaseType, r: ReferenceRetargeter, onProgress?: HolderProgress): HolderRewriteResult {
  const spec: ColumnHolder = {
    holder: 'chats.characterAvatars{}.imageId',
    table: 'chats',
    column: 'characterAvatars',
    where: `"characterAvatars" NOT IN ('', '{}', 'null')`,
    transform: (value, rt) => {
      const parsed = parseJson(value);
      if (parsed === null) return SAME;
      if (!isPlainObject(parsed)) return UNPARSEABLE;
      let changed = false;
      const next: Record<string, unknown> = {};
      for (const [characterId, entry] of Object.entries(parsed)) {
        const target = isPlainObject(entry) && typeof entry.imageId === 'string' ? rt.retarget(entry.imageId) : null;
        if (target) changed = true;
        next[characterId] = target ? { ...(entry as Record<string, unknown>), imageId: target } : entry;
      }
      return changed ? { kind: 'changed', value: JSON.stringify(next) } : SAME;
    },
  };
  return rewriteColumn(db, spec, r, onProgress);
}

/** `chats.storyBackgroundImageId`: the chat's story background. */
export function rewriteChatStoryBackgrounds(db: DatabaseType, r: ReferenceRetargeter, onProgress?: HolderProgress): HolderRewriteResult {
  return rewriteColumn(db, idColumn('chats', 'storyBackgroundImageId'), r, onProgress);
}

/** `chat_avatar_timeline.imageId`: each avatar a chat bound, dated. */
export function rewriteAvatarTimelineImages(db: DatabaseType, r: ReferenceRetargeter, onProgress?: HolderProgress): HolderRewriteResult {
  return rewriteColumn(db, idColumn('chat_avatar_timeline', 'imageId'), r, onProgress);
}

/**
 * `chat_messages.attachments[]`: a message's attached files. A content id an
 * older chat holds becomes the content's oldest link.
 */
export function rewriteMessageAttachments(db: DatabaseType, r: ReferenceRetargeter, onProgress?: HolderProgress): HolderRewriteResult {
  const spec: ColumnHolder = {
    holder: 'chat_messages.attachments[]',
    table: 'chat_messages',
    column: 'attachments',
    where: `"attachments" NOT IN ('', '[]', 'null')`,
    transform: (value, rt) => {
      const parsed = parseJson(value);
      if (parsed === null) return SAME;
      if (!Array.isArray(parsed)) return UNPARSEABLE;
      let changed = false;
      const next = parsed.map(id => {
        if (typeof id !== 'string') return id;
        const target = rt.retargetAttachment(id);
        if (!target) return id;
        changed = true;
        return target;
      });
      return changed ? { kind: 'changed', value: JSON.stringify(next) } : SAME;
    },
  };
  return rewriteColumn(db, spec, r, onProgress);
}

/**
 * `chat_messages.pendingExternalAttachments[].fileId`: the Courier's attachment
 * descriptors. They mirror a message's attachments, so a content id is mapped
 * the same way; `downloadUrl` is rebuilt for the new id with `storedFileUrl`.
 */
export function rewritePendingExternalAttachments(db: DatabaseType, r: ReferenceRetargeter, onProgress?: HolderProgress): HolderRewriteResult {
  return rewriteColumn(
    db,
    jsonArrayOfObjects(
      'chat_messages',
      'pendingExternalAttachments',
      'fileId',
      (rt, id) => rt.retargetAttachment(id),
      (entry, next) => ({ ...entry, fileId: next, downloadUrl: storedFileUrl(next) }),
    ),
    r,
    onProgress,
  );
}

/** `chat_disguise_timeline.snapshot.portraitImageId`: a worn disguise's portrait, as snapshotted. */
export function rewriteDisguiseSnapshotPortraits(db: DatabaseType, r: ReferenceRetargeter, onProgress?: HolderProgress): HolderRewriteResult {
  const spec: ColumnHolder = {
    holder: 'chat_disguise_timeline.snapshot.portraitImageId',
    table: 'chat_disguise_timeline',
    column: 'snapshot',
    where: `"snapshot" NOT IN ('', 'null')`,
    transform: (value, rt) => {
      const parsed = parseJson(value);
      if (parsed === null) return SAME;
      if (!isPlainObject(parsed)) return UNPARSEABLE;
      if (typeof parsed.portraitImageId !== 'string') return SAME;
      const target = rt.retarget(parsed.portraitImageId);
      return target ? { kind: 'changed', value: JSON.stringify({ ...parsed, portraitImageId: target }) } : SAME;
    },
  };
  return rewriteColumn(db, spec, r, onProgress);
}

/** Every main-database holder in §5.2, in the order they are rewritten. */
export const MAIN_DB_REFERENCE_HOLDERS = [
  rewriteCharacterDefaultImages,
  rewriteCharacterAvatarOverrides,
  rewriteChatCharacterAvatars,
  rewriteChatStoryBackgrounds,
  rewriteAvatarTimelineImages,
  rewriteMessageAttachments,
  rewritePendingExternalAttachments,
  rewriteDisguiseSnapshotPortraits,
] as const;

/** Rewrite every main-database holder, one table per transaction, in order. */
export function rewriteMainDbReferences(
  db: DatabaseType,
  retargeter: ReferenceRetargeter,
  onProgress?: HolderProgress,
): HolderRewriteResult[] {
  const results = MAIN_DB_REFERENCE_HOLDERS.map(rewrite => rewrite(db, retargeter, onProgress));
  logger.debug('Main-database stored-file references rewritten', {
    context: LOG_CONTEXT,
    rewritten: results.reduce((sum, h) => sum + h.rewritten, 0),
    unparseable: results.reduce((sum, h) => sum + h.unparseable, 0),
  });
  return results;
}

/**
 * Which of `ids` some main-database holder (the ones above) still names. Runs
 * every holder with a retargeter that only records what it is shown, so it
 * reads exactly the values a rewrite would and writes nothing.
 */
export function collectReferencedIds(db: DatabaseType, ids: ReadonlySet<string>): Set<string> {
  const named = new Set<string>();
  if (ids.size === 0) return named;
  const record = (id: string): null => {
    if (ids.has(id)) named.add(id);
    return null;
  };
  rewriteMainDbReferences(db, { retarget: record, retargetAttachment: record });
  logger.debug('Collected which ids the reference holders still name', { context: LOG_CONTEXT, asked: ids.size, named: named.size });
  return named;
}

/** What {@link retireArchivedAvatarFiles} did. */
export interface ArchivedAvatarRetirement {
  /** Characters whose `archivedAvatarFileId` was nulled. */
  cleared: number;
  /** Thumbnail `files` rows deleted (no holder named them). */
  rowsDeleted: number;
  /** Thumbnail rows kept because a holder still names them. */
  rowsKept: number;
}

/**
 * Retire `characters.archivedAvatarFileId` (spec §8 item 9): nothing has
 * written it since the archive revision, and a rehydrate only cleared it.
 * Each id's `files` row (a thumbnail) is deleted, unless another holder still
 * names it, and every value is nulled, in one transaction. The thumbnail's
 * bytes on disk are left; they become a stray. Deleting the row is what keeps
 * the 4.17 boot step from filing old thumbnails into Quilltap Uploads.
 */
export function retireArchivedAvatarFiles(db: DatabaseType): ArchivedAvatarRetirement {
  const result: ArchivedAvatarRetirement = { cleared: 0, rowsDeleted: 0, rowsKept: 0 };
  if (!columnExists(db, 'characters', 'archivedAvatarFileId')) return result;
  const ids = new Set(
    (db.prepare('SELECT "archivedAvatarFileId" AS id FROM "characters" WHERE "archivedAvatarFileId" IS NOT NULL').all() as Array<{ id: string }>)
      .map(row => row.id),
  );
  if (ids.size === 0) return result;
  const named = collectReferencedIds(db, ids);
  const deleteRow = db.prepare('DELETE FROM "files" WHERE "id" = ?');
  db.transaction(() => {
    for (const id of ids) {
      if (named.has(id)) result.rowsKept++;
      else result.rowsDeleted += deleteRow.run(id).changes;
    }
    result.cleared = db
      .prepare('UPDATE "characters" SET "archivedAvatarFileId" = NULL WHERE "archivedAvatarFileId" IS NOT NULL')
      .run().changes;
  })();
  logger.debug('Retired archived-avatar file ids', { context: LOG_CONTEXT, ...result });
  return result;
}
