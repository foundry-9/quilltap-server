/**
 * Migration: Convert Project File Storage to Per-Project Document Stores
 *
 * Stage 1 of consolidating all project file storage onto the Scriptorium
 * document-store pipeline. For every project that still has an on-disk
 * `<files>/{projectId}/...` directory, this migration:
 *
 *   1. Creates a database-backed DocMountPoint named `Project Files: <name>`
 *      in the mount-index DB (storeType='documents', mountType='database').
 *   2. Walks the project directory and imports every file:
 *        - Text (.md/.markdown/.txt/.json/.jsonl/.ndjson)
 *            → doc_mount_documents + doc_mount_files mirror (source='database')
 *        - PDF/DOCX → doc_mount_blobs with extracted text + doc_mount_files
 *            mirror (fileType='pdf'/'docx', source='database')
 *        - Everything else (images, arbitrary binaries)
 *            → doc_mount_blobs (no extracted text) + doc_mount_files mirror
 *            (fileType='blob', conversionStatus='skipped')
 *      Folder hierarchy is mirrored into doc_mount_folders so the Scriptorium
 *      tree view renders the same shape the user had on disk.
 *   3. Links the project to the new mount point via project_doc_mount_links.
 *   4. Renames the original `<files>/{projectId}` directory to
 *      `<files>/{projectId}_doc_store_archive` as a safety net.
 *
 * Chunking and embedding are deferred: once the migration finishes, the user
 * (or an automated rescan) can hit "scan" on the new mount point to chunk and
 * embed text documents and extract text from any PDFs/DOCX that failed here.
 *
 * Legacy FileEntry and Folder rows in the main DB are deliberately left in
 * place in this stage; Stage 2 will rewire the file APIs and clean them up.
 *
 * Idempotent per-project: a project is considered migrated when its
 * `_doc_store_archive` sibling directory already exists, so re-running the
 * migration is a no-op for projects already handled.
 *
 * Each project's store is built in one transaction on the mount index and
 * committed before the directory is touched. A run cut off between the two
 * finds the project's store at the next start and only finishes the
 * archiving; it does not import the directory a second time.
 *
 * A file that cannot be imported stays in the project directory (see
 * `archiveImportedFiles`), and a text file whose bytes are not UTF-8 is kept
 * as a blob rather than decoded with replacement characters. A project that
 * fails as a whole fails the migration, so the next start tries it again.
 * The migration is deliberately not `resumable`: the provisioning migrations
 * depend on the tables it creates.
 *
 * It writes the mount index in its pre-4.5 shape, so it stands down once the
 * content split has happened (`legacyProjectImportCanRun`).
 *
 * Migration ID: convert-project-files-to-document-stores-v1
 */

import Database, { Database as DatabaseType } from 'better-sqlite3';
import fs from 'fs';
import fsPromises from 'fs/promises';
import path from 'path';
import { randomUUID, createHash } from 'crypto';
import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import { reportProgress } from '../lib/progress';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  sqliteTableExists,
} from '../lib/database-utils';
import { alignDocMountPointsSchema, alignDocMountFileLinksSchema } from '../lib/mount-index-schema';
import {
  archiveImportedFiles,
  decodeUtf8Exactly,
  legacyProjectImportCanRun,
  type WalkedProjectFile,
} from '../lib/legacy-project-files';
import { getFilesDir, getMountIndexDatabasePath } from '../../lib/paths';
import { convertBufferToPlainText } from '../../lib/mount-index/converters';
import { PROJECT_OWN_STORE_NAME_PREFIX } from '../../lib/mount-index/project-store-naming';
import { nextUniqueMountPointName } from '../../lib/mount-index/unique-mount-point-name';
import { applyJournalMode } from '@/lib/database/backends/sqlite/journal-mode';

// ============================================================================
// DDL — matches the Zod schemas in lib/schemas/mount-index.types.ts and the
// hand-written DDL in lib/database/repositories/doc-mount-blobs.repository.ts.
// CREATE TABLE IF NOT EXISTS means coexistence with later repo-driven DDL is
// safe: whichever runs first wins, both produce the same shape.
// ============================================================================

