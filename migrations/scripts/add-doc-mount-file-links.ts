/**
 * Migration: Split doc_mount_files into content + link rows
 *
 * Pre-refactor, every doc_mount_files row carried both content fingerprint
 * (sha256, fileSizeBytes, fileType, source) and link-level metadata
 * (mountPointId, relativePath, fileName, folderId, conversionStatus,
 * conversionError, plainTextLength, chunkCount, lastModified). That coupling
 * meant a single underlying file could only live at one (mountPointId,
 * relativePath); duplicating bytes was the only way to surface them
 * elsewhere.
 *
 * This migration introduces doc_mount_file_links — the join — and recasts
 * doc_mount_files as a content row. Existing rows split 1:1 (every file
 * becomes one content + one link); future writes dedup by sha256.
 * Per-link state (display name, folder, conversion + extraction lifecycle,
 * extracted text from doc_mount_blobs) moves to the link row so two
 * consumers can hold differing views of the same bytes. Chunks rekey from
 * fileId to linkId for the same reason — each link owns its own chunks
 * and embeddings.
 *
 * After this migration:
 *   - doc_mount_files: id, sha256, fileSizeBytes, fileType, source, ts (PK id, INDEX sha256)
 *   - doc_mount_file_links (NEW): id, fileId, mountPointId, relativePath, fileName, folderId,
 *       per-link blob metadata, conversion lifecycle, extraction lifecycle, chunkCount, lastModified, ts
 *   - doc_mount_documents: id, fileId UNIQUE, content, contentSha256, plainTextLength, ts
 *   - doc_mount_blobs: id, fileId UNIQUE, sha256, sizeBytes, storedMimeType, data, ts
 *   - doc_mount_chunks: id, linkId (was fileId), mountPointId, chunkIndex, content, tokenCount,
 *       headingContext, embedding, ts
 *
 * No dedup at migration time — existing duplicate sha rows stay as distinct
 * file rows (each with one link). The sha256 INDEX is not UNIQUE for the
 * same reason. Writers dedup going forward by checking `findBySha256`
 * before creating a file row.
 *
 * Atomic: the links, the three rebuilt tables and the rekeyed chunks are
 * written in one transaction, so a failure or a kill leaves the pre-split
 * mount index as it was and the next start runs the whole split again (#718).
 * A blob or document is paired with its file row by exact path, and the
 * split refuses to drop a table when a row of it would not be carried over.
 * A blob or document with no file row at its path in any case (4.3.x's
 * `doc_write_blob` and `.qtap` import wrote blobs that way) first gets the
 * file row 4.3's upload route would have made, so it is carried over with
 * a link like any other. Only a row whose pairing is ambiguous is refused.
 *
 * Migration ID: add-doc-mount-file-links-v1
 */

import Database, { Database as DatabaseType } from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import { reportProgress } from '../lib/progress';
import { getMountIndexDatabasePath } from '../../lib/paths';
import { applyJournalMode } from '@/lib/database/backends/sqlite/journal-mode';

const MIGRATION_ID = 'add-doc-mount-file-links-v1';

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
    // Foreign keys stay OFF during the migration. We rebuild three tables
    // back-to-back and need to drop/rename without FK refusal mid-flight.
    db.pragma('foreign_keys = OFF');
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

interface OldFileRow {
  id: string;
  mountPointId: string;
  relativePath: string;
  fileName: string;
  fileType: string;
  sha256: string;
  fileSizeBytes: number;
  lastModified: string;
  source: string | null;
  folderId: string | null;
  conversionStatus: string;
  conversionError: string | null;
  plainTextLength: number | null;
  chunkCount: number;
  createdAt: string;
  updatedAt: string;
}

interface OldBlobRow {
  id: string;
  mountPointId: string;
  relativePath: string;
  originalFileName: string | null;
  originalMimeType: string | null;
  description: string | null;
  descriptionUpdatedAt: string | null;
  extractedText: string | null;
  extractedTextSha256: string | null;
  extractionStatus: string | null;
  extractionError: string | null;
}

/** One pre-split content row (a blob or a document): where it sits. */
interface ContentKey {
  id: string;
  mountPointId: string;
  relativePath: string;
}

/** A content row no file row was paired with. */
interface UnmatchedContentRow extends ContentKey {
  /**
   * Unclaimed file rows whose path differs from this row's only by case: 0
   * when no file row is there at all (an orphan, which the split gives a
   * file row of its own), two or more when the pairing is ambiguous.
   */
  freeCandidates: number;
}

