/**
 * Migration: per-document policy flags on doc_mount_file_links
 *
 * Adds three positive-sense policy columns to the link row and backfills them
 * from each markdown document's frontmatter:
 *
 *   allowEmbed          (frontmatter `embed`)          — embed for retrieval
 *   allowCharacterRead  (frontmatter `character_read`) — visible to characters
 *   allowCharacterWrite (frontmatter `character_write`)— mutable by characters
 *
 * Each defaults to `1` (permissive, matching the frontmatter default). Only a
 * markdown document whose frontmatter explicitly says `false` (quoted or bare)
 * flips a column to `0`. Non-markdown links keep the permissive defaults — they
 * carry no frontmatter.
 *
 * Backfill is required (committed decision): a document its author already
 * closed in frontmatter must be shielded the instant the release lands, not
 * on its next reindex. For every markdown link that still has a flag open we
 * read the current bytes (the file on disk for filesystem mounts;
 * `doc_mount_documents.content` for database-backed mounts), parse the
 * policy, and close whatever the frontmatter closes. When a document resolves
 * to `embed:false` we also NULL its chunks' embeddings so an already-indexed
 * document is stripped of its vectors on upgrade.
 *
 * The backfill only ever closes a flag, never opens one, the same rule the
 * scanner follows for an unchanged file. That makes it safe to run against a
 * database whose columns already exist and already carry decisions (a path
 * that closes a file, a caller's explicit choice), which is what lets the
 * ledger, not the columns, say whether this migration is done:
 *
 *   - a run cut off after the columns were added but before the backfill
 *     finished used to read as done at the next start (#738);
 *   - a database whose columns were added by another migration's schema
 *     alignment never got the backfill at all (#713).
 *
 * Both now run the backfill, once, the next time they start.
 *
 * Migration ID: add-doc-mount-file-policy-flags-v1
 */

import Database, { Database as DatabaseType } from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import { reportProgress } from '../lib/progress';
import { getMountIndexDatabasePath } from '../../lib/paths';
import { policyFromContent } from '../../lib/doc-edit/document-policy';
import { applyJournalMode } from '@/lib/database/backends/sqlite/journal-mode';

const MIGRATION_ID = 'add-doc-mount-file-policy-flags-v1';

const POLICY_COLUMNS: Array<{ name: string; definition: string }> = [
  { name: 'allowEmbed',          definition: `"allowEmbed" INTEGER NOT NULL DEFAULT 1` },
  { name: 'allowCharacterRead',  definition: `"allowCharacterRead" INTEGER NOT NULL DEFAULT 1` },
  { name: 'allowCharacterWrite', definition: `"allowCharacterWrite" INTEGER NOT NULL DEFAULT 1` },
];

function openMountIndexDb(): DatabaseType | null {
  const dbPath = getMountIndexDatabasePath();
  if (!fs.existsSync(path.dirname(dbPath))) return null;
  if (!fs.existsSync(dbPath)) return null;
  const db = new Database(dbPath, { fileMustExist: true });
  try {
    const pepper = process.env.ENCRYPTION_MASTER_PEPPER;
    if (pepper) {
      const keyHex = Buffer.from(pepper, 'base64').toString('hex');
      db.pragma(`key = "x'${keyHex}'"`);
    }
    applyJournalMode(db);
    db.pragma('busy_timeout = 5000');
    return db;
  } catch (error) {
    try { db.close(); } catch { /* ignore */ }
    throw error;
  }
}