const TABLE_DDL: string[] = [
  `CREATE TABLE IF NOT EXISTS "doc_mount_points" (
    "id" TEXT PRIMARY KEY,
    "name" TEXT NOT NULL,
    "basePath" TEXT NOT NULL DEFAULT '',
    "mountType" TEXT NOT NULL DEFAULT 'filesystem',
    "storeType" TEXT NOT NULL DEFAULT 'documents',
    "includePatterns" TEXT NOT NULL DEFAULT '[]',
    "excludePatterns" TEXT NOT NULL DEFAULT '[]',
    "enabled" INTEGER NOT NULL DEFAULT 1,
    "lastScannedAt" TEXT,
    "scanStatus" TEXT NOT NULL DEFAULT 'idle',
    "lastScanError" TEXT,
    "conversionStatus" TEXT NOT NULL DEFAULT 'idle',
    "conversionError" TEXT,
    "fileCount" INTEGER NOT NULL DEFAULT 0,
    "chunkCount" INTEGER NOT NULL DEFAULT 0,
    "totalSizeBytes" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TEXT NOT NULL,
    "updatedAt" TEXT NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS "doc_mount_folders" (
    "id" TEXT PRIMARY KEY,
    "mountPointId" TEXT NOT NULL,
    "parentId" TEXT,
    "name" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "createdAt" TEXT NOT NULL,
    "updatedAt" TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "idx_doc_mount_folders_mp_path" ON "doc_mount_folders" ("mountPointId", "path")`,
  `CREATE INDEX IF NOT EXISTS "idx_doc_mount_folders_mp" ON "doc_mount_folders" ("mountPointId")`,

  `CREATE TABLE IF NOT EXISTS "doc_mount_files" (
    "id" TEXT PRIMARY KEY,
    "mountPointId" TEXT NOT NULL,
    "relativePath" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "fileType" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "fileSizeBytes" INTEGER NOT NULL,
    "lastModified" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'filesystem',
    "folderId" TEXT,
    "conversionStatus" TEXT NOT NULL DEFAULT 'pending',
    "conversionError" TEXT,
    "plainTextLength" INTEGER,
    "chunkCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TEXT NOT NULL,
    "updatedAt" TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "idx_doc_mount_files_mp_path" ON "doc_mount_files" ("mountPointId", "relativePath")`,
  `CREATE INDEX IF NOT EXISTS "idx_doc_mount_files_mp" ON "doc_mount_files" ("mountPointId")`,

  `CREATE TABLE IF NOT EXISTS "doc_mount_documents" (
    "id" TEXT PRIMARY KEY,
    "mountPointId" TEXT NOT NULL,
    "relativePath" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "fileType" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "contentSha256" TEXT NOT NULL,
    "plainTextLength" INTEGER NOT NULL,
    "folderId" TEXT,
    "lastModified" TEXT NOT NULL,
    "createdAt" TEXT NOT NULL,
    "updatedAt" TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "idx_doc_mount_documents_mp_path" ON "doc_mount_documents" ("mountPointId", "relativePath")`,
  `CREATE INDEX IF NOT EXISTS "idx_doc_mount_documents_mp" ON "doc_mount_documents" ("mountPointId")`,

  `CREATE TABLE IF NOT EXISTS "doc_mount_blobs" (
    "id" TEXT PRIMARY KEY,
    "mountPointId" TEXT NOT NULL,
    "relativePath" TEXT NOT NULL,
    "originalFileName" TEXT NOT NULL,
    "originalMimeType" TEXT NOT NULL,
    "storedMimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "descriptionUpdatedAt" TEXT,
    "extractedText" TEXT,
    "extractedTextSha256" TEXT,
    "extractionStatus" TEXT NOT NULL DEFAULT 'none',
    "extractionError" TEXT,
    "data" BLOB NOT NULL,
    "createdAt" TEXT NOT NULL,
    "updatedAt" TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "idx_doc_mount_blobs_mp_path" ON "doc_mount_blobs" ("mountPointId", "relativePath")`,
  `CREATE INDEX IF NOT EXISTS "idx_doc_mount_blobs_mp" ON "doc_mount_blobs" ("mountPointId")`,

  `CREATE TABLE IF NOT EXISTS "project_doc_mount_links" (
    "id" TEXT PRIMARY KEY,
    "projectId" TEXT NOT NULL,
    "mountPointId" TEXT NOT NULL,
    "createdAt" TEXT NOT NULL,
    "updatedAt" TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "idx_project_doc_mount_links_proj_mp" ON "project_doc_mount_links" ("projectId", "mountPointId")`,
];

