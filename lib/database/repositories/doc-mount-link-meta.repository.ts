/**
 * Document Mount Link Meta Repository
 *
 * `doc_mount_link_meta` and `doc_mount_link_subjects`, in the mount-index
 * database: what a `files` row knew about a stored file that its link did
 * not, kept beside the link (refactor 4.17 file identity spec §5.5).
 *
 * - **Meta** (one row per link): category, source, measured dimensions, the
 *   generation record (prompt, model, revised prompt), the avatar cache key
 *   (`generationKey`), the moderation verdict and the tags.
 * - **Subjects** (one row per link and subject): the ids the file is "for" —
 *   a chat, a message, a character, an item. Was `files.linkedTo`; untyped.
 *
 * Where each is written:
 *
 * - With the link, in the parent, by the storage bridge that wrote it
 *   ({@link DocMountLinkMetaRepository.upsertLinkMeta} through `writeLinkMeta`
 *   in `lib/file-storage/link-meta-write.ts`), immediately after
 *   `storeMountFile` returns, never as a buffered write: a job handler's meta
 *   crosses with its host-RPC call.
 * - Later additions (a message id from the finalizer, operator post, tool
 *   execution or the Lantern writer; a tag edit) are ordinary repository
 *   writes, buffered in the job child like any other.
 * - The backfill migration `copy-file-metadata-beside-links-v1` and restore
 *   write with `INSERT OR IGNORE`.
 *
 * A read that fails is logged and answers its fallback (`safeQuery`), except
 * under an `…OrThrow` name and inside `withStrictRepositoryFailures`, where it
 * throws.
 *
 * Nothing here deletes. A link's meta and subjects leave with the link,
 * inside `removeLinkTx` / `removeLinksTx` (`doc-mount-file-links.repository.ts`);
 * `addLinkAt` copies the descriptive meta (not `generationKey`, not subjects)
 * in its transaction; `moveLink` keeps both, since the link keeps its id. A
 * replace-mode restore and "delete all data" empty the tables with the other
 * mount-index tables.
 *
 * Refactor 4.17 Phase 7 writes these beside the `files` rows (a dual write).
 * From Phase 8 the readers of what a stored file is read these (through
 * `lib/files/stored-file-records.ts` and the reads below), never the rows;
 * `link-meta-readers-fence.test.ts` names them.
 *
 * Not a generated-DDL repository: the meta key is `linkId` and the subjects
 * key is composite, and `AbstractDedicatedDbRepository` assumes an `id` key.
 * It follows the alias repository's shape (a raw connection behind
 * `requireMountIndexDb`, the DDL from its single source, a `dbTarget`
 * declaration).
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { parseJsonOr } from '@/lib/utils/safe-json';
import { safeQuery } from './safe-query';
import { keepSound } from './stored-row';
import type { EveryRow } from './every-row';
import { unitOfWork } from '../unit-of-work';
import {
  DocMountLinkMetaSchema,
  DocMountLinkSubjectSchema,
  LinkMetaInputSchema,
  type DocMountLinkMeta,
  type DocMountLinkSubject,
  type LinkMetaCategory,
  type LinkMetaInput,
} from '@/lib/schemas/mount-index.types';
import { requireMountIndexDb } from '../backends/sqlite/mount-index-guard';
import { sqlInList } from '../backends/sqlite/in-list';
import { jsonItems } from '../backends/sqlite/json-list';
import {
  DOC_MOUNT_LINK_META_COLUMNS,
  DOC_MOUNT_LINK_META_INSERT_OR_IGNORE_SQL,
  DOC_MOUNT_LINK_META_TABLE,
  DOC_MOUNT_LINK_META_UPSERT_SQL,
  DOC_MOUNT_LINK_SUBJECT_INSERT_SQL,
  DOC_MOUNT_LINK_SUBJECTS_COLUMNS,
  DOC_MOUNT_LINK_SUBJECTS_TABLE,
  ensureDocMountLinkMetaTables,
  linkMetaRowParams,
} from '../backends/sqlite/doc-mount-link-meta-ddl';
import { isReadOnlyHandle } from './mount-index-case-repair';

const LOG_CONTEXT = 'repositories.doc-mount-link-meta';
const META = DOC_MOUNT_LINK_META_TABLE;
const SUBJECTS = DOC_MOUNT_LINK_SUBJECTS_TABLE;

/** A raw meta row as SQLite returns it (`tags` is JSON text). */
type RawMetaRow = Record<string, unknown> & { tags?: unknown };


