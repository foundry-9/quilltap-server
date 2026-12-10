/**
 * Document Mount Link Aliases Repository
 *
 * `doc_mount_link_aliases`, in the mount-index database: one row per retired
 * `files.id` that refactor 4.17 Phase 4 re-addressed to a document-store
 * link. Written by the migration `retarget-file-references-to-links-v1`, by
 * the boot step `settleLegacyFileReferences` (`lib/startup/`) for the
 * disk-keyed rows it files into a store, and by restore. Every write is
 * `INSERT OR IGNORE`: an alias, once written, is never replaced.
 *
 * Read by one function only, `resolveStoredFile(…, { fromText: true })`
 * (`lib/files/stored-file-ref.ts`), for ids found in text Quilltap cannot
 * rewrite (old prose URLs, uuids a model quotes from old chat history); the
 * boot step and the backup read the whole table. Importers and restore never
 * translate ids through it (refactor 4.17 file identity spec §5.4, §5.9).
 *
 * Nothing here deletes. A link's aliases leave with the link, inside
 * `removeLinkTx` / `removeLinksTx` (`doc-mount-file-links.repository.ts`);
 * a replace-mode restore and "delete all data" empty the table with the other
 * mount-index tables.
 *
 * Not a generated-DDL repository: the table is keyed by `legacyFileId`, and
 * `AbstractDedicatedDbRepository` assumes an `id` key. It follows the blob
 * repository's shape instead (a raw connection behind `requireMountIndexDb`,
 * the DDL from its single source, a `dbTarget` declaration).
 */

import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import {
  DocMountLinkAliasSchema,
  type DocMountLinkAlias,
  type DocMountLinkAliasMatchedBy,
} from '@/lib/schemas/mount-index.types';
import { requireMountIndexDb } from '../backends/sqlite/mount-index-guard';
import {
  DOC_MOUNT_LINK_ALIASES_COLUMNS,
  DOC_MOUNT_LINK_ALIASES_INSERT_SQL,
  DOC_MOUNT_LINK_ALIASES_TABLE,
  ensureDocMountLinkAliasesTable,
} from '../backends/sqlite/doc-mount-link-aliases-ddl';
import { isReadOnlyHandle } from './mount-index-case-repair';

const LOG_CONTEXT = 'repositories.doc-mount-link-aliases';
const TABLE = DOC_MOUNT_LINK_ALIASES_TABLE;

/** One alias to write. `createdAt` defaults to now (restore passes the archived one). */
export interface NewDocMountLinkAlias {
  legacyFileId: string;
  linkId: string;
  matchedBy: DocMountLinkAliasMatchedBy;
  createdAt?: string;
}

export class DocMountLinkAliasesRepository {
  /**
   * The database this repository's table lives in — declared as the
   * `AbstractBaseRepository` family declares it, so the background-job write
   * partitioner's key set can be checked against every repository.
   */
  readonly dbTarget = 'mountIndex' as const;
  private tableInitialized = false;

  /**
   * The mount-index connection, with the table made on first use. Never on a
   * handle that must not be written (the job child's read-only connection):
   * there a missing table makes the read fail, and the caller's fallback
   * answers "no alias".
   */
  private db() {
    const db = requireMountIndexDb();
    if (!this.tableInitialized && !isReadOnlyHandle(db)) {
      ensureDocMountLinkAliasesTable(db);
      this.tableInitialized = true;
      logger.debug('Link alias table ensured', { context: LOG_CONTEXT, table: TABLE });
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
      const columns = new Set(
        (db.prepare(`PRAGMA table_info("${TABLE}")`).all() as Array<{ name: string }>).map(c => c.name),
      );
      const missing = DOC_MOUNT_LINK_ALIASES_COLUMNS.filter(c => !columns.has(c));
      logger.debug('Verified link alias table structure', { context: LOG_CONTEXT, ok: missing.length === 0 });
      return missing.length === 0 ? null : `${TABLE} in mount-index database is missing columns: ${missing.join(', ')}`;
    } catch (error) {
      return `${TABLE} in mount-index database: ${getErrorMessage(error)}`;
    }
  }

  /**
   * The link a retired `files.id` was re-addressed to, or null when it has no
   * alias (or the table cannot be read; the reason is logged). Whether that
   * link still exists is the caller's to check.
   */
  async findLinkIdByLegacyFileId(legacyFileId: string): Promise<string | null> {
    try {
      const row = this.db()
        .prepare(`SELECT "linkId" FROM "${TABLE}" WHERE "legacyFileId" = ?`)
        .get(legacyFileId) as { linkId: string } | undefined;
      logger.debug('Looked up a link alias', { context: LOG_CONTEXT, legacyFileId, found: !!row });
      return row?.linkId ?? null;
    } catch (error) {
      logger.warn('Link alias lookup failed; answering no alias', {
        context: LOG_CONTEXT,
        legacyFileId,
        error: getErrorMessage(error),
      });
      return null;
    }
  }

  /**
   * Every alias whose link exists now (an alias to a link that has gone names
   * nothing). A malformed row is skipped with a warning. Throws when the
   * tables cannot be read, so a caller never mistakes a failure for "none".
   */
  async findAllWithLiveLink(): Promise<DocMountLinkAlias[]> {
    const rows = this.db()
      .prepare(
        `SELECT a."legacyFileId", a."linkId", a."matchedBy", a."createdAt"
           FROM "${TABLE}" a JOIN "doc_mount_file_links" l ON l."id" = a."linkId"`,
      )
      .all() as Array<Record<string, unknown>>;
    const aliases: DocMountLinkAlias[] = [];
    let malformed = 0;
    for (const row of rows) {
      const parsed = DocMountLinkAliasSchema.safeParse(row);
      if (parsed.success) aliases.push(parsed.data);
      else malformed++;
    }
    if (malformed > 0) {
      // One bad row must not hide the rest: it is skipped (it answers nothing).
      logger.warn('Skipped malformed link aliases', { context: LOG_CONTEXT, malformed });
    }
    logger.debug('Read every link alias with a live link', { context: LOG_CONTEXT, count: aliases.length, malformed });
    return aliases;
  }

  /**
   * Write aliases, each `INSERT OR IGNORE` (an existing alias for the same
   * `legacyFileId` is kept), in one transaction. Returns how many were new.
   */
  async addAliases(aliases: readonly NewDocMountLinkAlias[]): Promise<number> {
    if (aliases.length === 0) return 0;
    const now = new Date().toISOString();
    const validated = aliases.map(alias =>
      DocMountLinkAliasSchema.parse({ ...alias, createdAt: alias.createdAt ?? now }),
    );
    const db = this.db();
    const insert = db.prepare(DOC_MOUNT_LINK_ALIASES_INSERT_SQL);
    const added = db.transaction(() =>
      validated.reduce(
        (sum, alias) => sum + insert.run(alias.legacyFileId, alias.linkId, alias.matchedBy, alias.createdAt).changes,
        0,
      ),
    )();
    logger.debug('Link aliases written', { context: LOG_CONTEXT, offered: aliases.length, added });
    return added;
  }
}