interface ContentOwners {
  /** content row id → the `doc_mount_files` row that mirrors it. */
  owners: Map<string, string>;
  /** Content rows no file row mirrors. */
  unmatched: UnmatchedContentRow[];
}

function readContentKeys(db: DatabaseType, table: 'doc_mount_blobs' | 'doc_mount_documents'): ContentKey[] {
  return db.prepare(`SELECT id, mountPointId, relativePath FROM "${table}"`).all() as ContentKey[];
}

/**
 * Pair each pre-split content row with its mirror `doc_mount_files` row.
 *
 * The pre-split unique indexes and lookups were case-sensitive, so two paths
 * that differ only by case are two files. The pairing is therefore by exact
 * path first; the earlier `LOWER(...) = LOWER(...)` join matched one blob to
 * both file rows and failed on the new table's primary key (#718). A content
 * row with no exact mirror takes a file row whose path differs only by case,
 * when exactly one is free; anything else is unmatched.
 */
export function assignContentRowsToFiles(
  files: ReadonlyArray<{ id: string; mountPointId: string; relativePath: string }>,
  contentRows: ReadonlyArray<ContentKey>,
): ContentOwners {
  const exactKey = (mp: string, rel: string) => `${mp}\u0000${rel}`;
  const looseKey = (mp: string, rel: string) => `${mp}\u0000${rel.toLowerCase()}`;

  const fileByExact = new Map<string, string>();
  const filesByLoose = new Map<string, string[]>();
  for (const file of files) {
    fileByExact.set(exactKey(file.mountPointId, file.relativePath), file.id);
    const key = looseKey(file.mountPointId, file.relativePath);
    const list = filesByLoose.get(key);
    if (list) list.push(file.id);
    else filesByLoose.set(key, [file.id]);
  }

  const owners = new Map<string, string>();
  const taken = new Set<string>();
  const pending: ContentKey[] = [];
  for (const row of contentRows) {
    const fileId = fileByExact.get(exactKey(row.mountPointId, row.relativePath));
    if (fileId && !taken.has(fileId)) {
      owners.set(row.id, fileId);
      taken.add(fileId);
    } else {
      pending.push(row);
    }
  }

  const unmatched: UnmatchedContentRow[] = [];
  for (const row of pending) {
    const free = (filesByLoose.get(looseKey(row.mountPointId, row.relativePath)) ?? []).filter(
      (id) => !taken.has(id),
    );
    if (free.length === 1) {
      owners.set(row.id, free[0]);
      taken.add(free[0]);
    } else {
      unmatched.push({ ...row, freeCandidates: free.length });
    }
  }
  return { owners, unmatched };
}

const INSERT_PRE_SPLIT_FILE_SQL =
  `INSERT INTO "doc_mount_files" (
     id, mountPointId, relativePath, fileName, fileType, sha256, fileSizeBytes,
     lastModified, source, folderId, conversionStatus, conversionError,
     plainTextLength, chunkCount, createdAt, updatedAt
   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'database', ?, ?, ?, ?, 0, ?, ?)`;

/** The file type 4.3's upload route gave a blob's mirror row (`detectBlobFileType`). */
function blobMirrorFileType(relativePath: string): 'pdf' | 'docx' | 'blob' {
  const ext = path.posix.extname(relativePath).toLowerCase();
  if (ext === '.pdf') return 'pdf';
  if (ext === '.docx') return 'docx';
  return 'blob';
}

/**
 * Give each orphaned content row (no file row at its path in any case) a
 * pre-split `doc_mount_files` row and pair it with that row. 4.3.x wrote
 * such rows as a normal state: `doc_write_blob` and the `.qtap` import
 * stored a blob without the mirror file row the upload route made, and the
 * split used to drop them. The new row is pushed onto `allFiles`, so step 2
 * gives it a link like any other. A row with an ambiguous pairing is left
 * unmatched for `refuseOnUnmatched`.
 *
 * The insert cannot hit the pre-split unique `(mountPointId, relativePath)`
 * index: an orphan has no file row at its exact path. A file row that is
 * there anyway was made a moment ago for the other content table's orphan
 * at the same path, and is shared, unless this table already claims it.
 *
 * Returns the number of file rows created.
 */