/** A raw row back into a validated meta row; null (logged) when it does not parse. */
function parseMetaRow(raw: RawMetaRow): DocMountLinkMeta | null {
  const tags = typeof raw.tags === 'string' ? parseJsonOr<unknown>(raw.tags, []) : (raw.tags ?? []);
  const parsed = DocMountLinkMetaSchema.safeParse({ ...raw, tags });
  if (!parsed.success) {
    logger.warn('Skipped a malformed link meta row', {
      context: LOG_CONTEXT,
      linkId: raw.linkId,
      error: parsed.error.message,
    });
    return null;
  }
  return parsed.data;
}

/** The rows that validate, and the ones left out, each by the id of its link: a meta row has none of its own. */
const metaOf = (raw: readonly RawMetaRow[]): EveryRow<DocMountLinkMeta> =>
  keepSound(META, raw.map((row) => ({ ...row, id: row.linkId })), (row) => {
    const { tags, ...rest } = row as RawMetaRow;
    return DocMountLinkMetaSchema.parse({ ...rest, tags: typeof tags === 'string' ? parseJsonOr<unknown>(tags, []) : (tags ?? []) });
  });

/** What an upload that replaces a stored file files it for. */
export interface RefiledAs {
  category: LinkMetaCategory;
  /** Added to the subjects and the tags the file has; none is taken away. */
  addSubjects: readonly string[];
  addTags: readonly string[];
}

/** Subject rows for the ids that are ids; the others are left out, with a warning. */
function validSubjects(linkId: string, subjectIds: readonly string[], now: string): DocMountLinkSubject[] {
  const out: DocMountLinkSubject[] = [];
  let skipped = 0;
  for (const subjectId of new Set(subjectIds.filter(Boolean))) {
    const parsed = DocMountLinkSubjectSchema.safeParse({ linkId, subjectId, createdAt: now });
    if (parsed.success) out.push(parsed.data);
    else skipped++;
  }
  if (skipped > 0) {
    logger.warn('Skipped link subjects that are not ids', { context: LOG_CONTEXT, linkId, skipped });
  }
  return out;
}

/**
 * The meta half of a replace by upload: the file keeps its subjects, its tags
 * and the folder it was re-filed from, and gains the upload's own. The
 * dimensions, the generation record, the avatar cache key and the moderation
 * verdict describe the bytes that went, so they go. The other names of the file
 * (`otherLinkIds`, its hard-link group) hold the new bytes too and lose the same.
 *
 * Runs inside the caller's transaction, with the write of the bytes
 * (`DocMountFileLinksRepository`), so neither is there without the other.
 */
export function refileReplacedLinkTx(db: DatabaseType, linkId: string, otherLinkIds: readonly string[], filedAs: RefiledAs, now: string): void {
  ensureDocMountLinkMetaTables(db);
  if (otherLinkIds.length > 0) {
    const others = sqlInList(otherLinkIds);
    db.prepare(
      `UPDATE "${META}" SET "source" = 'UPLOADED', "width" = NULL, "height" = NULL, "generationPrompt" = NULL,
         "generationModel" = NULL, "generationRevisedPrompt" = NULL, "generationKey" = NULL, "generationModeration" = NULL,
         "updatedAt" = ?
       WHERE "linkId" IN ${others.sql}`,
    ).run(now, ...others.params);
  }
  const held = db.prepare(`SELECT "tags", "refiledFromFolder" FROM "${META}" WHERE "linkId" = ?`).get(linkId) as
    { tags: string; refiledFromFolder: string | null } | undefined;
  const heldTags = parseJsonOr<unknown[]>(held?.tags ?? '[]', [], Array.isArray).filter((t): t is string => typeof t === 'string');
  const meta = DocMountLinkMetaSchema.parse({
    linkId,
    category: filedAs.category,
    source: 'UPLOADED',
    tags: Array.from(new Set([...heldTags, ...filedAs.addTags])),
    refiledFromFolder: held?.refiledFromFolder ?? null,
    createdAt: now,
    updatedAt: now,
  });
  db.prepare(DOC_MOUNT_LINK_META_UPSERT_SQL).run(...linkMetaRowParams(meta));
  const insertSubject = db.prepare(DOC_MOUNT_LINK_SUBJECT_INSERT_SQL);
  for (const s of validSubjects(linkId, filedAs.addSubjects, now)) insertSubject.run(s.linkId, s.subjectId, s.createdAt, s.linkId);
  logger.debug('Re-filed a replaced file', {
    context: LOG_CONTEXT, linkId, category: meta.category, hadMeta: !!held, tags: meta.tags.length, otherNames: otherLinkIds.length,
  });
}

