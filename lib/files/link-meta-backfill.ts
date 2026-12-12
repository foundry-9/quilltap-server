/**
 * Link meta and subjects for existing `files` rows, planned over raw database
 * handles (refactor 4.17 file identity spec §5.5, Phase 7).
 *
 * From Phase 7 every writer records a picture's meta beside its link as it
 * writes it. The rows written before that get theirs from here, by one rule
 * two callers share:
 *
 * - the migration `copy-file-metadata-beside-links-v1`, over every row;
 * - restore's file fold (`foldLegacyFileRows`,
 *   `lib/backup/restore/legacy-migrations.ts`), over the rows of a backup
 *   made before 4.18, which carries no meta of its own.
 *
 * The rule, per row:
 *
 * - its link is its recorded `mountLinkId` while that link exists, else the
 *   link its alias names (`doc_mount_link_aliases`) while that link exists;
 *   the restore's fold passes the link it found. A row with neither gets
 *   nothing (`noLink`);
 * - `ARCHIVE` and `BACKUP` rows get nothing (`skippedCategory`): a character's
 *   archive bundle and a backup archive are never a file in a store;
 * - the meta is the row's category, source, dimensions, generation record,
 *   cache key, moderation and tags (the fields `linkMetaFromFileRow` maps for
 *   a writer), with the row's own timestamps; its `linkedTo` ids become the
 *   link's subjects.
 *
 * When several rows name one link (rows that share a link through their
 * aliases, or a recorded link and an alias), a recorded row is planned first,
 * then the rest oldest first, and the writes are `INSERT OR IGNORE`: the
 * first row's meta stands, and the link's subjects are every row's `linkedTo`
 * together. A link that already has meta (written by a bridge since Phase 7,
 * or carried by the backup) keeps it. So a second run changes nothing.
 *
 * Values that do not fit the meta schema are dropped one at a time rather
 * than failing the row: a tag or subject that is not an id is left out and
 * counted; a row whose meta still does not parse is counted as `malformed`.
 *
 * @module files/link-meta-backfill
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import { logger } from '@/lib/logger';
import { sqlInList } from '@/lib/database/backends/sqlite/in-list';
import {
  DOC_MOUNT_LINK_META_INSERT_OR_IGNORE_SQL,
  DOC_MOUNT_LINK_SUBJECT_INSERT_SQL,
  ensureDocMountLinkMetaTables,
  linkMetaRowParams,
} from '@/lib/database/backends/sqlite/doc-mount-link-meta-ddl';
import {
  DocMountLinkMetaSchema,
  DocMountLinkSubjectSchema,
  isLinkMetaCategory,
  type DocMountLinkMeta,
  type DocMountLinkSubject,
} from '@/lib/schemas/mount-index.types';
import { UUIDSchema } from '@/lib/schemas/common.types';
import { parseJsonOr } from '@/lib/utils/safe-json';

const LOG_CONTEXT = 'files.link-meta-backfill';

/** A `files` row as the backfill reads it. */
export interface FileRowForLinkMeta {
  id: string;
  category: string;
  source: string;
  width: number | null;
  height: number | null;
  generationPrompt: string | null;
  generationModel: string | null;
  generationRevisedPrompt: string | null;
  generationKey: string | null;
  generationModeration: string | null;
  tags: string[];
  linkedTo: string[];
  mountLinkId: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Where a row's meta goes: its link, and whether the row recorded that link itself. */
export interface RowLinkTarget {
  linkId: string;
  recorded: boolean;
}

/** What a plan found. */
export interface LinkMetaPlanResult {
  rowsConsidered: number;
  /** Rows whose meta was planned. */
  planned: number;
  /** Of those, rows that recorded their link (`mountLinkId`). */
  viaRecorded: number;
  /** Of those, rows whose link came from an alias (or the restore's map). */
  viaAlias: number;
  /** `ARCHIVE` and `BACKUP` rows: never a file in a store. */
  skippedCategory: number;
  /** Rows no live link holds. */
  noLink: number;
  /** Rows whose meta does not fit the schema even without its odd values. */
  malformed: number;
  /** Tags and `linkedTo` entries left out because they are not ids. */
  valuesDropped: number;
}

export interface LinkMetaPlan {
  meta: DocMountLinkMeta[];
  subjects: DocMountLinkSubject[];
  result: LinkMetaPlanResult;
}

/** Progress callback: rows examined (or written) so far, of how many. */
export type LinkMetaProgress = (done: number, total: number) => void;

const OPTIONAL_COLUMNS = [
  'category',
  'source',
  'createdAt',
  'updatedAt',
  'width',
  'height',
  'generationPrompt',
  'generationModel',
  'generationRevisedPrompt',
  'generationKey',
  'generationModeration',
  'tags',
  'linkedTo',
  'mountLinkId',
] as const;

function tableExists(db: DatabaseType, table: string): boolean {
  return !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(table);
}

function parseIdArray(value: unknown): string[] {
  const list: unknown[] = Array.isArray(value)
    ? value
    : parseJsonOr<unknown[]>(typeof value === 'string' ? value : null, [], Array.isArray);
  return list.filter((v): v is string => typeof v === 'string');
}

/**
 * Read `files` rows for the backfill, oldest first: every row, or only the
 * rows whose ids are in `ids`. A column an older database lacks reads as
 * null (or empty; a row with no category is skipped by the plan). No
 * `files` table: none.
 */
export function readFileRowsForLinkMeta(db: DatabaseType, ids?: ReadonlySet<string>): FileRowForLinkMeta[] {
  if (!tableExists(db, 'files')) return [];
  if (ids && ids.size === 0) return [];
  const present = new Set((db.prepare('PRAGMA table_info("files")').all() as Array<{ name: string }>).map(c => c.name));
  const columns = ['id', ...OPTIONAL_COLUMNS.filter(c => present.has(c))];
  const select = `SELECT ${columns.map(c => `"${c}"`).join(', ')} FROM "files"`;
  const order = present.has('createdAt') ? 'ORDER BY "createdAt", "id"' : 'ORDER BY "id"';
  let raw: Array<Record<string, unknown>>;
  if (ids) {
    const list = sqlInList(Array.from(ids));
    raw = db.prepare(`${select} WHERE "id" IN ${list.sql} ${order}`).all(...list.params) as Array<Record<string, unknown>>;
  } else {
    raw = db.prepare(`${select} ${order}`).all() as Array<Record<string, unknown>>;
  }
  const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return raw.map(row => ({
    id: String(row.id),
    category: String(row.category ?? ''),
    source: String(row.source ?? ''),
    width: num(row.width),
    height: num(row.height),
    generationPrompt: str(row.generationPrompt),
    generationModel: str(row.generationModel),
    generationRevisedPrompt: str(row.generationRevisedPrompt),
    generationKey: str(row.generationKey),
    generationModeration: str(row.generationModeration),
    tags: parseIdArray(row.tags),
    linkedTo: parseIdArray(row.linkedTo),
    mountLinkId: str(row.mountLinkId),
    createdAt: String(row.createdAt ?? ''),
    updatedAt: String(row.updatedAt ?? row.createdAt ?? ''),
  }));
}

/**
 * Plan the meta and subject rows for `rows`, each on the link `linkOf`
 * answers (see the module note for the rule and the order).
 */
export function planLinkMetaForFileRows(
  rows: readonly FileRowForLinkMeta[],
  linkOf: (row: FileRowForLinkMeta) => RowLinkTarget | null,
  options: { onProgress?: LinkMetaProgress } = {},
): LinkMetaPlan {
  const result: LinkMetaPlanResult = {
    rowsConsidered: rows.length,
    planned: 0,
    viaRecorded: 0,
    viaAlias: 0,
    skippedCategory: 0,
    noLink: 0,
    malformed: 0,
    valuesDropped: 0,
  };
  const recordedFirst: Array<{ row: FileRowForLinkMeta; target: RowLinkTarget }> = [];
  const thenAliased: Array<{ row: FileRowForLinkMeta; target: RowLinkTarget }> = [];
  rows.forEach((row, i) => {
    options.onProgress?.(i + 1, rows.length);
    if (!isLinkMetaCategory(row.category)) {
      result.skippedCategory++;
      return;
    }
    const target = linkOf(row);
    if (!target) {
      result.noLink++;
      return;
    }
    (target.recorded ? recordedFirst : thenAliased).push({ row, target });
  });

  const isId = (v: string): boolean => UUIDSchema.safeParse(v).success;
  const meta: DocMountLinkMeta[] = [];
  const subjects: DocMountLinkSubject[] = [];
  for (const { row, target } of [...recordedFirst, ...thenAliased]) {
    const tags = row.tags.filter(isId);
    const linkedTo = row.linkedTo.filter(isId);
    result.valuesDropped += (row.tags.length - tags.length) + (row.linkedTo.length - linkedTo.length);
    const parsed = DocMountLinkMetaSchema.safeParse({
      linkId: target.linkId,
      category: row.category,
      source: row.source,
      width: row.width,
      height: row.height,
      generationPrompt: row.generationPrompt,
      generationModel: row.generationModel,
      generationRevisedPrompt: row.generationRevisedPrompt,
      generationKey: row.generationKey,
      generationModeration: row.generationModeration,
      tags,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    });
    if (!parsed.success) {
      result.malformed++;
      logger.warn('A files row\'s meta does not fit the link meta schema; left out', {
        context: LOG_CONTEXT,
        fileId: row.id,
        linkId: target.linkId,
        error: parsed.error.message,
      });
      continue;
    }
    meta.push(parsed.data);
    for (const subjectId of linkedTo) {
      const subject = DocMountLinkSubjectSchema.safeParse({ linkId: target.linkId, subjectId, createdAt: row.createdAt });
      if (subject.success) subjects.push(subject.data);
      else result.valuesDropped++;
    }
    result.planned++;
    if (target.recorded) result.viaRecorded++;
    else result.viaAlias++;
  }
  logger.debug('Planned link meta for files rows', { context: LOG_CONTEXT, ...result, subjects: subjects.length });
  return { meta, subjects, result };
}

/** Rows written per transaction by {@link writeLinkMetaRows}. */
const WRITE_BATCH = 500;

/**
 * Write a plan's rows with `INSERT OR IGNORE` (a row already there is kept;
 * a row whose link has gone is not written), in transactions of
 * {@link WRITE_BATCH} rows, reporting progress after each. Creates the
 * tables when absent. For callers holding a raw mount-index handle (the
 * migration); code with the repositories uses `docMountLinkMeta.addRows`.
 * Returns how many rows of each were new.
 */
export function writeLinkMetaRows(
  mountDb: DatabaseType,
  plan: Pick<LinkMetaPlan, 'meta' | 'subjects'>,
  options: { onProgress?: LinkMetaProgress } = {},
): { meta: number; subjects: number } {
  ensureDocMountLinkMetaTables(mountDb);
  const insertMeta = mountDb.prepare(DOC_MOUNT_LINK_META_INSERT_OR_IGNORE_SQL);
  const insertSubject = mountDb.prepare(DOC_MOUNT_LINK_SUBJECT_INSERT_SQL);
  const total = plan.meta.length + plan.subjects.length;
  const written = { meta: 0, subjects: 0 };
  let done = 0;
  for (let i = 0; i < plan.meta.length; i += WRITE_BATCH) {
    const batch = plan.meta.slice(i, i + WRITE_BATCH);
    written.meta += mountDb.transaction(() =>
      batch.reduce((sum, row) => sum + insertMeta.run(...linkMetaRowParams(row)).changes, 0),
    )();
    done += batch.length;
    options.onProgress?.(done, total);
  }
  for (let i = 0; i < plan.subjects.length; i += WRITE_BATCH) {
    const batch = plan.subjects.slice(i, i + WRITE_BATCH);
    written.subjects += mountDb.transaction(() =>
      batch.reduce((sum, row) => sum + insertSubject.run(row.linkId, row.subjectId, row.createdAt, row.linkId).changes, 0),
    )();
    done += batch.length;
    options.onProgress?.(done, total);
  }
  logger.debug('Wrote link meta rows', { context: LOG_CONTEXT, offered: { meta: plan.meta.length, subjects: plan.subjects.length }, written });
  return written;
}