function adoptOrphanedContentRows(
  db: DatabaseType,
  table: 'doc_mount_blobs' | 'doc_mount_documents',
  contentOwners: ContentOwners,
  allFiles: OldFileRow[],
): number {
  const orphans = contentOwners.unmatched.filter((row) => row.freeCandidates === 0);
  if (orphans.length === 0) return 0;

  const findFileAtPath = db.prepare(
    `SELECT id FROM "doc_mount_files" WHERE mountPointId = ? AND relativePath = ?`
  );
  const insertFile = db.prepare(INSERT_PRE_SPLIT_FILE_SQL);
  const claimed = new Set(contentOwners.owners.values());

  let readMirror: (id: string) => OldFileRow | undefined;
  if (table === 'doc_mount_blobs') {
    const hasExtractedText = hasColumn(db, table, 'extractedText');
    const hasExtractionError = hasColumn(db, table, 'extractionError');
    const blobStmt = db.prepare(
      `SELECT mountPointId, relativePath, sha256, sizeBytes, createdAt, updatedAt,
              ${hasExtractedText ? 'extractedText' : 'NULL'} AS extractedText,
              ${hasExtractionError ? 'extractionError' : 'NULL'} AS extractionError
         FROM "doc_mount_blobs" WHERE id = ?`
    );
    readMirror = (id) => {
      const blob = blobStmt.get(id) as {
        mountPointId: string; relativePath: string; sha256: string; sizeBytes: number;
        createdAt: string; updatedAt: string; extractedText: string | null; extractionError: string | null;
      } | undefined;
      if (!blob) return undefined;
      const hasText = !!blob.extractedText;
      return {
        id: randomUUID(),
        mountPointId: blob.mountPointId,
        relativePath: blob.relativePath,
        fileName: path.posix.basename(blob.relativePath),
        fileType: blobMirrorFileType(blob.relativePath),
        sha256: blob.sha256,
        fileSizeBytes: blob.sizeBytes,
        lastModified: blob.updatedAt,
        source: 'database',
        folderId: null,
        conversionStatus: hasText ? 'converted' : 'skipped',
        conversionError: blob.extractionError ?? null,
        plainTextLength: hasText ? blob.extractedText!.length : null,
        chunkCount: 0,
        createdAt: blob.createdAt,
        updatedAt: blob.updatedAt,
      };
    };
  } else {
    const hasFolderId = hasColumn(db, table, 'folderId');
    const hasLastModified = hasColumn(db, table, 'lastModified');
    const documentStmt = db.prepare(
      `SELECT mountPointId, relativePath, fileName, fileType, contentSha256, plainTextLength,
              LENGTH(CAST(content AS BLOB)) AS byteLength,
              ${hasFolderId ? 'folderId' : 'NULL'} AS folderId,
              ${hasLastModified ? 'lastModified' : 'updatedAt'} AS lastModified,
              createdAt, updatedAt
         FROM "doc_mount_documents" WHERE id = ?`
    );
    readMirror = (id) => {
      const doc = documentStmt.get(id) as {
        mountPointId: string; relativePath: string; fileName: string; fileType: string;
        contentSha256: string; plainTextLength: number; byteLength: number; folderId: string | null;
        lastModified: string; createdAt: string; updatedAt: string;
      } | undefined;
      if (!doc) return undefined;
      // The mirror the 4.3.x `.qtap` import made for an imported document.
      return {
        id: randomUUID(),
        mountPointId: doc.mountPointId,
        relativePath: doc.relativePath,
        fileName: doc.fileName,
        fileType: doc.fileType,
        sha256: doc.contentSha256,
        fileSizeBytes: doc.byteLength,
        lastModified: doc.lastModified,
        source: 'database',
        folderId: doc.folderId,
        conversionStatus: 'converted',
        conversionError: null,
        plainTextLength: doc.plainTextLength,
        chunkCount: 0,
        createdAt: doc.createdAt,
        updatedAt: doc.updatedAt,
      };
    };
  }

  let created = 0;
  const adopted = new Set<string>();
  for (const orphan of orphans) {
    const existing = findFileAtPath.get(orphan.mountPointId, orphan.relativePath) as { id: string } | undefined;
    if (existing) {
      if (claimed.has(existing.id)) continue;
      logger.debug('Pairing an orphaned content row with the file row made for its path', {
        context: `migration.${MIGRATION_ID}`,
        table,
        contentId: orphan.id,
        fileId: existing.id,
        mountPointId: orphan.mountPointId,
        relativePath: orphan.relativePath,
      });
      contentOwners.owners.set(orphan.id, existing.id);
      claimed.add(existing.id);
      adopted.add(orphan.id);
      continue;
    }

    const mirror = readMirror(orphan.id);
    if (!mirror) continue;
    insertFile.run(
      mirror.id, mirror.mountPointId, mirror.relativePath, mirror.fileName, mirror.fileType,
      mirror.sha256, mirror.fileSizeBytes, mirror.lastModified, mirror.folderId,
      mirror.conversionStatus, mirror.conversionError, mirror.plainTextLength,
      mirror.createdAt, mirror.updatedAt,
    );
    allFiles.push(mirror);
    contentOwners.owners.set(orphan.id, mirror.id);
    claimed.add(mirror.id);
    adopted.add(orphan.id);
    created += 1;
    logger.debug('Created a file row for a content row that had none', {
      context: `migration.${MIGRATION_ID}`,
      table,
      contentId: orphan.id,
      fileId: mirror.id,
      mountPointId: mirror.mountPointId,
      relativePath: mirror.relativePath,
      fileType: mirror.fileType,
      conversionStatus: mirror.conversionStatus,
    });
  }

  contentOwners.unmatched = contentOwners.unmatched.filter((row) => !adopted.has(row.id));
  return created;
}