/**
 * Write a link's meta (replacing what it has) and add its subjects, inside the
 * caller's transaction: {@link DocMountLinkMetaRepository.upsertLinkMeta}, and a
 * link that takes the place of another (`linkBlobContent`'s `mintNewLink`).
 *
 * @throws when the meta is not valid, so that the caller's write is rolled back
 */
export function writeLinkMetaTx(db: DatabaseType, linkId: string, input: { meta?: LinkMetaInput; subjects?: readonly string[] }, now: string): void {
  const meta = input.meta
    ? DocMountLinkMetaSchema.parse({ ...LinkMetaInputSchema.parse(input.meta), linkId, createdAt: now, updatedAt: now })
    : null;
  const subjects = validSubjects(linkId, input.subjects ?? [], now);
  if (!meta && subjects.length === 0) return;
  ensureDocMountLinkMetaTables(db);
  if (meta) db.prepare(DOC_MOUNT_LINK_META_UPSERT_SQL).run(...linkMetaRowParams(meta));
  const insertSubject = db.prepare(DOC_MOUNT_LINK_SUBJECT_INSERT_SQL);
  const added = subjects.reduce((sum, s) => sum + insertSubject.run(s.linkId, s.subjectId, s.createdAt, s.linkId).changes, 0);
  logger.debug('Link meta written with its link', {
    context: LOG_CONTEXT,
    linkId,
    category: meta?.category ?? null,
    source: meta?.source ?? null,
    hasGenerationKey: !!meta?.generationKey,
    subjectsOffered: subjects.length,
    subjectsAdded: added,
  });
}

export class DocMountLinkMetaRepository {
  /**
   * The database this repository's tables live in — declared as the
   * `AbstractBaseRepository` family declares it, so the background-job write
   * partitioner's key set can be checked against every repository.
   */
  readonly dbTarget = 'mountIndex' as const;
  private tablesInitialized = false;

  /**
   * The mount-index connection, with the tables made on first use. Never on a
   * handle that must not be written (the job child's read-only connection):
   * there a missing table makes the read fail, and the caller's fallback
   * answers "nothing".
   */
  private db() {
    const db = requireMountIndexDb();
    if (!this.tablesInitialized && !isReadOnlyHandle(db)) {
      ensureDocMountLinkMetaTables(db);
      this.tablesInitialized = true;
      logger.debug('Link meta tables ensured', { context: LOG_CONTEXT, tables: [META, SUBJECTS] });
    }
    return db;
  }

  /**
   * Boot-time structural check (bug 176), run by `verifyStructuralTables`.
   * Returns the problem, or null. Never throws.
   */
  async verifyStructure(): Promise<string | null> {
    try {
      const db = this.db();
      const problems: string[] = [];
      for (const [table, expected] of [
        [META, DOC_MOUNT_LINK_META_COLUMNS],
        [SUBJECTS, DOC_MOUNT_LINK_SUBJECTS_COLUMNS],
      ] as const) {
        const columns = new Set(
          (db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).map(c => c.name),
        );
        const missing = expected.filter(c => !columns.has(c));
        if (missing.length > 0) problems.push(`${table} in mount-index database is missing columns: ${missing.join(', ')}`);
      }
      logger.debug('Verified link meta table structure', { context: LOG_CONTEXT, ok: problems.length === 0 });
      return problems.length === 0 ? null : problems.join('; ');
    } catch (error) {
      return `${META} / ${SUBJECTS} in mount-index database: ${getErrorMessage(error)}`;
    }
  }

  // ==========================================================================
  // Reads
  // ==========================================================================

  /**
   * The meta of each link in `linkIds` that has some: a map from link id to
   * its meta, links without meta absent. One read, safe at any length
   * (`sqlInList`). An unreadable table answers an empty map (the
   * reason is logged).
   */
  async findByLinkIds(linkIds: readonly string[]): Promise<Map<string, DocMountLinkMeta>> {
    const unique = Array.from(new Set(linkIds.filter(Boolean)));
    if (unique.length === 0) return new Map();
    return safeQuery(() => this.selectByLinkIds(unique), 'Link meta lookup failed', { context: LOG_CONTEXT, requested: unique.length }, new Map());
  }

  /**
   * {@link findByLinkIds}, or a throw when the table cannot be read: for a
   * caller that must not mistake "could not be read" for "none" (an export).
   *
   * @throws whatever the read threw
   */
  async findByLinkIdsOrThrow(linkIds: readonly string[]): Promise<Map<string, DocMountLinkMeta>> {
    const unique = Array.from(new Set(linkIds.filter(Boolean)));
    if (unique.length === 0) return new Map();
    return safeQuery(() => this.selectByLinkIds(unique), 'Link meta lookup failed (strict)', { context: LOG_CONTEXT, requested: unique.length });
  }