// Files we never want to import into the document store, even if they linger
// in the project directory.
const EXCLUDE_NAMES = new Set(['.DS_Store', 'Thumbs.db', '.meta.json']);
const EXCLUDE_DIRS = new Set(['.git', 'node_modules', '.obsidian', '.trash']);

const TEXT_EXTENSIONS = new Set(['.md', '.markdown', '.txt', '.json', '.jsonl', '.ndjson']);

// ============================================================================
// Helpers
// ============================================================================

function openMountIndexDb(): DatabaseType | null {
  const dbPath = getMountIndexDatabasePath();
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const db = new Database(dbPath);
  try {
    const pepper = process.env.ENCRYPTION_MASTER_PEPPER;
    if (pepper) {
      const keyHex = Buffer.from(pepper, 'base64').toString('hex');
      db.pragma(`key = "x'${keyHex}'"`);
    }
    applyJournalMode(db);
    db.pragma('busy_timeout = 5000');
    db.pragma('foreign_keys = ON');
    return db;
  } catch (error) {
    try { db.close(); } catch { /* ignore */ }
    throw error;
  }
}

function ensureMountIndexTables(db: DatabaseType): void {
  for (const sql of TABLE_DDL) {
    db.exec(sql);
  }
  // Bring older mount-index DBs in line with the current shape — CREATE TABLE
  // IF NOT EXISTS is a no-op when the table already exists, so columns added
  // after the original schema (e.g. storeType) must be backfilled here.
  alignDocMountPointsSchema(db);
  alignDocMountFileLinksSchema(db);
}

function sha256Buffer(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function sha256String(str: string): string {
  return createHash('sha256').update(str, 'utf-8').digest('hex');
}

function nowIso(): string {
  return new Date().toISOString();
}

function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}

type TextFileType = 'markdown' | 'txt' | 'json' | 'jsonl';
type BlobFileType = 'pdf' | 'docx' | 'blob';

function classifyExtension(ext: string): { kind: 'text'; type: TextFileType } | { kind: 'blob'; type: BlobFileType } {
  const e = ext.toLowerCase();
  switch (e) {
    case '.md':
    case '.markdown':
      return { kind: 'text', type: 'markdown' };
    case '.txt':
      return { kind: 'text', type: 'txt' };
    case '.json':
      return { kind: 'text', type: 'json' };
    case '.jsonl':
    case '.ndjson':
      return { kind: 'text', type: 'jsonl' };
    case '.pdf':
      return { kind: 'blob', type: 'pdf' };
    case '.docx':
      return { kind: 'blob', type: 'docx' };
    default:
      return { kind: 'blob', type: 'blob' };
  }
}

function guessMimeType(ext: string): string {
  const e = ext.toLowerCase();
  switch (e) {
    case '.pdf': return 'application/pdf';
    case '.docx': return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    case '.png': return 'image/png';
    case '.jpg': case '.jpeg': return 'image/jpeg';
    case '.gif': return 'image/gif';
    case '.webp': return 'image/webp';
    case '.svg': return 'image/svg+xml';
    case '.heic': case '.heif': return 'image/heic';
    case '.tiff': case '.tif': return 'image/tiff';
    case '.avif': return 'image/avif';
    case '.mp3': return 'audio/mpeg';
    case '.mp4': return 'video/mp4';
    case '.wav': return 'audio/wav';
    case '.zip': return 'application/zip';
    default: return 'application/octet-stream';
  }
}

