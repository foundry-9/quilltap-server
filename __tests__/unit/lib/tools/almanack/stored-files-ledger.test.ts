/**
 * @jest-environment node
 *
 * The Almanack's stored-files ledger (`collectStorageStats`) counts the files
 * Quilltap filed in stores from the links that carry link meta, run against a
 * real in-memory SQLite database so the SQL is exercised. It reads no `files`
 * row (refactor 4.17 Phase 8 part 2: the table is no longer written).
 */

// NOTE: no `@jest/globals` import — it breaks jest.mock hoisting in this repo.

let db: import('better-sqlite3').Database

jest.mock('@/lib/logger', () => ({
  logger: {
    child: () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}))

const mockMainRows = jest.fn(async () => [])
jest.mock('@/lib/tools/almanack/db', () => ({
  ...jest.requireActual('@/lib/tools/almanack/db'),
  mainRows: (...args: unknown[]) => mockMainRows(...(args as [])),
  mountRows: (sql: string, params: unknown[] = []) => db.prepare(sql).all(...(params as never[])),
}))

// The real binding by absolute path (the jest moduleNameMapper mocks the bare name).
const path = require('path')
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'))

import { collectStorageStats, emptyStorageStats, STORED_FILE_FOLDER_LIMIT } from '@/lib/tools/almanack/phase3-ledgers'

function seed(): void {
  db.exec(`
    CREATE TABLE "doc_mount_points" ("id" TEXT PRIMARY KEY, "name" TEXT);
    CREATE TABLE "doc_mount_files" ("id" TEXT PRIMARY KEY, "fileSizeBytes" INTEGER);
    CREATE TABLE "doc_mount_file_links" ("id" TEXT PRIMARY KEY, "fileId" TEXT, "mountPointId" TEXT, "relativePath" TEXT);
    CREATE TABLE "doc_mount_link_meta" ("linkId" TEXT PRIMARY KEY, "category" TEXT, "source" TEXT, "generationModel" TEXT);
  `)
  db.exec(`
    INSERT INTO "doc_mount_points" VALUES ('uploads', 'Quilltap Uploads'), ('lantern', 'Lantern Backgrounds'), ('vault', 'Gussie vault');
    INSERT INTO "doc_mount_files" VALUES ('f1', 100), ('f2', 2000), ('f3', 3000), ('f4', 50);
    INSERT INTO "doc_mount_file_links" VALUES
      ('l1', 'f1', 'uploads', 'chat/notes.txt'),
      ('l6', 'f1', 'vault', 'Wardrobe/Velvet Smoking Jacket/images/front.webp'),
      ('l2', 'f2', 'lantern', 'story-backgrounds/dusk.webp'),
      ('l3', 'f3', 'lantern', 'story-backgrounds/dawn.webp'),
      ('l4', 'f4', 'uploads', 'diagnostics/almanack-1.md'),
      ('l5', 'f2', 'uploads', 'readme.md');
    INSERT INTO "doc_mount_link_meta" VALUES
      ('l1', 'ATTACHMENT', 'UPLOADED', NULL),
      ('l6', 'IMAGE', 'UPLOADED', NULL),
      ('l2', 'IMAGE', 'GENERATED', 'gpt-image-1'),
      ('l3', 'IMAGE', 'GENERATED', 'gpt-image-1'),
      ('l4', 'DOCUMENT', 'SYSTEM', NULL),
      ('gone', 'IMAGE', 'GENERATED', 'gpt-image-1');
  `)
}

beforeEach(() => {
  jest.clearAllMocks()
  db = new Database(':memory:')
})

afterEach(() => {
  db.close()
})

describe('collectStorageStats — the stored-files ledger', () => {
  it('counts the live links with meta, by store folder and by model', async () => {
    seed()

    const stats = await collectStorageStats('user-1')

    // l5 (no meta: a document a character wrote) and the meta of a link that
    // is gone are not counted.
    expect(stats.totalFiles).toBe(5)
    expect(stats.totalSize).toBe(5250)
    expect(stats.folderCount).toBe(4)
    // Top-level folders only: an item's own folder name is never printed.
    expect(stats.folders).toEqual([
      { path: 'Lantern Backgrounds/story-backgrounds', fileCount: 2, totalSize: 5000 },
      { path: 'Gussie vault/Wardrobe', fileCount: 1, totalSize: 100 },
      { path: 'Quilltap Uploads/chat', fileCount: 1, totalSize: 100 },
      { path: 'Quilltap Uploads/diagnostics', fileCount: 1, totalSize: 50 },
    ])
    expect(stats.generatedImagesByModel).toEqual([{ generationModel: 'gpt-image-1', count: 2, bytes: 5000 }])
    expect(mockMainRows).not.toHaveBeenCalled()
  })

  it('lists only the largest folders, and says how many there are', async () => {
    seed()
    const insertFile = db.prepare('INSERT INTO "doc_mount_files" VALUES (?, ?)')
    const insertLink = db.prepare('INSERT INTO "doc_mount_file_links" VALUES (?, ?, ?, ?)')
    const insertMeta = db.prepare('INSERT INTO "doc_mount_link_meta" VALUES (?, ?, ?, NULL)')
    for (let i = 0; i < STORED_FILE_FOLDER_LIMIT + 5; i++) {
      insertFile.run(`x${i}`, 1)
      insertLink.run(`x${i}`, `x${i}`, 'uploads', `folder-${i}/a.txt`)
      insertMeta.run(`x${i}`, 'DOCUMENT', 'UPLOADED')
    }

    const stats = await collectStorageStats('user-1')

    expect(stats.folders).toHaveLength(STORED_FILE_FOLDER_LIMIT)
    expect(stats.folderCount).toBe(STORED_FILE_FOLDER_LIMIT + 5 + 4)
    expect(stats.folders[0].path).toBe('Lantern Backgrounds/story-backgrounds')
  })

  it('has an empty shape for when the mount index cannot be read', () => {
    expect(emptyStorageStats()).toEqual({ totalFiles: 0, totalSize: 0, folders: [], folderCount: 0, generatedImagesByModel: [] })
  })
})