/**
 * A content row with no file row would be left out of the rebuilt table and
 * destroyed by the drop. Orphans have been given file rows by now
 * (`adoptOrphanedContentRows`), so what reaches this is a row whose pairing
 * is ambiguous: more than one file row whose path differs from its only by
 * case. Stop before anything is dropped; the transaction rolls back and the
 * mount index is left as it was.
 */
function refuseOnUnmatched(table: string, owners: ContentOwners | null): void {
  if (!owners || owners.unmatched.length === 0) return;
  const sample = owners.unmatched
    .slice(0, 5)
    .map((row) => `${row.mountPointId}:${row.relativePath}`)
    .join('; ');
  throw new Error(
    `${owners.unmatched.length} row(s) of ${table} have no doc_mount_files row and would be lost ` +
    `by the split (${sample}). Nothing was changed.`
  );
}

/** The rebuilt table must hold every row of the one it replaces. */
function refuseOnShortCopy(db: DatabaseType, table: string, copied: number): void {
  const source = (db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get() as { n: number }).n;
  if (copied !== source) {
    throw new Error(
      `Copied ${copied} of ${source} row(s) of ${table}; refusing to drop the original. Nothing was changed.`
    );
  }
}

/** Rebuild `doc_mount_chunks` keyed by link instead of by file. Returns the rows carried over. */
function rebuildChunksByLink(db: DatabaseType): number {
  db.exec(`DROP TABLE IF EXISTS "doc_mount_chunks_new"`);
  db.exec(`
    CREATE TABLE "doc_mount_chunks_new" (
      "id" TEXT PRIMARY KEY,
      "linkId" TEXT NOT NULL,
      "mountPointId" TEXT NOT NULL,
      "chunkIndex" INTEGER NOT NULL,
      "content" TEXT NOT NULL,
      "tokenCount" INTEGER NOT NULL,
      "headingContext" TEXT,
      "embedding" BLOB,
      "createdAt" TEXT NOT NULL,
      "updatedAt" TEXT NOT NULL,
      FOREIGN KEY ("linkId") REFERENCES "doc_mount_file_links" ("id") ON DELETE CASCADE
    )
  `);

  // Insert by joining each chunk to its file's new link row.
  // (file_id, link_id) is 1:1 at migration time so this is safe.
  const chunksRes = db.prepare(
    `INSERT INTO "doc_mount_chunks_new" (
      id, linkId, mountPointId, chunkIndex, content, tokenCount,
      headingContext, embedding, createdAt, updatedAt
    )
    SELECT c.id, l.id, c.mountPointId, c.chunkIndex, c.content, c.tokenCount,
           c.headingContext, c.embedding, c.createdAt, c.updatedAt
    FROM "doc_mount_chunks" c
    JOIN "doc_mount_file_links" l ON l.fileId = c.fileId`
  ).run();

  db.exec(`DROP TABLE "doc_mount_chunks"`);
  db.exec(`ALTER TABLE "doc_mount_chunks_new" RENAME TO "doc_mount_chunks"`);
  db.exec(
    `CREATE INDEX IF NOT EXISTS "idx_doc_mount_chunks_linkId" ` +
    `ON "doc_mount_chunks" ("linkId")`
  );
  db.exec(
    `CREATE INDEX IF NOT EXISTS "idx_doc_mount_chunks_mp" ` +
    `ON "doc_mount_chunks" ("mountPointId")`
  );
  return chunksRes.changes;
}