type WalkedFile = WalkedProjectFile;

async function walkProjectDirectory(rootDir: string): Promise<WalkedFile[]> {
  const results: WalkedFile[] = [];
  async function recurse(currentDir: string, relativeBase: string): Promise<void> {
    let entries: fs.Dirent[];
    try {
      entries = await fsPromises.readdir(currentDir, { withFileTypes: true });
    } catch (err) {
      logger.warn('Unable to read directory during project migration walk', {
        context: 'migration.convert-project-files-to-document-stores',
        path: currentDir,
        error: err instanceof Error ? err.message : String(err),
      });
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const name = entry.name;
      const relPath = relativeBase ? `${relativeBase}/${toPosix(name)}` : toPosix(name);
      const absPath = path.join(currentDir, name);
      if (entry.isDirectory()) {
        if (EXCLUDE_DIRS.has(name)) continue;
        await recurse(absPath, relPath);
      } else if (entry.isFile()) {
        if (EXCLUDE_NAMES.has(name)) continue;
        results.push({ relativePath: relPath, absolutePath: absPath });
      }
    }
  }
  await recurse(rootDir, '');
  return results;
}

/**
 * Idempotently create all missing folder segments along the given POSIX path
 * for one mount point. Returns the leaf folder id, or null if folderPath is
 * empty/root. Mirrors ensureFolderPath() in lib/mount-index/folder-paths.ts.
 */