function tableExists(db: DatabaseType, name: string): boolean {
  const row = db.prepare(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`
  ).get(name) as { name: string } | undefined;
  return row !== undefined;
}

function hasColumn(db: DatabaseType, table: string, column: string): boolean {
  const cols = db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>;
  return cols.some(c => c.name === column);
}

interface MarkdownLinkRow {
  id: string;
  fileId: string;
  mountPointId: string;
  relativePath: string;
  source: string;
  allowEmbed: number;
  allowCharacterRead: number;
  allowCharacterWrite: number;
}

export const addDocMountFilePolicyFlagsMigration: Migration = {
  id: MIGRATION_ID,
  description:
    'Add allowEmbed / allowCharacterRead / allowCharacterWrite to doc_mount_file_links and backfill them from markdown frontmatter; NULL embeddings for embed:false documents',
  introducedInVersion: '4.7.0',
  dependsOn: ['add-doc-mount-file-links-v1'],

  async shouldRun(): Promise<boolean> {
    const dbPath = getMountIndexDatabasePath();
    if (!fs.existsSync(dbPath)) return false;
    const db = openMountIndexDb();
    if (!db) return false;
    try {
      // The ledger says when this is done, not the columns: they can exist
      // with the backfill unfinished, or never started (see the header). The
      // runner asks only while the migration is unrecorded, and the backfill
      // only ever closes flags, so running it against columns that already
      // exist is safe.
      return tableExists(db, 'doc_mount_file_links');
    } finally {
      try { db.close(); } catch { /* ignore */ }
    }
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    const db = openMountIndexDb();
    if (!db) {
      return {
        id: MIGRATION_ID,
        success: true,
        itemsAffected: 0,
        message: 'No mount-index database present; nothing to migrate',
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    }

    let columnsAdded = 0;
    let documentsScanned = 0;
    let documentsProtected = 0;
    let documentsDeEmbedded = 0;

    try {
      // ----------------------------------------------------------------------
      // Step 1: add the three policy columns (idempotent).
      // ----------------------------------------------------------------------
      for (const col of POLICY_COLUMNS) {
        if (!hasColumn(db, 'doc_mount_file_links', col.name)) {
          db.exec(`ALTER TABLE "doc_mount_file_links" ADD COLUMN ${col.definition}`);
          columnsAdded += 1;
        }
      }

      // ----------------------------------------------------------------------
      // Step 2: backfill from markdown frontmatter.
      // ----------------------------------------------------------------------
      // The mount index's tables are created on first access by their
      // repositories, after the migrations, so any of these may be absent:
      // no files table means no markdown to read; no documents, points or
      // chunks table means that step has nothing to read or clear.
      const hasFiles = tableExists(db, 'doc_mount_files');
      const hasPoints = tableExists(db, 'doc_mount_points');
      const hasDocuments = tableExists(db, 'doc_mount_documents');
      const hasChunks = tableExists(db, 'doc_mount_chunks');
      logger.debug('Policy backfill tables present', {
        context: `migration.${MIGRATION_ID}`,
        hasFiles, hasPoints, hasDocuments, hasChunks,
      });
      const markdownLinks = !hasFiles ? [] : db.prepare(
        `SELECT l.id AS id, l.fileId AS fileId, l.mountPointId AS mountPointId,
                l.relativePath AS relativePath, f.source AS source,
                l.allowEmbed AS allowEmbed, l.allowCharacterRead AS allowCharacterRead,
                l.allowCharacterWrite AS allowCharacterWrite
         FROM doc_mount_file_links l
         JOIN doc_mount_files f ON f.id = l.fileId
         WHERE f.fileType = 'markdown'
           AND (l.allowEmbed != 0 OR l.allowCharacterRead != 0 OR l.allowCharacterWrite != 0)`
      ).all() as MarkdownLinkRow[];

      const total = markdownLinks.length;

      const basePathByMount = new Map<string, string | null>();
      const basePathStmt = hasPoints ? db.prepare(`SELECT basePath FROM doc_mount_points WHERE id = ?`) : null;
      const docContentStmt = hasDocuments ? db.prepare(`SELECT content FROM doc_mount_documents WHERE fileId = ?`) : null;
      const updatePolicyStmt = db.prepare(
        `UPDATE doc_mount_file_links
           SET allowEmbed = ?, allowCharacterRead = ?, allowCharacterWrite = ?, updatedAt = ?
         WHERE id = ?`
      );
      const nullEmbeddingsStmt = hasChunks ? db.prepare(
        `UPDATE doc_mount_chunks SET embedding = NULL WHERE linkId = ? AND embedding IS NOT NULL`
      ) : null;

      const resolveBasePath = (mountPointId: string): string | null => {
        if (basePathByMount.has(mountPointId)) return basePathByMount.get(mountPointId) ?? null;
        const row = basePathStmt?.get(mountPointId) as { basePath: string | null } | undefined;
        const basePath = row?.basePath ?? null;
        basePathByMount.set(mountPointId, basePath);
        return basePath;
      };

      const readContent = (link: MarkdownLinkRow): string | null => {
        if (link.source === 'database') {
          const row = docContentStmt?.get(link.fileId) as { content: string } | undefined;
          return row?.content ?? null;
        }
        // filesystem / obsidian: bytes live on disk under the mount's basePath.
        const basePath = resolveBasePath(link.mountPointId);
        if (!basePath) return null;
        try {
          return fs.readFileSync(path.join(basePath, link.relativePath), 'utf-8');
        } catch {
          return null; // missing/unreadable file → leave permissive defaults
        }
      };

      for (let i = 0; i < markdownLinks.length; i++) {
        const link = markdownLinks[i];
        documentsScanned += 1;

        const content = readContent(link);
        if (content !== null) {
          const policy = policyFromContent(content);
          // Close what the frontmatter closes; leave a flag that is already
          // closed alone, whatever the frontmatter says.
          const allowEmbed = link.allowEmbed !== 0 && policy.embed ? 1 : 0;
          const allowCharacterRead = link.allowCharacterRead !== 0 && policy.characterRead ? 1 : 0;
          const allowCharacterWrite = link.allowCharacterWrite !== 0 && policy.characterWrite ? 1 : 0;
          const closesSomething =
            allowEmbed !== (link.allowEmbed !== 0 ? 1 : 0) ||
            allowCharacterRead !== (link.allowCharacterRead !== 0 ? 1 : 0) ||
            allowCharacterWrite !== (link.allowCharacterWrite !== 0 ? 1 : 0);
          // The flags and the vectors they retire change together, so a run
          // cut off here never leaves a document closed to embedding with
          // its vectors still in place.
          db.transaction(() => {
            if (closesSomething) {
              updatePolicyStmt.run(allowEmbed, allowCharacterRead, allowCharacterWrite, new Date().toISOString(), link.id);
              documentsProtected += 1;
            }
            if (!policy.embed && nullEmbeddingsStmt) {
              const res = nullEmbeddingsStmt.run(link.id);
              if (res.changes > 0) documentsDeEmbedded += 1;
            }
          })();
        }

        // Throttled progress; safe to call every iteration.
        reportProgress(i + 1, total, 'documents');
      }

      const message =
        `Added ${columnsAdded} policy column(s); ` +
        `scanned ${documentsScanned} markdown document(s), ` +
        `protected ${documentsProtected}, de-embedded ${documentsDeEmbedded}`;
      logger.info(message, {
        context: `migration.${MIGRATION_ID}`,
        columnsAdded,
        documentsScanned,
        documentsProtected,
        documentsDeEmbedded,
      });

      return {
        id: MIGRATION_ID,
        success: true,
        itemsAffected: documentsProtected,
        message,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('add-doc-mount-file-policy-flags migration aborted', {
        context: `migration.${MIGRATION_ID}`,
        error: errorMessage,
      });
      return {
        id: MIGRATION_ID,
        success: false,
        itemsAffected: documentsProtected,
        message: 'add-doc-mount-file-policy-flags migration aborted',
        error: errorMessage,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    } finally {
      try { db.close(); } catch { /* ignore */ }
    }
  },
};
