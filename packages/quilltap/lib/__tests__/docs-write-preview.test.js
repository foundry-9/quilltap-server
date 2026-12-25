/**
 * `quilltap stores write --dry-run` names the file the store will keep (#999).
 *
 * A database-backed store converts pictures to WebP, so `photo.png` lands at
 * `photo.webp`; the preview used to look up and name the path as typed. The
 * mount index and the main database are real SQLite files in memory, and any
 * request to a server fails the test: a preview is worked out offline.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const DB_STORE = '11111111-2222-3333-4444-555555555555';
const FOLDER_STORE = '22222222-3333-4444-5555-666666666666';
const GENERAL_STORE = '33333333-4444-5555-6666-777777777777';

let mockInstanceRoot = '/nowhere';
let mockFiles = [];
let mockMainOpened = 0;

function mockDatabase() {
  return require(require('path').resolve(__dirname, '../../../../node_modules/better-sqlite3'));
}

jest.mock('../db-helpers', () => ({
  ...jest.requireActual('../db-helpers'),
  resolveDataDirAndPassphrase: () => ({
    root: mockInstanceRoot,
    dataDir: require('path').join(mockInstanceRoot, 'data'),
    passphrase: '',
    source: 'data-dir-flag',
  }),
  printDefaultInstanceHint: () => {},
  loadDbKey: async () => 'pepper',
  openMainDb: () => {
    mockMainOpened += 1;
    const db = new (mockDatabase())(':memory:');
    db.exec('CREATE TABLE instance_settings ("key" TEXT PRIMARY KEY, "value" TEXT)');
    db.prepare("INSERT INTO instance_settings VALUES ('generalMountPointId', ?)").run('33333333-4444-5555-6666-777777777777');
    return db;
  },
  openMountIndexDb: () => {
    const db = new (mockDatabase())(':memory:');
    db.exec(`
      CREATE TABLE doc_mount_points (id TEXT PRIMARY KEY, name TEXT, mountType TEXT, storeType TEXT, basePath TEXT,
        enabled INTEGER DEFAULT 1, formerNames TEXT DEFAULT '[]');
      CREATE TABLE doc_mount_folders (id TEXT PRIMARY KEY, mountPointId TEXT, name TEXT, path TEXT COLLATE NOCASE,
        parentId TEXT, createdAt TEXT, updatedAt TEXT);
      CREATE TABLE doc_mount_files (id TEXT PRIMARY KEY, sha256 TEXT, fileSizeBytes INTEGER, fileType TEXT, source TEXT,
        createdAt TEXT, updatedAt TEXT);
      CREATE TABLE doc_mount_file_links (id TEXT PRIMARY KEY, fileId TEXT, mountPointId TEXT,
        relativePath TEXT COLLATE NOCASE, fileName TEXT, folderId TEXT, extractionStatus TEXT, extractedText TEXT, extractedTextSha256 TEXT,
        chunkCount INTEGER, lastModified TEXT, conversionStatus TEXT, plainTextLength INTEGER, description TEXT,
        originalFileName TEXT, originalMimeType TEXT, linkGroupId TEXT, createdAt TEXT, updatedAt TEXT);
      CREATE TABLE doc_mount_blobs (id TEXT PRIMARY KEY, fileId TEXT, storedMimeType TEXT);
      CREATE TABLE doc_mount_chunks (id TEXT PRIMARY KEY, linkId TEXT, embedding BLOB);
    `);
    const store = db.prepare('INSERT INTO doc_mount_points (id, name, mountType, storeType, basePath) VALUES (?, ?, ?, ?, ?)');
    store.run('11111111-2222-3333-4444-555555555555', 'Lore', 'database', 'documents', '');
    store.run('22222222-3333-4444-5555-666666666666', 'Shelf', 'filesystem', 'documents', '/srv/shelf');
    store.run('33333333-4444-5555-6666-777777777777', 'Quilltap General', 'database', 'documents', '');
    for (const [i, f] of mockFiles.entries()) {
      db.prepare("INSERT INTO doc_mount_files (id, sha256, fileSizeBytes, fileType, source) VALUES (?, ?, 10, 'blob', 'database')").run(`f${i}`, `sha${i}`);
      db.prepare('INSERT INTO doc_mount_file_links (id, fileId, mountPointId, relativePath, fileName) VALUES (?, ?, ?, ?, ?)')
        .run(`l${i}`, `f${i}`, f.store, f.path, path.posix.basename(f.path));
    }
    return db;
  },
}));

const { runLine } = require('./helpers/invoke');

let src;

/** The `--json` preview of a write, with extra flags; a --dry-run always exits 0. */
async function preview(store, target, ...flags) {
  const { code, json } = await runLine(['stores', 'write', '--dry-run', '--json', ...flags, store, target, src]);
  expect(code).toBe(0);
  expect(json.data.dryRun).toBe(true);
  return json.data;
}