function ensureFolderPath(
  db: DatabaseType,
  mountPointId: string,
  folderPath: string
): string | null {
  const normalized = folderPath.replace(/^\/+|\/+$/g, '');
  if (!normalized) return null;

  const segments = normalized.split('/').filter(Boolean);
  let currentParentId: string | null = null;
  let currentPath = '';

  const findStmt = db.prepare(
    `SELECT id FROM "doc_mount_folders" WHERE mountPointId = ? AND path = ?`
  );
  const insertStmt = db.prepare(
    `INSERT INTO "doc_mount_folders" (id, mountPointId, parentId, name, path, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );

  for (const segment of segments) {
    currentPath = currentPath ? `${currentPath}/${segment}` : segment;
    const existing = findStmt.get(mountPointId, currentPath) as { id: string } | undefined;
    if (existing) {
      currentParentId = existing.id;
      continue;
    }
    const id = randomUUID();
    const now = nowIso();
    insertStmt.run(id, mountPointId, currentParentId, segment, currentPath, now, now);
    currentParentId = id;
  }

  return currentParentId;
}

interface ProjectRow {
  id: string;
  name: string;
}

interface ImportCounts {
  textDocuments: number;
  blobsWithText: number;
  blobsWithoutText: number;
  errors: number;
}

interface ImportOutcome {
  counts: ImportCounts;
  /** Every file found in the project directory. */
  files: WalkedProjectFile[];
  /** Relative paths of the files the store now holds. */
  imported: Set<string>;
}

async function importProjectDirectory(
  mountDb: DatabaseType,
  projectId: string,
  mountPointId: string,
  projectDir: string,
  outerTier?: { current: number; total: number; unit: string }
): Promise<ImportOutcome> {
  const counts: ImportCounts = {
    textDocuments: 0,
    blobsWithText: 0,
    blobsWithoutText: 0,
    errors: 0,
  };

  const files = await walkProjectDirectory(projectDir);
  const imported = new Set<string>();
  let fileIndex = 0;

  const insertDocument = mountDb.prepare(
    `INSERT INTO "doc_mount_documents"
     (id, mountPointId, relativePath, fileName, fileType, content, contentSha256,
      plainTextLength, folderId, lastModified, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const insertFile = mountDb.prepare(
    `INSERT INTO "doc_mount_files"
     (id, mountPointId, relativePath, fileName, fileType, sha256, fileSizeBytes,
      lastModified, source, folderId, conversionStatus, conversionError,
      plainTextLength, chunkCount, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'database', ?, ?, ?, ?, 0, ?, ?)`
  );
  const insertBlob = mountDb.prepare(
    `INSERT INTO "doc_mount_blobs"
     (id, mountPointId, relativePath, originalFileName, originalMimeType, storedMimeType,
      sizeBytes, sha256, description, descriptionUpdatedAt,
      extractedText, extractedTextSha256, extractionStatus, extractionError,
      data, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', NULL, ?, ?, ?, ?, ?, ?, ?)`
  );

  for (const file of files) {
    fileIndex++;
    if (outerTier) {
      reportProgress([
        outerTier,
        { current: fileIndex, total: files.length, unit: 'files' },
      ]);
    } else {
      reportProgress(fileIndex, files.length, 'files');
    }
    // One savepoint per file: a file that fails part-way leaves no rows
    // behind, so "the store has a row for this path" means it was imported.
    mountDb.exec('SAVEPOINT import_file');
    try {
      const bytes = await fsPromises.readFile(file.absolutePath);
      const ext = path.extname(file.relativePath);
      const fileName = path.basename(file.relativePath);
      const folderDir = path.posix.dirname(file.relativePath);
      const folderId =
        folderDir && folderDir !== '.' ? ensureFolderPath(mountDb, mountPointId, folderDir) : null;
      const stat = await fsPromises.stat(file.absolutePath);
      const lastModified = stat.mtime.toISOString();
      const now = nowIso();
      const classification = classifyExtension(ext);
      // Text whose bytes are not UTF-8 is kept whole as a blob.
      const content = classification.kind === 'text' ? decodeUtf8Exactly(bytes) : null;
      const blobType: BlobFileType = classification.kind === 'blob' ? classification.type : 'blob';

      if (classification.kind === 'text' && content !== null) {
        const sha = sha256String(content);
        insertDocument.run(
          randomUUID(),
          mountPointId,
          file.relativePath,
          fileName,
          classification.type,
          content,
          sha,
          content.length,
          folderId,
          lastModified,
          now,
          now
        );
        insertFile.run(
          randomUUID(),
          mountPointId,
          file.relativePath,
          fileName,
          classification.type,
          sha,
          Buffer.byteLength(content, 'utf-8'),
          lastModified,
          folderId,
          'converted',
          null,
          content.length,
          now,
          now
        );
        counts.textDocuments += 1;
      } else {
        const sha = sha256Buffer(bytes);
        const originalMime = guessMimeType(ext);

        let extractedText: string | null = null;
        let extractedTextSha256: string | null = null;
        let extractionStatus: 'none' | 'converted' | 'failed' = 'none';
        let extractionError: string | null = null;

        if (blobType === 'pdf' || blobType === 'docx') {
          try {
            const text = await convertBufferToPlainText(bytes, blobType);
            if (text && text.trim().length > 0) {
              extractedText = text;
              extractedTextSha256 = sha256String(text);
              extractionStatus = 'converted';
            } else {
              extractionStatus = 'failed';
              extractionError = 'Converter produced no text';
            }
          } catch (err) {
            extractionStatus = 'failed';
            extractionError = err instanceof Error ? err.message : String(err);
          }
        }

        insertBlob.run(
          randomUUID(),
          mountPointId,
          file.relativePath,
          fileName,
          originalMime,
          originalMime,
          bytes.length,
          sha,
          extractedText,
          extractedTextSha256,
          extractionStatus,
          extractionError,
          bytes,
          now,
          now
        );

        const hasText = extractionStatus === 'converted' && extractedText !== null;
        insertFile.run(
          randomUUID(),
          mountPointId,
          file.relativePath,
          fileName,
          blobType,
          sha,
          bytes.length,
          lastModified,
          folderId,
          hasText ? 'converted' : 'skipped',
          extractionError,
          hasText ? extractedText!.length : null,
          now,
          now
        );

        if (hasText) counts.blobsWithText += 1;
        else counts.blobsWithoutText += 1;
      }
      mountDb.exec('RELEASE import_file');
      imported.add(file.relativePath);
    } catch (err) {
      mountDb.exec('ROLLBACK TO import_file');
      mountDb.exec('RELEASE import_file');
      counts.errors += 1;
      logger.warn('Failed to import file into project document store', {
        context: 'migration.convert-project-files-to-document-stores',
        projectId,
        mountPointId,
        relativePath: file.relativePath,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return { counts, files, imported };
}

function uniqueMountPointName(mountDb: DatabaseType, desiredName: string): string {
  const rows = mountDb
    .prepare(`SELECT name FROM "doc_mount_points"`)
    .all() as Array<{ name: string }>;
  const taken = new Set(rows.map((r) => r.name));
  return nextUniqueMountPointName(taken, desiredName);
}

function updateMountPointTotals(mountDb: DatabaseType, mountPointId: string): void {
  const totals = mountDb.prepare(
    `SELECT COUNT(*) as fileCount, COALESCE(SUM(fileSizeBytes), 0) as totalSizeBytes
     FROM "doc_mount_files" WHERE mountPointId = ?`
  ).get(mountPointId) as { fileCount: number; totalSizeBytes: number };

  mountDb.prepare(
    `UPDATE "doc_mount_points"
     SET fileCount = ?, totalSizeBytes = ?, lastScannedAt = ?, updatedAt = ?
     WHERE id = ?`
  ).run(totals.fileCount, totals.totalSizeBytes, nowIso(), nowIso(), mountPointId);
}

// ============================================================================
// Migration
// ============================================================================

const LOG_CONTEXT = 'migration.convert-project-files-to-document-stores';

export const convertProjectFilesToDocumentStoresMigration: Migration = {
  id: 'convert-project-files-to-document-stores-v1',
  description:
    'Convert each project\'s on-disk file storage into a database-backed Scriptorium document store and archive the original directory',
  introducedInVersion: '4.3.0',
  dependsOn: ['sqlite-initial-schema-v1'],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;
    if (!sqliteTableExists('projects')) return false;

    const filesDir = getFilesDir();
    if (!fs.existsSync(filesDir)) return false;

    const db = getSQLiteDatabase();
    const projects = db.prepare(`SELECT id FROM "projects"`).all() as Array<{ id: string }>;
    const hasLegacyDirectory = projects.some(({ id }) => {
      const projectDir = path.join(filesDir, id);
      return fs.existsSync(projectDir) && !fs.existsSync(`${projectDir}_doc_store_archive`);
    });
    if (!hasLegacyDirectory) return false;

    // A legacy project directory can appear on a current instance too; there
    // the mount index is already split and this import cannot write it.
    return legacyProjectImportCanRun(LOG_CONTEXT);
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();

    let mountDb: DatabaseType | null = null;
    let projectsMigrated = 0;
    let filesLeftInPlace = 0;
    const failedProjects: Array<{ projectId: string; error: string }> = [];

    try {
      const filesDir = getFilesDir();
      const mainDb = getSQLiteDatabase();
      const projects = mainDb
        .prepare(`SELECT id, name FROM "projects" ORDER BY createdAt`)
        .all() as ProjectRow[];

      if (projects.length === 0) {
        return {
          id: 'convert-project-files-to-document-stores-v1',
          success: true,
          itemsAffected: 0,
          message: 'No projects to migrate',
          durationMs: Date.now() - startTime,
          timestamp: new Date().toISOString(),
        };
      }

      mountDb = openMountIndexDb();
      if (!mountDb) {
        throw new Error('Failed to open mount index database');
      }
      ensureMountIndexTables(mountDb);

      const insertMountPointStmt = mountDb.prepare(
        `INSERT INTO "doc_mount_points"
         (id, name, basePath, mountType, storeType, includePatterns, excludePatterns,
          enabled, lastScannedAt, scanStatus, lastScanError, conversionStatus, conversionError,
          fileCount, chunkCount, totalSizeBytes, createdAt, updatedAt)
         VALUES (?, ?, '', 'database', 'documents', ?, ?, 1, NULL, 'idle', NULL,
                 'idle', NULL, 0, 0, 0, ?, ?)`
      );
      const insertLinkStmt = mountDb.prepare(
        `INSERT INTO "project_doc_mount_links"
         (id, projectId, mountPointId, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?)`
      );
      // A store an earlier, cut-off run of this migration committed for the
      // project: database-backed, linked to it, and carrying the name this
      // migration gives.
      const earlierStoreStmt = mountDb.prepare(
        `SELECT mp.id AS id FROM "project_doc_mount_links" l
           JOIN "doc_mount_points" mp ON mp.id = l.mountPointId
          WHERE l.projectId = ? AND mp.mountType = 'database'
            AND substr(mp.name, 1, length(?)) = ?
          ORDER BY mp.createdAt LIMIT 1`
      );
      const storeHoldsPathStmt = mountDb.prepare(
        `SELECT 1 FROM "doc_mount_files" WHERE mountPointId = ? AND relativePath = ?`
      );

      /**
       * Archive what the store holds, leaving in the project directory what
       * it does not. The archive directory is this migration's "done" marker,
       * so it is made even when there was nothing to move.
       */
      const archiveProject = async (
        projectDir: string,
        archiveDir: string,
        files: WalkedProjectFile[],
        wasImported: (relativePath: string) => boolean
      ): Promise<number> => {
        const outcome = await archiveImportedFiles(projectDir, archiveDir, files, wasImported, LOG_CONTEXT);
        if (outcome.leftInPlace.length > 0) {
          await fsPromises.mkdir(archiveDir, { recursive: true });
        }
        return outcome.leftInPlace.length;
      };

      let projectIndex = 0;
      for (const project of projects) {
        projectIndex++;
        const outerTier = { current: projectIndex, total: projects.length, unit: 'projects' };
        reportProgress([outerTier]);
        const projectDir = path.join(filesDir, project.id);
        const archiveDir = `${projectDir}_doc_store_archive`;

        if (!fs.existsSync(projectDir)) continue;
        if (fs.existsSync(archiveDir)) {
          logger.info('Skipping project with existing archive directory', {
            context: 'migration.convert-project-files-to-document-stores',
            projectId: project.id,
            archiveDir,
          });
          continue;
        }

        try {
          const earlier = earlierStoreStmt.get(
            project.id,
            PROJECT_OWN_STORE_NAME_PREFIX,
            PROJECT_OWN_STORE_NAME_PREFIX
          ) as { id: string } | undefined;
          if (earlier) {
            // An earlier run committed this project's store and was cut off
            // before the directory was archived. Finish that; importing again
            // would build a second store.
            const files = await walkProjectDirectory(projectDir);
            const leftInPlace = await archiveProject(projectDir, archiveDir, files, (relativePath) =>
              storeHoldsPathStmt.get(earlier.id, relativePath) !== undefined
            );
            filesLeftInPlace += leftInPlace;
            projectsMigrated += 1;
            logger.info('Finished archiving a project directory an earlier run had imported', {
              context: LOG_CONTEXT,
              projectId: project.id,
              mountPointId: earlier.id,
              leftInPlace,
            });
            continue;
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          failedProjects.push({ projectId: project.id, error: message });
          logger.error('Failed to finish archiving a project directory; it will be tried again', {
            context: LOG_CONTEXT,
            projectId: project.id,
            error: message,
          });
          continue;
        }

        const mountPointId = randomUUID();
        const desiredName = `${PROJECT_OWN_STORE_NAME_PREFIX}${(project.name || 'Untitled').trim()}`.slice(0, 200);
        const mountPointName = uniqueMountPointName(mountDb, desiredName);
        const now = nowIso();

        // The store is built in one transaction: a failure, or a process that
        // dies part-way, leaves nothing of it behind.
        let outcome: ImportOutcome;
        mountDb.exec('BEGIN IMMEDIATE');
        try {
          insertMountPointStmt.run(
            mountPointId,
            mountPointName,
            JSON.stringify([]), // includePatterns — empty so migration-imported files aren't re-filtered
            JSON.stringify(['.git', 'node_modules', '.obsidian', '.trash']),
            now,
            now
          );

          outcome = await importProjectDirectory(
            mountDb,
            project.id,
            mountPointId,
            projectDir,
            outerTier
          );

          insertLinkStmt.run(randomUUID(), project.id, mountPointId, now, now);

          updateMountPointTotals(mountDb, mountPointId);
          mountDb.exec('COMMIT');
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          try {
            mountDb.exec('ROLLBACK');
          } catch (rollbackErr) {
            logger.warn('Failed to roll back a partial project import', {
              context: LOG_CONTEXT,
              projectId: project.id,
              mountPointId,
              error: rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr),
            });
          }
          failedProjects.push({ projectId: project.id, error: message });
          logger.error('Project file storage migration failed; continuing with remaining projects', {
            context: LOG_CONTEXT,
            projectId: project.id,
            error: message,
          });
          continue;
        }

        // The store is committed; only now is the directory touched. If this
        // fails the store stays, and the next start finishes the archiving
        // through the earlier-store branch above.
        try {
          const leftInPlace = await archiveProject(projectDir, archiveDir, outcome.files, (relativePath) =>
            outcome.imported.has(relativePath)
          );
          filesLeftInPlace += leftInPlace;
        } catch (archiveErr) {
          const archiveMsg = archiveErr instanceof Error ? archiveErr.message : String(archiveErr);
          failedProjects.push({ projectId: project.id, error: archiveMsg });
          logger.error('Failed to archive project directory after import; it will be tried again', {
            context: LOG_CONTEXT,
            projectId: project.id,
            mountPointId,
            projectDir,
            archiveDir,
            error: archiveMsg,
          });
          continue;
        }

        projectsMigrated += 1;
        logger.info('Migrated project file storage to document store', {
          context: LOG_CONTEXT,
          projectId: project.id,
          mountPointId,
          mountPointName,
          textDocuments: outcome.counts.textDocuments,
          blobsWithText: outcome.counts.blobsWithText,
          blobsWithoutText: outcome.counts.blobsWithoutText,
          errors: outcome.counts.errors,
        });
      }

      const leftNote = filesLeftInPlace > 0
        ? `; ${filesLeftInPlace} file(s) could not be imported and stay in their project directories`
        : '';
      if (failedProjects.length > 0) {
        const failures = failedProjects.map(f => `${f.projectId}: ${f.error}`).join('; ');
        // Not recorded, so the next start tries the failed projects again.
        return {
          id: 'convert-project-files-to-document-stores-v1',
          success: false,
          itemsAffected: projectsMigrated,
          message: `Converted ${projectsMigrated} project directory(ies); ${failedProjects.length} failed${leftNote}`,
          error: failures,
          durationMs: Date.now() - startTime,
          timestamp: new Date().toISOString(),
        };
      }

      const message = `Converted ${projectsMigrated} project file directory(ies) to document stores${leftNote}`;

      return {
        id: 'convert-project-files-to-document-stores-v1',
        success: true,
        itemsAffected: projectsMigrated,
        message,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Project file storage migration aborted', {
        context: 'migration.convert-project-files-to-document-stores',
        error: errorMessage,
      });
      return {
        id: 'convert-project-files-to-document-stores-v1',
        success: false,
        itemsAffected: projectsMigrated,
        message: 'Project file storage migration aborted',
        error: errorMessage,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    } finally {
      if (mountDb) {
        try { mountDb.close(); } catch { /* ignore */ }
      }
    }
  },
};