export const addDocMountFileLinksMigration: Migration = {
  id: MIGRATION_ID,
  description:
    'Split doc_mount_files into content + link rows so a single file can be hard-linked from multiple mount points; rekey doc_mount_chunks to linkId and make doc_mount_documents / doc_mount_blobs content-addressable',
  // First shipped in 4.4.0 (the label used to say 4.5.0).
  introducedInVersion: '4.4.0',
  dependsOn: [],

  async shouldRun(): Promise<boolean> {
    const dbPath = getMountIndexDatabasePath();
    if (!fs.existsSync(dbPath)) return false;
    const db = openMountIndexDb();
    if (!db) return false;
    try {
      if (!tableExists(db, 'doc_mount_files')) return false;
      // Pre-refactor schema carries mountPointId on doc_mount_files; post-
      // refactor schema does not. We only need to run if the old column is
      // still there. Likewise we re-run if the chunks table still keys by
      // fileId (a partially completed migration).
      const filesHasMountPointId = hasColumn(db, 'doc_mount_files', 'mountPointId');
      const chunksHasFileId = tableExists(db, 'doc_mount_chunks')
        && hasColumn(db, 'doc_mount_chunks', 'fileId');
      return filesHasMountPointId || chunksHasFileId;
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

    let linksCreated = 0;
    let linksReused = 0;
    let chunksRekeyed = 0;
    let documentsRekeyed = 0;
    let blobsRekeyed = 0;
    let filesCreated = 0;

    try {
      // ============================================================================
      // Step 1: Create doc_mount_file_links (link/join table) if absent
      // ============================================================================
      db.exec(`
        CREATE TABLE IF NOT EXISTS "doc_mount_file_links" (
          "id" TEXT PRIMARY KEY,
          "fileId" TEXT NOT NULL,
          "mountPointId" TEXT NOT NULL,
          "relativePath" TEXT NOT NULL,
          "fileName" TEXT NOT NULL,
          "folderId" TEXT,
          "originalFileName" TEXT,
          "originalMimeType" TEXT,
          "description" TEXT NOT NULL DEFAULT '',
          "descriptionUpdatedAt" TEXT,
          "conversionStatus" TEXT NOT NULL DEFAULT 'pending',
          "conversionError" TEXT,
          "plainTextLength" INTEGER,
          "extractedText" TEXT,
          "extractedTextSha256" TEXT,
          "extractionStatus" TEXT NOT NULL DEFAULT 'none',
          "extractionError" TEXT,
          "chunkCount" INTEGER NOT NULL DEFAULT 0,
          "lastModified" TEXT NOT NULL,
          "createdAt" TEXT NOT NULL,
          "updatedAt" TEXT NOT NULL,
          FOREIGN KEY ("fileId") REFERENCES "doc_mount_files" ("id") ON DELETE CASCADE,
          FOREIGN KEY ("mountPointId") REFERENCES "doc_mount_points" ("id") ON DELETE CASCADE
        )
      `);
      db.exec(
        `CREATE UNIQUE INDEX IF NOT EXISTS "idx_doc_mount_file_links_mp_path" ` +
        `ON "doc_mount_file_links" ("mountPointId", "relativePath")`
      );
      db.exec(
        `CREATE INDEX IF NOT EXISTS "idx_doc_mount_file_links_fileId" ` +
        `ON "doc_mount_file_links" ("fileId")`
      );
      db.exec(
        `CREATE INDEX IF NOT EXISTS "idx_doc_mount_file_links_mountPointId" ` +
        `ON "doc_mount_file_links" ("mountPointId")`
      );

      // ============================================================================
      // Steps 2-6 run in one transaction (#718). Each used to commit on its
      // own, so a failure or a kill after step 2 left links behind that the
      // next run inserted again, and every later start failed on the unique
      // (mountPointId, relativePath) index. SQLite DDL is transactional, and
      // foreign keys are already off outside the transaction.
      // ============================================================================
      const filesHasMountPointId = hasColumn(db, 'doc_mount_files', 'mountPointId');

      if (filesHasMountPointId) {
        const splitTx = db.transaction(() => {
        const allFiles = db.prepare(
          `SELECT id, mountPointId, relativePath, fileName, fileType, sha256,
                  fileSizeBytes, lastModified, source, folderId,
                  conversionStatus, conversionError, plainTextLength, chunkCount,
                  createdAt, updatedAt
           FROM "doc_mount_files"`
        ).all() as OldFileRow[];

        // Which file row each pre-split blob and document belongs to. Worked
        // out once, here, so the link metadata (step 2) and the rebuilt
        // tables (steps 4 and 5) cannot disagree.
        const blobsPreSplit = tableExists(db, 'doc_mount_blobs') && hasColumn(db, 'doc_mount_blobs', 'mountPointId');
        const documentsPreSplit = tableExists(db, 'doc_mount_documents')
          && hasColumn(db, 'doc_mount_documents', 'mountPointId');
        const blobOwners = blobsPreSplit
          ? assignContentRowsToFiles(allFiles, readContentKeys(db, 'doc_mount_blobs'))
          : null;
        const documentOwners = documentsPreSplit
          ? assignContentRowsToFiles(allFiles, readContentKeys(db, 'doc_mount_documents'))
          : null;
        // A blob or document with no file row at all gets the one 4.3.x
        // would have made; documents first, so a blob at the same path
        // shares the document's row.
        if (documentOwners) {
          filesCreated += adoptOrphanedContentRows(db, 'doc_mount_documents', documentOwners, allFiles);
        }
        if (blobOwners) {
          filesCreated += adoptOrphanedContentRows(db, 'doc_mount_blobs', blobOwners, allFiles);
        }
        refuseOnUnmatched('doc_mount_blobs', blobOwners);
        refuseOnUnmatched('doc_mount_documents', documentOwners);
        const totalFiles = allFiles.length;

        const blobIdByFileId = new Map<string, string>();
        if (blobOwners) {
          for (const [blobId, fileId] of blobOwners.owners) blobIdByFileId.set(fileId, blobId);
        }

        // ============================================================================
        // Step 2: Populate links from existing doc_mount_files (joining blobs)
        // ============================================================================
        // Detect which optional blob columns exist (in-repo migrations may
        // have added some/all of these in pre-existing instances).
        const blobHasExtracted = blobsPreSplit && hasColumn(db, 'doc_mount_blobs', 'extractedText');

        // The blob is looked up for every file row that has one, whatever its
        // fileType (#728): an uploaded PDF or DOCX has fileType 'pdf' / 'docx'
        // on its file row and keeps its caption and extracted text on its blob.
        const findBlobStmt = blobsPreSplit
          ? db.prepare(
              blobHasExtracted
                ? `SELECT id, mountPointId, relativePath, originalFileName, originalMimeType,
                          description, descriptionUpdatedAt,
                          extractedText, extractedTextSha256, extractionStatus, extractionError
                   FROM "doc_mount_blobs" WHERE id = ?`
                : `SELECT id, mountPointId, relativePath, originalFileName, originalMimeType,
                          description, descriptionUpdatedAt
                   FROM "doc_mount_blobs" WHERE id = ?`
            )
          : null;

        // A link left by an interrupted run of an earlier build is kept, not
        // inserted again.
        const findLinkStmt = db.prepare(
          `SELECT id, description, extractedText FROM "doc_mount_file_links"
            WHERE mountPointId = ? AND relativePath = ?`
        );
        const fillLinkBlobFactsStmt = db.prepare(
          `UPDATE "doc_mount_file_links"
              SET originalFileName = ?, originalMimeType = ?, description = ?, descriptionUpdatedAt = ?,
                  extractedText = ?, extractedTextSha256 = ?, extractionStatus = ?, extractionError = ?
            WHERE id = ?`
        );

        const insertLinkStmt = db.prepare(
          `INSERT INTO "doc_mount_file_links" (
            id, fileId, mountPointId, relativePath, fileName, folderId,
            originalFileName, originalMimeType,
            description, descriptionUpdatedAt,
            conversionStatus, conversionError, plainTextLength,
            extractedText, extractedTextSha256, extractionStatus, extractionError,
            chunkCount, lastModified, createdAt, updatedAt
          ) VALUES (
            ?, ?, ?, ?, ?, ?,
            ?, ?,
            ?, ?,
            ?, ?, ?,
            ?, ?, ?, ?,
            ?, ?, ?, ?
          )`
        );

        let i = 0;
        for (const row of allFiles) {
          let blob: OldBlobRow | undefined;
          const blobId = blobIdByFileId.get(row.id);
          if (findBlobStmt && blobId) {
            blob = findBlobStmt.get(blobId) as OldBlobRow | undefined;
          }

          const existingLink = findLinkStmt.get(row.mountPointId, row.relativePath) as
            | { id: string; description: string | null; extractedText: string | null }
            | undefined;
          if (existingLink) {
            linksReused += 1;
            if (blob && !existingLink.description && existingLink.extractedText === null) {
              fillLinkBlobFactsStmt.run(
                blob.originalFileName ?? null,
                blob.originalMimeType ?? null,
                blob.description ?? '',
                blob.descriptionUpdatedAt ?? null,
                blob.extractedText ?? null,
                blob.extractedTextSha256 ?? null,
                blob.extractionStatus ?? 'none',
                blob.extractionError ?? null,
                existingLink.id
              );
            }
          } else {
            insertLinkStmt.run(
              randomUUID(),
              row.id,
              row.mountPointId,
              row.relativePath,
              row.fileName,
              row.folderId,
              blob?.originalFileName ?? null,
              blob?.originalMimeType ?? null,
              blob?.description ?? '',
              blob?.descriptionUpdatedAt ?? null,
              row.conversionStatus,
              row.conversionError,
              row.plainTextLength,
              blob?.extractedText ?? null,
              blob?.extractedTextSha256 ?? null,
              blob?.extractionStatus ?? 'none',
              blob?.extractionError ?? null,
              row.chunkCount,
              row.lastModified,
              row.createdAt,
              row.updatedAt
            );
            linksCreated += 1;
          }

          i += 1;
          if (i % 100 === 0) {
            reportProgress(i, totalFiles, 'files');
          }
        }
        reportProgress(totalFiles, totalFiles, 'files');

        // ============================================================================
        // Step 3: Rebuild doc_mount_chunks with linkId instead of fileId
        // ============================================================================
        if (tableExists(db, 'doc_mount_chunks') && hasColumn(db, 'doc_mount_chunks', 'fileId')) {
          chunksRekeyed = rebuildChunksByLink(db);
        }

        // ============================================================================
        // Step 4: Rebuild doc_mount_documents content-addressable (drop mountPointId etc.)
        // ============================================================================
        if (documentOwners) {
          db.exec(`DROP TABLE IF EXISTS "doc_mount_documents_new"`);
          db.exec(`
            CREATE TABLE "doc_mount_documents_new" (
              "id" TEXT PRIMARY KEY,
              "fileId" TEXT NOT NULL,
              "content" TEXT NOT NULL,
              "contentSha256" TEXT NOT NULL,
              "plainTextLength" INTEGER NOT NULL,
              "createdAt" TEXT NOT NULL,
              "updatedAt" TEXT NOT NULL,
              FOREIGN KEY ("fileId") REFERENCES "doc_mount_files" ("id") ON DELETE CASCADE
            )
          `);
          const copyDocument = db.prepare(
            `INSERT INTO "doc_mount_documents_new" (
              id, fileId, content, contentSha256, plainTextLength, createdAt, updatedAt
            )
            SELECT d.id, ?, d.content, d.contentSha256, d.plainTextLength, d.createdAt, d.updatedAt
            FROM "doc_mount_documents" d WHERE d.id = ?`
          );
          for (const [documentId, fileId] of documentOwners.owners) {
            documentsRekeyed += copyDocument.run(fileId, documentId).changes;
          }
          refuseOnShortCopy(db, 'doc_mount_documents', documentsRekeyed);

          db.exec(`DROP TABLE "doc_mount_documents"`);
          db.exec(`ALTER TABLE "doc_mount_documents_new" RENAME TO "doc_mount_documents"`);
          db.exec(
            `CREATE UNIQUE INDEX IF NOT EXISTS "idx_doc_mount_documents_fileId" ` +
            `ON "doc_mount_documents" ("fileId")`
          );
        }

        // ============================================================================
        // Step 5: Rebuild doc_mount_blobs content-addressable (drop link-level columns)
        // ============================================================================
        if (blobOwners) {
          db.exec(`DROP TABLE IF EXISTS "doc_mount_blobs_new"`);
          db.exec(`
            CREATE TABLE "doc_mount_blobs_new" (
              "id" TEXT PRIMARY KEY,
              "fileId" TEXT NOT NULL,
              "sha256" TEXT NOT NULL,
              "sizeBytes" INTEGER NOT NULL,
              "storedMimeType" TEXT NOT NULL,
              "data" BLOB NOT NULL,
              "createdAt" TEXT NOT NULL,
              "updatedAt" TEXT NOT NULL,
              FOREIGN KEY ("fileId") REFERENCES "doc_mount_files" ("id") ON DELETE CASCADE
            )
          `);
          // Copied inside SQLite, one row a statement, so the bytes never
          // pass through JS.
          const copyBlob = db.prepare(
            `INSERT INTO "doc_mount_blobs_new" (
              id, fileId, sha256, sizeBytes, storedMimeType, data, createdAt, updatedAt
            )
            SELECT b.id, ?, b.sha256, b.sizeBytes, b.storedMimeType, b.data, b.createdAt, b.updatedAt
            FROM "doc_mount_blobs" b WHERE b.id = ?`
          );
          for (const [blobId, fileId] of blobOwners.owners) {
            blobsRekeyed += copyBlob.run(fileId, blobId).changes;
          }
          refuseOnShortCopy(db, 'doc_mount_blobs', blobsRekeyed);

          db.exec(`DROP TABLE "doc_mount_blobs"`);
          db.exec(`ALTER TABLE "doc_mount_blobs_new" RENAME TO "doc_mount_blobs"`);
          db.exec(
            `CREATE UNIQUE INDEX IF NOT EXISTS "idx_doc_mount_blobs_fileId" ` +
            `ON "doc_mount_blobs" ("fileId")`
          );
        }

        // ============================================================================
        // Step 6: Rebuild doc_mount_files with content-only columns
        // ============================================================================
        db.exec(`DROP TABLE IF EXISTS "doc_mount_files_new"`);
        db.exec(`
          CREATE TABLE "doc_mount_files_new" (
            "id" TEXT PRIMARY KEY,
            "sha256" TEXT NOT NULL,
            "fileSizeBytes" INTEGER NOT NULL,
            "fileType" TEXT NOT NULL,
            "source" TEXT NOT NULL DEFAULT 'filesystem',
            "createdAt" TEXT NOT NULL,
            "updatedAt" TEXT NOT NULL
          )
        `);
        db.exec(
          `INSERT INTO "doc_mount_files_new" (id, sha256, fileSizeBytes, fileType, source, createdAt, updatedAt)
           SELECT id, sha256, fileSizeBytes, fileType,
                  COALESCE(source, 'filesystem'),
                  createdAt, updatedAt
           FROM "doc_mount_files"`
        );
        db.exec(`DROP TABLE "doc_mount_files"`);
        db.exec(`ALTER TABLE "doc_mount_files_new" RENAME TO "doc_mount_files"`);
        db.exec(
          `CREATE INDEX IF NOT EXISTS "idx_doc_mount_files_sha256" ` +
          `ON "doc_mount_files" ("sha256")`
        );
        });
        splitTx();
      } else if (tableExists(db, 'doc_mount_chunks') && hasColumn(db, 'doc_mount_chunks', 'fileId')) {
        // Files table already migrated, but chunks were left half-done by an
        // earlier interrupted run. This branch finishes that work.
        const linkCount = (db.prepare('SELECT COUNT(*) AS n FROM "doc_mount_file_links"').get() as { n: number }).n;
        if (linkCount > 0) {
          chunksRekeyed = db.transaction(() => rebuildChunksByLink(db))();
        }
      }

      const message =
        `Created ${linksCreated} link row(s)${linksReused > 0 ? `, kept ${linksReused} from an earlier run` : ''}; ` +
        `rekeyed ${chunksRekeyed} chunk(s), ${documentsRekeyed} document(s), ${blobsRekeyed} blob(s)` +
        (filesCreated > 0 ? `; made ${filesCreated} file row(s) for content that had none` : '');
      logger.info(message, {
        context: `migration.${MIGRATION_ID}`,
        filesCreated,
        linksCreated,
        linksReused,
        chunksRekeyed,
        documentsRekeyed,
        blobsRekeyed,
      });

      return {
        id: MIGRATION_ID,
        success: true,
        itemsAffected: linksCreated + chunksRekeyed + documentsRekeyed + blobsRekeyed,
        message,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('add-doc-mount-file-links migration aborted', {
        context: `migration.${MIGRATION_ID}`,
        error: errorMessage,
      });
      return {
        id: MIGRATION_ID,
        success: false,
        itemsAffected: 0,
        message: 'add-doc-mount-file-links migration aborted',
        error: errorMessage,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    } finally {
      try { db.close(); } catch { /* ignore */ }
    }
  },
};