/** The text preview of a write. */
async function previewText(store, target, ...flags) {
  const { code, stdout } = await runLine(['stores', 'write', '--dry-run', ...flags, store, target, src]);
  expect(code).toBe(0);
  return stdout;
}

beforeEach(() => {
  mockInstanceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-preview-'));
  src = path.join(mockInstanceRoot, 'picture');
  fs.writeFileSync(src, 'picture bytes');
  mockFiles = [];
  mockMainOpened = 0;
  global.fetch = jest.fn(async () => { throw new Error('a preview must not ask the server'); });
});

afterEach(() => {
  expect(global.fetch).not.toHaveBeenCalled();
  jest.restoreAllMocks();
  fs.rmSync(mockInstanceRoot, { recursive: true, force: true });
  delete global.fetch;
});

describe('stores write --dry-run, a picture into a database-backed store', () => {
  it('names the stored file and says the write would be refused', async () => {
    mockFiles = [{ store: DB_STORE, path: 'art/photo.webp' }];

    expect(await preview(DB_STORE, 'art/photo.png')).toMatchObject({
      target: { path: 'art/photo.webp', kind: 'file' }, requestedPath: 'art/photo.png', refused: true, force: false,
    });
    const text = await previewText(DB_STORE, 'art/photo.png');
    expect(text).toContain('art/photo.png would be stored as art/photo.webp');
    expect(text).toMatch(/Lore:art\/photo\.webp .*without --force the write would be refused/);
  });

  it('with --force, says it would replace the stored file', async () => {
    mockFiles = [{ store: DB_STORE, path: 'art/photo.webp' }];

    expect(await preview(DB_STORE, 'art/photo.png', '--force')).toMatchObject({
      target: { path: 'art/photo.webp', kind: 'file' }, refused: false, force: true,
    });
    expect(await previewText(DB_STORE, 'art/photo.png', '--force')).toContain('Would overwrite Lore:art/photo.webp');
  });

  it('is not refused where nothing is stored', async () => {
    expect(await preview(DB_STORE, 'photo.jpg')).toMatchObject({
      target: { path: 'photo.webp', kind: 'none' }, requestedPath: 'photo.jpg', refused: false,
    });
    expect(await previewText(DB_STORE, 'photo.jpg')).toContain('Would write Lore:photo.webp');
  });

  it('is refused over a picture kept under the typed name, except with --base64', async () => {
    // An undecodable picture keeps its name. Only the multipart route looks there.
    mockFiles = [{ store: DB_STORE, path: 'photo.png' }];

    expect(await preview(DB_STORE, 'photo.png')).toMatchObject({ target: { path: 'photo.webp' }, refused: true });
    expect(await previewText(DB_STORE, 'photo.png')).toContain('Lore:photo.png (10 B) exists');
    expect(await preview(DB_STORE, 'photo.png', '--base64')).toMatchObject({ refused: false });
  });
});

describe('stores write --dry-run, a file that keeps its name', () => {
  it('keeps a text file as typed, and says when it would be refused', async () => {
    mockFiles = [{ store: DB_STORE, path: 'today.md' }];

    const data = await preview(DB_STORE, 'today.md');
    expect(data).toMatchObject({ target: { path: 'today.md', kind: 'file' }, refused: true });
    expect(data).not.toHaveProperty('requestedPath');
    expect(mockMainOpened).toBe(0);
  });

  it('keeps a picture as typed in a folder-backed store', async () => {
    mockFiles = [{ store: FOLDER_STORE, path: 'photo.webp' }];

    const data = await preview(FOLDER_STORE, 'photo.png');
    expect(data).toMatchObject({ target: { path: 'photo.png', kind: 'none' }, refused: false });
    expect(data).not.toHaveProperty('requestedPath');
  });

  it("keeps a theme draft's picture as typed in Quilltap General, and nowhere else", async () => {
    expect(await preview(GENERAL_STORE, 'Themes/dusk/bg.png')).toMatchObject({ target: { path: 'Themes/dusk/bg.png' } });
    expect(await preview(DB_STORE, 'Themes/dusk/bg.png')).toMatchObject({ target: { path: 'Themes/dusk/bg.webp' } });
    expect(await preview(GENERAL_STORE, 'art/bg.png')).toMatchObject({ target: { path: 'art/bg.webp' } });
  });
});