  /**
   * The meta of these links, and the rows that had to be left out, by link id
   * (an export, which counts them).
   *
   * @throws RepositoryReadError
   */
  async readEveryOfLinks(linkIds: readonly string[]): Promise<EveryRow<DocMountLinkMeta>> {
    const unique = Array.from(new Set(linkIds.filter(Boolean)));
    if (unique.length === 0) return { rows: [], skipped: [] };
    return safeQuery(async () => {
      const list = sqlInList(unique);
      const every = metaOf(this.db().prepare(`SELECT * FROM "${META}" WHERE "linkId" IN ${list.sql}`).all(...list.params) as RawMetaRow[]);
      logger.debug('Read every link meta row of some links', { context: LOG_CONTEXT, requested: unique.length, rows: every.rows.length, skipped: every.skipped.length });
      return every;
    }, 'Error reading every link meta row of some links', { context: LOG_CONTEXT, collection: META, requested: unique.length });
  }

  /** The query behind both; whatever it throws is theirs to answer for. */
  private async selectByLinkIds(unique: readonly string[]): Promise<Map<string, DocMountLinkMeta>> {
    const out = new Map<string, DocMountLinkMeta>();
    const db = this.db();
    const list = sqlInList(unique);
    const rows = db
      .prepare(`SELECT * FROM "${META}" WHERE "linkId" IN ${list.sql}`)
      .all(...list.params) as RawMetaRow[];
    for (const raw of rows) {
      const meta = parseMetaRow(raw);
      if (meta) out.set(meta.linkId, meta);
    }
    logger.debug('Read link meta by link ids', { context: LOG_CONTEXT, requested: unique.length, found: out.size });
    return out;
  }

  /**
   * Every live link whose meta carries this avatar cache key, newest first
   * (the newest holder of a key is the canonical roll). Empty when none, or
   * when the tables cannot be read (the reason is logged).
   */
  async findByGenerationKey(generationKey: string): Promise<DocMountLinkMeta[]> {
    if (!generationKey) return [];
    return safeQuery(
      async () => {
        const rows = this.db()
          .prepare(
            `SELECT m.* FROM "${META}" m JOIN "doc_mount_file_links" l ON l."id" = m."linkId"
              WHERE m."generationKey" = ?
              ORDER BY m."createdAt" DESC, m."linkId"`,
          )
          .all(generationKey) as RawMetaRow[];
        const found = rows.map(parseMetaRow).filter((m): m is DocMountLinkMeta => m !== null);
        logger.debug('Read link meta by generation key', { context: LOG_CONTEXT, found: found.length });
        return found;
      },
      'Link meta lookup by generation key failed',
      { context: LOG_CONTEXT },
      [],
    );
  }

  /** The links filed for one subject (a chat, a message, a character, an item), oldest first. */
  async findLinksBySubject(subjectId: string): Promise<string[]> {
    return (await this.findLinksBySubjects([subjectId])).get(subjectId) ?? [];
  }

  /**
   * The links filed for each of many subjects: a map from subject id to its
   * link ids (oldest subject row first), subjects with none absent. An
   * unreadable table answers an empty map (the reason is logged).
   */
  async findLinksBySubjects(subjectIds: readonly string[]): Promise<Map<string, string[]>> {
    const unique = Array.from(new Set(subjectIds.filter(Boolean)));
    if (unique.length === 0) return new Map();
    return safeQuery(
      async () => {
        const out = new Map<string, string[]>();
        const list = sqlInList(unique);
        const rows = this.db()
          .prepare(
            `SELECT "subjectId", "linkId" FROM "${SUBJECTS}" WHERE "subjectId" IN ${list.sql}
              ORDER BY "createdAt", "linkId"`,
          )
          .all(...list.params) as Array<{ subjectId: string; linkId: string }>;
        for (const row of rows) {
          const links = out.get(row.subjectId);
          if (links) links.push(row.linkId);
          else out.set(row.subjectId, [row.linkId]);
        }
        logger.debug('Read links by subject', { context: LOG_CONTEXT, requested: unique.length, found: out.size });
        return out;
      },
      'Link subject lookup failed',
      { context: LOG_CONTEXT, requested: unique.length },
      new Map(),
    );
  }

