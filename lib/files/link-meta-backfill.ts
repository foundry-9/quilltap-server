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
 * Values that do not fit the meta schema are repaired or dropped one at a
 * time rather than failing the row, because the `files` table these rows come
 * from is dropped afterwards and a row left out here loses its category,
 * tags, generation record and associations for good (#740):
 *
 * - a category or source in the wrong case is case-folded (`image`), and one
 *   that is not a known value at all falls back (`upload` is `UPLOADED`; an
 *   unknown category is `IMAGE` when the row has dimensions, else
 *   `DOCUMENT`);
 * - a timestamp the schema refuses (`+00:00`, a space separator, no `Z`) is
 *   normalised; an unreadable one takes the row's other timestamp;
 * - a dimension, generation field or moderation verdict of the wrong type is
 *   left empty;
 * - a tag or subject that is not an id is left out.
 *
 * Each of these is counted (`valuesCoerced`, `valuesDropped`). A row whose
 * meta still does not parse is counted as `malformed`.
 *
 * @module files/link-meta-backfill
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import { logger } from '@/lib/logger';
import {
  DOC_MOUNT_LINK_META_INSERT_OR_IGNORE_SQL,
  DOC_MOUNT_LINK_SUBJECT_INSERT_SQL,
  ensureDocMountLinkMetaTables,
  linkMetaRowParams,
} from '@/lib/database/backends/sqlite/doc-mount-link-meta-ddl';
import {
  DocMountLinkMetaSchema,
  DocMountLinkSubjectSchema,
  FileCategoryEnum,
  FileSourceEnum,
  GenerationModerationEnum,
  isLinkMetaCategory,
  type DocMountLinkMeta,
  type DocMountLinkSubject,
  type FileCategory,
  type FileSource,
} from '@/lib/schemas/mount-index.types';
import { TimestampSchema, UUIDSchema } from '@/lib/schemas/common.types';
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
  /** Legacy values repaired to fit the schema: case-folded, normalised, or given a fallback. */
  valuesCoerced: number;
}

/** What older writers called a source, where it is not the current word in another case. */
const LEGACY_SOURCE_WORDS: Record<string, FileSource> = {
  UPLOAD: 'UPLOADED',
  GENERATE: 'GENERATED',
  IMPORT: 'IMPORTED',
};

/** A `files` row's category as the current enum spells it, or null when it is no known category. */
export function knownFileCategory(category: unknown): FileCategory | null {
  const folded = typeof category === 'string' ? category.trim().toUpperCase() : '';
  const parsed = FileCategoryEnum.safeParse(folded);
  return parsed.success ? parsed.data : null;
}

/** A timestamp the schema accepts, from one an older writer stored; null when it cannot be read. */
function normaliseTimestamp(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  if (TimestampSchema.safeParse(value).success) return value;
  let candidate = value.trim().replace(' ', 'T');
  // No zone at all: these were written as UTC.
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(candidate)) candidate += 'Z';
  const time = Date.parse(candidate);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

/** The fields of a `files` row whose legacy values {@link coerceLegacyFileRowValues} repairs. */
type LegacyRowValueField =
  | 'category' | 'source' | 'width' | 'height'
  | 'generationPrompt' | 'generationModel' | 'generationRevisedPrompt' | 'generationKey' | 'generationModeration'
  | 'createdAt' | 'updatedAt';

/** A `files` row's repairable values, as an older writer may have stored them. */
export type LegacyRowValues = { [K in LegacyRowValueField]?: unknown };

/** The values of a `files` row after {@link coerceLegacyFileRowValues}. */
export interface CoercedLegacyRowValues {
  category: FileCategory;
  source: FileSource;
  width: number | null;
  height: number | null;
  generationPrompt: string | null;
  generationModel: string | null;
  generationRevisedPrompt: string | null;
  generationKey: string | null;
  generationModeration: string | null;
  createdAt: string;
  updatedAt: string;
  /** How many values had to be repaired. */
  coerced: number;
}

/** The entries of a tag or `linkedTo` list that are ids; anything else is left out. */
export function idsOnly(values: readonly unknown[]): string[] {
  return values.filter((v): v is string => typeof v === 'string' && UUIDSchema.safeParse(v).success);
}

/**
 * A row's values as the meta schema wants them, with how many had to be
 * repaired (see the module note). The one rule for a legacy row's odd values
 * (#740): the start-up filing's row reader (`readLegacyFileRows`) repairs a
 * row the strict row schema refuses with it too.
 */
