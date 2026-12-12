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
 * Nothing here deletes. A link's meta and subjects leave with the link,
 * inside `removeLinkTx` / `removeLinksTx` (`doc-mount-file-links.repository.ts`);
 * `addLinkAt` copies the descriptive meta (not `generationKey`, not subjects)
 * in its transaction; `moveLink` keeps both, since the link keeps its id. A
 * replace-mode restore and "delete all data" empty the tables with the other
 * mount-index tables.
 *
 * Refactor 4.17 Phase 7 writes these beside the `files` rows (a dual write);
 * readers still read the rows until Phase 8.
 *
 * Not a generated-DDL repository: the meta key is `linkId` and the subjects
 * key is composite, and `AbstractDedicatedDbRepository` assumes an `id` key.
 * It follows the alias repository's shape (a raw connection behind
 * `requireMountIndexDb`, the DDL from its single source, a `dbTarget`
 * declaration).
 */

import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { parseJsonOr } from '@/lib/utils/safe-json';
import {
  DocMountLinkMetaSchema,
  DocMountLinkSubjectSchema,
  LinkMetaInputSchema,
  type DocMountLinkMeta,
  type DocMountLinkSubject,
  type LinkMetaInput,
} from '@/lib/schemas/mount-index.types';
import { requireMountIndexDb } from '../backends/sqlite/mount-index-guard';
import { sqlInList } from '../backends/sqlite/in-list';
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
    const out = new Map<string, DocMountLinkMeta>();
    const unique = Array.from(new Set(linkIds.filter(Boolean)));
    if (unique.length === 0) return out;
    try {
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
    } catch (error) {
      logger.warn('Link meta lookup failed; answering none', {
        context: LOG_CONTEXT,
        requested: unique.length,
        error: getErrorMessage(error),
      });
    }
    return out;
  }

  /**
   * Every live link whose meta carries this avatar cache key, newest first
   * (the newest holder of a key is the canonical roll). Empty when none, or
   * when the tables cannot be read (the reason is logged).
   */
  async findByGenerationKey(generationKey: string): Promise<DocMountLinkMeta[]> {
    if (!generationKey) return [];
    try {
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
    } catch (error) {
      logger.warn('Link meta lookup by generation key failed; answering none', {
        context: LOG_CONTEXT,
        error: getErrorMessage(error),
      });
      return [];
    }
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
    const out = new Map<string, string[]>();
    const unique = Array.from(new Set(subjectIds.filter(Boolean)));
    if (unique.length === 0) return out;
    try {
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
    } catch (error) {
      logger.warn('Link subject lookup failed; answering none', {
        context: LOG_CONTEXT,
        requested: unique.length,
        error: getErrorMessage(error),
      });
    }
    return out;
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
    const now = new Date().toISOString();
    const meta = input.meta
      ? DocMountLinkMetaSchema.parse({ ...LinkMetaInputSchema.parse(input.meta), linkId, createdAt: now, updatedAt: now })
      : null;
    const subjects = this.validSubjects(linkId, input.subjects ?? [], now);
    if (!meta && subjects.length === 0) return;
    const db = this.db();
    const upsert = db.prepare(DOC_MOUNT_LINK_META_UPSERT_SQL);
    const insertSubject = db.prepare(DOC_MOUNT_LINK_SUBJECT_INSERT_SQL);
    const added = db.transaction(() => {
      if (meta) upsert.run(...linkMetaRowParams(meta));
      return subjects.reduce((sum, s) => sum + insertSubject.run(s.linkId, s.subjectId, s.createdAt, s.linkId).changes, 0);
    })();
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
    return this.addRows(meta ? [meta] : [], this.validSubjects(linkId, input.subjects ?? [], now));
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
    const subjects = this.validSubjects(linkId, subjectIds, now);
    if (subjects.length === 0) return 0;
    const db = this.db();
    const insert = db.prepare(DOC_MOUNT_LINK_SUBJECT_INSERT_SQL);
    const added = db.transaction(() =>
      subjects.reduce((sum, s) => sum + insert.run(s.linkId, s.subjectId, s.createdAt, s.linkId).changes, 0),
    )();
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
   * Restore's writer: meta and subject rows as a backup carried them, each
   * `INSERT OR IGNORE` (a row already here is kept), in one transaction.
   * Rows must already be validated. Returns how many of each were new.
   */
  async addRows(
    meta: readonly DocMountLinkMeta[],
    subjects: readonly DocMountLinkSubject[],
  ): Promise<{ meta: number; subjects: number }> {
    if (meta.length === 0 && subjects.length === 0) return { meta: 0, subjects: 0 };
    const db = this.db();
    const insertMeta = db.prepare(DOC_MOUNT_LINK_META_INSERT_OR_IGNORE_SQL);
    const insertSubject = db.prepare(DOC_MOUNT_LINK_SUBJECT_INSERT_SQL);
    const added = db.transaction(() => ({
      meta: meta.reduce((sum, row) => sum + insertMeta.run(...linkMetaRowParams(row)).changes, 0),
      subjects: subjects.reduce((sum, row) => sum + insertSubject.run(row.linkId, row.subjectId, row.createdAt, row.linkId).changes, 0),
    }))();
    logger.debug('Link meta rows written', { context: LOG_CONTEXT, offered: { meta: meta.length, subjects: subjects.length }, added });
    return added;
  }

  // ==========================================================================
  // Internals
  // ==========================================================================

  private validSubjects(linkId: string, subjectIds: readonly string[], now: string): DocMountLinkSubject[] {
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

  private async editTags(
    linkId: string,
    edit: (tags: string[]) => string[] | null,
    verb: 'add' | 'remove',
    tagId: string,
  ): Promise<boolean> {
    const db = this.db();
    const changed = db.transaction(() => {
      const row = db.prepare(`SELECT "tags" FROM "${META}" WHERE "linkId" = ?`).get(linkId) as { tags: string } | undefined;
      if (!row) return null;
      const tags = parseJsonOr<unknown[]>(row.tags, [], Array.isArray).filter((t): t is string => typeof t === 'string');
      const next = edit(tags);
      if (!next) return false;
      db.prepare(`UPDATE "${META}" SET "tags" = ?, "updatedAt" = ? WHERE "linkId" = ?`)
        .run(JSON.stringify(next), new Date().toISOString(), linkId);
      return true;
    })();
    logger.debug('Link meta tag edit', { context: LOG_CONTEXT, linkId, verb, tagId, hasMeta: changed !== null, changed: !!changed });
    return !!changed;
  }
}