  /**
   * When each link filed for this subject was filed for it, by link id: for the
   * stale-chat sweep, which leaves alone what was filed a moment ago.
   *
   * @throws when it cannot be read
   */
  async findFilingTimes(subjectId: string): Promise<Map<string, string>> {
    return safeQuery(async () => {
      const rows = this.db()
        .prepare(`SELECT "linkId", "createdAt" FROM "${SUBJECTS}" WHERE "subjectId" = ?`)
        .all(subjectId) as Array<{ linkId: string; createdAt: string }>;
      logger.debug('Read when links were filed for a subject', { context: LOG_CONTEXT, subjectId, found: rows.length });
      return new Map(rows.map((row) => [row.linkId, row.createdAt]));
    }, 'Lookup of when links were filed for a subject failed', { context: LOG_CONTEXT, subjectId });
  }

  /**
   * The links filed for any of these subjects, each once: what
   * {@link findLinksBySubjects} finds, for a caller that must know when it
   * could not be read (a delete).
   *
   * @throws when the subjects cannot be read
   */
  async findLinkIdsFiledFor(subjectIds: readonly string[]): Promise<string[]> {
    const unique = Array.from(new Set(subjectIds.filter(Boolean)));
    if (unique.length === 0) return [];
    return safeQuery(async () => {
      const list = sqlInList(unique);
      const rows = this.db()
        .prepare(`SELECT DISTINCT "linkId" FROM "${SUBJECTS}" WHERE "subjectId" IN ${list.sql} ORDER BY "linkId"`)
        .all(...list.params) as Array<{ linkId: string }>;
      logger.debug('Read the links filed for some subjects', { context: LOG_CONTEXT, requested: unique.length, found: rows.length });
      return rows.map((row) => row.linkId);
    }, 'Lookup of the links filed for some subjects failed', { context: LOG_CONTEXT, requested: unique.length });
  }

  /**
   * The subjects of each link in `linkIds` that has some: a map from link id
   * to its subject ids (oldest first), links with none absent. The reverse of
   * {@link findLinksBySubjects}: what a file is "for", which is not what uses
   * it (`chats.findAttachmentUses`).
   * An unreadable table answers an empty map (the reason is logged).
   */
  async findSubjectsByLinkIds(linkIds: readonly string[]): Promise<Map<string, string[]>> {
    const unique = Array.from(new Set(linkIds.filter(Boolean)));
    if (unique.length === 0) return new Map();
    return safeQuery(() => this.selectSubjectsByLinkIds(unique), 'Subject lookup by link failed', { context: LOG_CONTEXT, requested: unique.length }, new Map());
  }

  /**
   * {@link findSubjectsByLinkIds}, or a throw when the table cannot be read
   * (an export).
   *
   * @throws whatever the read threw
   */
  async findSubjectsByLinkIdsOrThrow(linkIds: readonly string[]): Promise<Map<string, string[]>> {
    const unique = Array.from(new Set(linkIds.filter(Boolean)));
    if (unique.length === 0) return new Map();
    return safeQuery(() => this.selectSubjectsByLinkIds(unique), 'Subject lookup by link failed (strict)', { context: LOG_CONTEXT, requested: unique.length });
  }