export function coerceLegacyFileRowValues(row: LegacyRowValues): CoercedLegacyRowValues {
  let coerced = 0;
  const repaired = <T>(original: unknown, value: T): T => {
    if (original !== value && !(original == null && value == null)) coerced++;
    return value;
  };
  const numberOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const stringOrNull = (v: unknown): string | null => (typeof v === 'string' ? v : null);

  const width = repaired(row.width, numberOrNull(row.width));
  const height = repaired(row.height, numberOrNull(row.height));
  const generationPrompt = repaired(row.generationPrompt, stringOrNull(row.generationPrompt));
  const generationModel = repaired(row.generationModel, stringOrNull(row.generationModel));
  const generationRevisedPrompt = repaired(row.generationRevisedPrompt, stringOrNull(row.generationRevisedPrompt));
  const generationKey = repaired(row.generationKey, stringOrNull(row.generationKey));
  const generationModeration = repaired(
    row.generationModeration,
    GenerationModerationEnum.safeParse(row.generationModeration).success ? row.generationModeration as string : null,
  );

  const category = repaired(
    row.category,
    knownFileCategory(row.category) ?? (width !== null && height !== null ? 'IMAGE' : 'DOCUMENT'),
  );

  const foldedSource = typeof row.source === 'string' ? row.source.trim().toUpperCase() : '';
  const parsedSource = FileSourceEnum.safeParse(foldedSource);
  const source = repaired(
    row.source,
    parsedSource.success
      ? parsedSource.data
      : LEGACY_SOURCE_WORDS[foldedSource] ?? (generationPrompt || generationModel ? 'GENERATED' : 'UPLOADED'),
  );

  const created = normaliseTimestamp(row.createdAt);
  const updated = normaliseTimestamp(row.updatedAt);
  const fallbackTime = created ?? updated ?? new Date().toISOString();
  const createdAt = repaired(row.createdAt, created ?? fallbackTime);
  const updatedAt = repaired(row.updatedAt, updated ?? fallbackTime);

  return {
    category, source, width, height,
    generationPrompt, generationModel, generationRevisedPrompt, generationKey, generationModeration,
    createdAt, updatedAt, coerced,
  };
}

export interface LinkMetaPlan {
  meta: DocMountLinkMeta[];
  subjects: DocMountLinkSubject[];
  result: LinkMetaPlanResult;
}

/** Progress callback: rows examined (or written) so far, of how many. */
export type LinkMetaProgress = (done: number, total: number) => void;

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
    valuesCoerced: 0,
  };
  const recordedFirst: Array<{ row: FileRowForLinkMeta; target: RowLinkTarget }> = [];
  const thenAliased: Array<{ row: FileRowForLinkMeta; target: RowLinkTarget }> = [];
  rows.forEach((row, i) => {
    options.onProgress?.(i + 1, rows.length);
    // Only a row that really is an archive or a backup is left out for its
    // category. `image` in the wrong case, or a word no release used, is a
    // legacy value to repair below, not a reason to drop the row.
    const known = knownFileCategory(row.category);
    if (known !== null && !isLinkMetaCategory(known)) {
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

  const meta: DocMountLinkMeta[] = [];
  const subjects: DocMountLinkSubject[] = [];
  for (const { row, target } of [...recordedFirst, ...thenAliased]) {
    const rowTags = Array.isArray(row.tags) ? row.tags : [];
    const rowLinkedTo = Array.isArray(row.linkedTo) ? row.linkedTo : [];
    const tags = idsOnly(rowTags);
    const linkedTo = idsOnly(rowLinkedTo);
    result.valuesDropped += (rowTags.length - tags.length) + (rowLinkedTo.length - linkedTo.length);
    const { coerced, ...values } = coerceLegacyFileRowValues(row);
    if (coerced > 0) {
      result.valuesCoerced += coerced;
      logger.debug('Repaired legacy values on a files row for its link meta', {
        context: LOG_CONTEXT,
        fileId: row.id,
        linkId: target.linkId,
        coerced,
      });
    }
    const parsed = DocMountLinkMetaSchema.safeParse({
      linkId: target.linkId,
      ...values,
      tags,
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
      const subject = DocMountLinkSubjectSchema.safeParse({ linkId: target.linkId, subjectId, createdAt: values.createdAt });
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