  /** The query behind both; whatever it throws is theirs to answer for. */
  private async selectSubjectsByLinkIds(unique: readonly string[]): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    const list = sqlInList(unique);
    const rows = this.db()
      .prepare(
        `SELECT "linkId", "subjectId" FROM "${SUBJECTS}" WHERE "linkId" IN ${list.sql}
          ORDER BY "createdAt", "subjectId"`,
      )
      .all(...list.params) as Array<{ linkId: string; subjectId: string }>;
    for (const row of rows) {
      const subjects = out.get(row.linkId);
      if (subjects) subjects.push(row.subjectId);
      else out.set(row.linkId, [row.subjectId]);
    }
    logger.debug('Read subjects by link', { context: LOG_CONTEXT, requested: unique.length, found: out.size });
    return out;
  }

  /**
   * The meta of every live link tagged `tagId`, newest first. A character's
   * avatar rolls are the generated pictures tagged with its id
   * (`findRollsForCharacter`). Empty when none, or when the tables cannot be
   * read (the reason is logged).
   */
  async findByTag(tagId: string): Promise<DocMountLinkMeta[]> {
    if (!tagId) return [];
    return safeQuery(
      async () => {
        const rows = this.db()
          .prepare(
            `SELECT m.* FROM "${META}" m JOIN "doc_mount_file_links" l ON l."id" = m."linkId"
              WHERE EXISTS (SELECT 1 FROM ${jsonItems('m."tags"')} t WHERE t.value = ?)
              ORDER BY m."createdAt" DESC, m."linkId"`,
          )
          .all(tagId) as RawMetaRow[];
        const found = rows.map(parseMetaRow).filter((m): m is DocMountLinkMeta => m !== null);
        logger.debug('Read link meta by tag', { context: LOG_CONTEXT, tagId, found: found.length });
        return found;
      },
      'Link meta lookup by tag failed',
      { context: LOG_CONTEXT, tagId },
      [],
    );
  }

  /**
   * How many live links carry each tag in their meta, keyed by tag id (tags
   * no link carries are absent): the tag list's file usage count. One query.
   * Empty when the tables cannot be read (the reason is logged).
   */
  async findTagUsageCounts(): Promise<Map<string, number>> {
    return safeQuery(
      async () => {
        const out = new Map<string, number>();
        const rows = this.db()
          .prepare(
            `SELECT t.value AS "tagId", COUNT(DISTINCT m."linkId") AS "n"
               FROM "${META}" m
               JOIN "doc_mount_file_links" l ON l."id" = m."linkId",
                    ${jsonItems('m."tags"')} t
              GROUP BY t.value`,
          )
          .all() as Array<{ tagId: unknown; n: number }>;
        for (const row of rows) {
          if (typeof row.tagId === 'string' && row.tagId) out.set(row.tagId, Number(row.n) || 0);
        }
        logger.debug('Read tag usage across link meta', { context: LOG_CONTEXT, tags: out.size });
        return out;
      },
      'Tag usage lookup over link meta failed',
      { context: LOG_CONTEXT },
      new Map(),
    );
  }

  /**
   * The meta of every live generated picture (`source` GENERATED, `category`
   * IMAGE), newest first: avatar rolls, story backgrounds, image-tool and
   * item pictures. The home collage's pool narrows it (`lib/dynamic-backgrounds/pools.ts`).
   * Empty when none, or when the tables cannot be read (the reason is logged).
   */
  async findGeneratedImages(): Promise<DocMountLinkMeta[]> {
    return safeQuery(
      async () => {
        const rows = this.db()
          .prepare(
            `SELECT m.* FROM "${META}" m JOIN "doc_mount_file_links" l ON l."id" = m."linkId"
              WHERE m."source" = 'GENERATED' AND m."category" = 'IMAGE'
              ORDER BY m."createdAt" DESC, m."linkId"`,
          )
          .all() as RawMetaRow[];
        const found = rows.map(parseMetaRow).filter((m): m is DocMountLinkMeta => m !== null);
        logger.debug('Read generated picture meta', { context: LOG_CONTEXT, found: found.length });
        return found;
      },
      'Generated picture meta lookup failed',
      { context: LOG_CONTEXT },
      [],
    );
  }

  /**
   * The meta of every link in the given stores, each with its store id. What
   * Quilltap wrote into a project's store (uploads, generated pictures), as
   * against documents a character or the operator wrote there, which carry
   * no meta. Empty when none, or when the tables cannot be read (logged).
   */
  async findInMountPoints(
    mountPointIds: readonly string[],
  ): Promise<Array<{ mountPointId: string; meta: DocMountLinkMeta }>> {
    const unique = Array.from(new Set(mountPointIds.filter(Boolean)));
    if (unique.length === 0) return [];
    return safeQuery(async () => {
      const out: Array<{ mountPointId: string; meta: DocMountLinkMeta }> = [];
      for (const { __mountPointId, ...raw } of this.selectInMountPoints(unique)) {
        const meta = parseMetaRow(raw);
        if (meta) out.push({ mountPointId: __mountPointId, meta });
      }
      logger.debug('Read link meta by store', { context: LOG_CONTEXT, stores: unique.length, found: out.length });
      return out;
    }, 'Link meta lookup by store failed', { context: LOG_CONTEXT, stores: unique.length }, []);
  }

  /**
   * The meta of every link in the given stores, and the rows that had to be
   * left out, by link id (an export, which must not finish with files missing).
   *
   * @throws RepositoryReadError
   */
  async readEveryInMountPoints(mountPointIds: readonly string[]): Promise<EveryRow<DocMountLinkMeta>> {
    const unique = Array.from(new Set(mountPointIds.filter(Boolean)));
    if (unique.length === 0) return { rows: [], skipped: [] };
    return safeQuery(async () => {
      const every = metaOf(this.selectInMountPoints(unique));
      logger.debug('Read every link meta row of some stores', { context: LOG_CONTEXT, stores: unique.length, rows: every.rows.length, skipped: every.skipped.length });
      return every;
    }, 'Error reading every link meta row of some stores', { context: LOG_CONTEXT, collection: META, stores: unique.length });
  }

  /** The stored meta rows of every live link in these stores, newest first, each with its store. */
  private selectInMountPoints(unique: readonly string[]): Array<RawMetaRow & { __mountPointId: string }> {
    const list = sqlInList(unique);
    return this.db()
      .prepare(
        `SELECT m.*, l."mountPointId" AS "__mountPointId" FROM "${META}" m
           JOIN "doc_mount_file_links" l ON l."id" = m."linkId"
          WHERE l."mountPointId" IN ${list.sql}
          ORDER BY m."createdAt" DESC, m."linkId"`,
      )
      .all(...list.params) as Array<RawMetaRow & { __mountPointId: string }>;
  }

  /**
   * Every live link whose content has one of `sha256s` and whose meta records
   * a moderation verdict in `moderations`, as `{ sha256, linkId, generationModeration }`:
   * one mount-index query joining meta, links and content. The uncensored
   * badge asks it by content hash (`lib/photos/uncensored-images.ts`), so a
   * kept copy wears the verdict of the picture it was kept from. Empty when
   * none, or when the tables cannot be read (logged).
   */
  async findModerationBySha256s(
    sha256s: readonly string[],
    moderations: readonly string[],
  ): Promise<Array<{ sha256: string; linkId: string; generationModeration: string }>> {
    const unique = Array.from(new Set(sha256s.filter(Boolean)));
    if (unique.length === 0 || moderations.length === 0) return [];
    return safeQuery(
      async () => {
        const shas = sqlInList(unique);
        const mods = sqlInList(Array.from(new Set(moderations)));
        const rows = this.db()
          .prepare(
            `SELECT f."sha256" AS "sha256", m."linkId" AS "linkId", m."generationModeration" AS "generationModeration"
               FROM "${META}" m
               JOIN "doc_mount_file_links" l ON l."id" = m."linkId"
               JOIN "doc_mount_files" f ON f."id" = l."fileId"
              WHERE f."sha256" IN ${shas.sql} AND m."generationModeration" IN ${mods.sql}
              ORDER BY m."createdAt", m."linkId"`,
          )
          .all(...shas.params, ...mods.params) as Array<{ sha256: string; linkId: string; generationModeration: string }>;
        logger.debug('Read moderation verdicts by content hash', { context: LOG_CONTEXT, asked: unique.length, found: rows.length });
        return rows;
      },
      'Moderation lookup by content hash failed',
      { context: LOG_CONTEXT, asked: unique.length },
      [],
    );
  }

  // ==========================================================================
  // Writes
  // ==========================================================================

  /**
   * Record what a bridge write knows about the link it just wrote: its meta
   * (replacing the descriptive columns of meta already there, since a
   * re-pointed link holds new bytes) and its subjects (added; a subject
   * already there is kept). One transaction. The parent calls it through
   * `writeLinkMeta`, right after `storeMountFile`; throws when the database
   * cannot take the write, so the bridge's caller sees the failure rather
   * than a link that silently lost its provenance.
   */
  async upsertLinkMeta(linkId: string, input: { meta?: LinkMetaInput; subjects?: readonly string[] }): Promise<void> {
    this.db();
    unitOfWork('mountIndex', 'Link meta', ({ db }) => writeLinkMetaTx(db, linkId, input, new Date().toISOString()));
  }

  /**
   * Give a link meta and subjects it does not have yet: the meta only when
   * the link has none (`INSERT OR IGNORE`: meta a bridge or a backup wrote
   * stands), the subjects added. One transaction. For a link that comes to
   * hold an existing `files` row's bytes after the backfill migration has
   * run (the boot step and the stray-file tool filing a row into a store).
   */
  async addLinkMeta(linkId: string, input: { meta?: LinkMetaInput; subjects?: readonly string[] }): Promise<{ meta: number; subjects: number }> {
    const now = new Date().toISOString();
    const meta = input.meta
      ? DocMountLinkMetaSchema.parse({ ...LinkMetaInputSchema.parse(input.meta), linkId, createdAt: now, updatedAt: now })
      : null;
    return this.addRows(meta ? [meta] : [], validSubjects(linkId, input.subjects ?? [], now));
  }

  /**
   * Add one subject to a link (`INSERT OR IGNORE`). The later additions
   * §5.5 names: the message a picture was posted in (the finalizer, operator
   * post, tool execution, the Lantern writer). Returns whether it was new.
   */
  async addSubject(linkId: string, subjectId: string): Promise<boolean> {
    return (await this.addSubjects(linkId, [subjectId])) > 0;
  }

  /** Add subjects to a link (`INSERT OR IGNORE`), in one transaction. Returns how many were new. */
  async addSubjects(linkId: string, subjectIds: readonly string[]): Promise<number> {
    const now = new Date().toISOString();
    const subjects = validSubjects(linkId, subjectIds, now);
    if (subjects.length === 0) return 0;
    this.db();
    const added = unitOfWork('mountIndex', 'Link subjects', ({ db }) => {
      const insert = db.prepare(DOC_MOUNT_LINK_SUBJECT_INSERT_SQL);
      return subjects.reduce((sum, s) => sum + insert.run(s.linkId, s.subjectId, s.createdAt, s.linkId).changes, 0);
    });
    logger.debug('Link subjects added', { context: LOG_CONTEXT, linkId, offered: subjects.length, added });
    return added;
  }

  /**
   * Add a tag to a link's meta. A link with no meta is left alone (nothing
   * to tag; logged). Returns whether the tags changed.
   */
  async addTag(linkId: string, tagId: string): Promise<boolean> {
    return this.editTags(linkId, tags => (tags.includes(tagId) ? null : [...tags, tagId]), 'add', tagId);
  }

  /** Remove a tag from a link's meta. Returns whether the tags changed. */
  async removeTag(linkId: string, tagId: string): Promise<boolean> {
    return this.editTags(linkId, tags => (tags.includes(tagId) ? tags.filter(t => t !== tagId) : null), 'remove', tagId);
  }

  /**
   * Record the folder a re-filed file was filed under before Quilltap
   * re-filed it (`refiledFromFolder`; refactor 4.17 Phase 11), unless its meta
   * already records one. A link with no meta is left alone (logged). Returns
   * whether it was written.
   */
  async setRefiledFromFolder(linkId: string, folder: string): Promise<boolean> {
    if (!linkId || !folder) return false;
    const db = this.db();
    const changes = db
      .prepare(`UPDATE "${META}" SET "refiledFromFolder" = ?, "updatedAt" = ? WHERE "linkId" = ? AND "refiledFromFolder" IS NULL`)
      .run(folder, new Date().toISOString(), linkId).changes;
    logger.debug('Link meta re-filed folder', { context: LOG_CONTEXT, linkId, folder, written: changes > 0 });
    return changes > 0;
  }

  /**
   * Restore's writer: meta and subject rows as a backup carried them, each
   * `INSERT OR IGNORE` (a row already here is kept), in one transaction.
   * Rows must already be validated. Returns how many of each were new.
   */
  async addRows(
    meta: readonly DocMountLinkMeta[],
    subjects: readonly DocMountLinkSubject[],
  ): Promise<{ meta: number; subjects: number }> {
    if (meta.length === 0 && subjects.length === 0) return { meta: 0, subjects: 0 };
    this.db();
    const added = unitOfWork('mountIndex', 'Link meta rows', ({ db }) => {
      const insertMeta = db.prepare(DOC_MOUNT_LINK_META_INSERT_OR_IGNORE_SQL);
      const insertSubject = db.prepare(DOC_MOUNT_LINK_SUBJECT_INSERT_SQL);
      return {
        meta: meta.reduce((sum, row) => sum + insertMeta.run(...linkMetaRowParams(row)).changes, 0),
        subjects: subjects.reduce((sum, row) => sum + insertSubject.run(row.linkId, row.subjectId, row.createdAt, row.linkId).changes, 0),
      };
    });
    logger.debug('Link meta rows written', { context: LOG_CONTEXT, offered: { meta: meta.length, subjects: subjects.length }, added });
    return added;
  }

  // ==========================================================================
  // Internals
  // ==========================================================================

  private async editTags(
    linkId: string,
    edit: (tags: string[]) => string[] | null,
    verb: 'add' | 'remove',
    tagId: string,
  ): Promise<boolean> {
    this.db();
    const changed = unitOfWork('mountIndex', 'Link tags', ({ db }) => {
      const row = db.prepare(`SELECT "tags" FROM "${META}" WHERE "linkId" = ?`).get(linkId) as { tags: string } | undefined;
      if (!row) return null;
      const tags = parseJsonOr<unknown[]>(row.tags, [], Array.isArray).filter((t): t is string => typeof t === 'string');
      const next = edit(tags);
      if (!next) return false;
      db.prepare(`UPDATE "${META}" SET "tags" = ?, "updatedAt" = ? WHERE "linkId" = ?`)
        .run(JSON.stringify(next), new Date().toISOString(), linkId);
      return true;
    });
    logger.debug('Link meta tag edit', { context: LOG_CONTEXT, linkId, verb, tagId, hasMeta: changed !== null, changed: !!changed });
    return !!changed;
  }
}
