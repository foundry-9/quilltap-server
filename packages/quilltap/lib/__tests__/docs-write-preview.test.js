/**
 * `quilltap stores write --dry-run` names the file the store will keep (#999),
 * and so does `stores copy --dry-run` (#1035). Every preview reads a typed path
 * by the server's own rule, so `./today.md` is `today.md` (#1034).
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
    const { ddlFor, insert, MOUNT_TABLES } = require('../../../../__tests__/helpers/cli-fixture-instance');
    const posixPath = require('path').posix;
    const T = '2026-12-06T05:09:12.000Z';
    const db = new (mockDatabase())(':memory:');
    for (const name of MOUNT_TABLES) db.exec(ddlFor(name));
    insert(db, 'doc_mount_points', {
      id: '11111111-2222-3333-4444-555555555555',
      name: 'Lore',
      mountType: 'database',
      storeType: 'documents',
      basePath: '',
      createdAt: T,
      updatedAt: T,
    });
    insert(db, 'doc_mount_points', {
      id: '22222222-3333-4444-5555-666666666666',
      name: 'Shelf',
      mountType: 'filesystem',
      storeType: 'documents',
      basePath: '/srv/shelf',
      createdAt: T,
      updatedAt: T,
    });
    insert(db, 'doc_mount_points', {
      id: '33333333-4444-5555-6666-777777777777',
      name: 'Quilltap General',
      mountType: 'database',
      storeType: 'documents',
      basePath: '',
      createdAt: T,
      updatedAt: T,
    });
    for (const [i, f] of mockFiles.entries()) {
      insert(db, 'doc_mount_files', {
        id: `f${i}`,
        sha256: `sha${i}`,
        fileSizeBytes: 10,
        fileType: 'blob',
        source: 'database',
        createdAt: T,
        updatedAt: T,
      });
      insert(db, 'doc_mount_file_links', {
        id: `l${i}`,
        fileId: `f${i}`,
        mountPointId: f.store,
        relativePath: f.path,
        fileName: posixPath.basename(f.path),
        lastModified: T,
        createdAt: T,
        updatedAt: T,
      });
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

/** The `--json` result of any `stores` line with --dry-run. */
async function dryRun(...args) {
  const { code, json } = await runLine(['stores', ...args, '--dry-run', '--json']);
  expect(code).toBe(0);
  expect(json.data.dryRun).toBe(true);
  return json.data;
}

/** The text output of any `stores` line with --dry-run. */
async function dryRunText(...args) {
  const { code, stdout } = await runLine(['stores', ...args, '--dry-run']);
  expect(code).toBe(0);
  return stdout;
}

describe('a path typed in another spelling (#1034)', () => {
  // [typed, plain]
  const SPELLINGS = [
    ['./today.md', 'today.md'],
    ['notes//today.md', 'notes/today.md'],
    ['notes\\today.md', 'notes/today.md'],
    ['notes/old/../today.md', 'notes/today.md'],
    ['./photo.png', 'photo.png'],
  ];

  beforeEach(() => {
    mockFiles = [
      { store: DB_STORE, path: 'today.md' },
      { store: DB_STORE, path: 'notes/today.md' },
      { store: DB_STORE, path: 'photo.webp' },
      { store: FOLDER_STORE, path: 'today.md' },
    ];
  });

  it.each(SPELLINGS)('%s previews as %s does, in write, delete and copy', async (typed, plain) => {
    const lines = [
      (p) => ['write', DB_STORE, p, src],
      (p) => ['write', '--force', DB_STORE, p, src],
      (p) => ['write', '--base64', DB_STORE, p, src],
      (p) => ['delete', DB_STORE, p],
      (p) => ['copy', FOLDER_STORE, 'today.md', DB_STORE, p],
      (p) => ['copy', '--force', FOLDER_STORE, 'today.md', DB_STORE, p],
      (p) => ['copy', DB_STORE, p, FOLDER_STORE, 'new.md'],
    ];
    for (const line of lines) {
      expect(await dryRun(...line(typed))).toEqual(await dryRun(...line(plain)));
    }
  });

  it('names the stored file', async () => {
    expect(await dryRun('write', DB_STORE, './photo.png', src)).toMatchObject({
      target: { path: 'photo.webp', kind: 'file' }, requestedPath: 'photo.png', refused: true,
    });
    expect(await dryRunText('write', '--force', DB_STORE, './photo.png', src)).toContain('Would overwrite Lore:photo.webp');
    expect(await dryRunText('delete', DB_STORE, './today.md')).toContain('Would delete Lore:today.md (10 B)');
    expect(await dryRun('copy', DB_STORE, 'notes\\today.md', FOLDER_STORE, './today.md')).toMatchObject({
      source: { path: 'notes/today.md', kind: 'file' }, target: { path: 'today.md', kind: 'file' }, refused: true,
    });
    expect(await dryRun('rmdir', DB_STORE, './/notes\\')).toMatchObject({ target: { path: 'notes', kind: 'folder', files: 1 } });
  });

  it.each([
    ['write', () => ['write', DB_STORE, '../today.md', src]],
    ['delete', () => ['delete', DB_STORE, '../today.md']],
    ['copy, the source', () => ['copy', DB_STORE, '../today.md', FOLDER_STORE, 'a.md']],
    ['copy, the destination', () => ['copy', DB_STORE, 'today.md', FOLDER_STORE, '../today.md']],
    ['rmdir', () => ['rmdir', DB_STORE, '../today.md']],
    ['ls', () => ['ls', DB_STORE, '../today.md']],
  ])('%s: a path that leaves the store is refused as the server refuses it', async (_label, line) => {
    const args = line();
    const { code, stderr } = await runLine(['stores', ...args, ...(args[0] === 'ls' ? [] : ['--dry-run'])]);
    expect(code).toBe(2);
    expect(stderr).toContain('Path traversal not allowed: ../today.md');
  });

  it('a file path that names the store itself is refused too, but ls lists it', async () => {
    const { code, stderr } = await runLine(['stores', 'write', DB_STORE, './', src, '--dry-run']);
    expect(code).toBe(2);
    expect(stderr).toContain('Invalid relative path: ./');
    expect((await runLine(['stores', 'ls', DB_STORE, './'])).stdout).toContain('today.md');
  });

  it('ls and tree read it the same way', async () => {
    expect((await runLine(['stores', 'ls', DB_STORE, './notes//'])).stdout).toContain('today.md');
    expect((await runLine(['stores', 'tree', DB_STORE, '.\\notes'])).stdout).toContain('today.md');
  });
});

describe('stores copy --dry-run (#1035)', () => {
  const PICTURE = { store: FOLDER_STORE, path: 'photo.png' };

  it('from a folder into a database-backed store, names the stored file and says it would be refused', async () => {
    mockFiles = [PICTURE, { store: DB_STORE, path: 'photo.webp' }];

    expect(await dryRun('copy', FOLDER_STORE, 'photo.png', DB_STORE, 'photo.png')).toMatchObject({
      action: 'copy',
      source: { store: 'Shelf', path: 'photo.png', kind: 'file' },
      target: { store: 'Lore', path: 'photo.webp', kind: 'file' },
      requestedPath: 'photo.png',
      force: false,
      refused: true,
    });
    const text = await dryRunText('copy', FOLDER_STORE, 'photo.png', DB_STORE, 'photo.png');
    expect(text).toContain('photo.png would be stored as photo.webp (if the server can convert the picture');
    expect(text).toMatch(/Lore:photo\.webp .*without --force the copy would be refused/);
  });

  it('with --force, says it would replace the stored file', async () => {
    mockFiles = [PICTURE, { store: DB_STORE, path: 'photo.webp' }];

    expect(await dryRun('copy', '--force', FOLDER_STORE, 'photo.png', DB_STORE, 'photo.png')).toMatchObject({
      target: { path: 'photo.webp', kind: 'file' }, force: true, refused: false,
    });
    expect(await dryRunText('copy', '--force', FOLDER_STORE, 'photo.png', DB_STORE, 'photo.png'))
      .toMatch(/Would overwrite Lore:photo\.webp \(10 B\) with a copy of Shelf:photo\.png/);
  });

  it('is not refused where nothing is stored', async () => {
    mockFiles = [PICTURE];

    expect(await dryRun('copy', FOLDER_STORE, 'photo.png', DB_STORE, 'photo.png')).toMatchObject({
      target: { path: 'photo.webp', kind: 'none' }, requestedPath: 'photo.png', refused: false,
    });
    expect(await dryRunText('copy', FOLDER_STORE, 'photo.png', DB_STORE, 'photo.png')).toMatch(/Would copy .* to Lore:photo\.webp\./);
  });

  it('is refused over a file at the typed path', async () => {
    mockFiles = [PICTURE, { store: DB_STORE, path: 'photo.png' }];

    expect(await dryRun('copy', FOLDER_STORE, 'photo.png', DB_STORE, 'photo.png')).toMatchObject({ refused: true });
    expect(await dryRunText('copy', FOLDER_STORE, 'photo.png', DB_STORE, 'photo.png')).toContain('Lore:photo.png (10 B) exists');
  });

  it('a new copy between two database-backed stores keeps the typed name', async () => {
    mockFiles = [{ store: DB_STORE, path: 'photo.png' }, { store: GENERAL_STORE, path: 'photo.webp' }];

    for (const flags of [[], ['--force']]) {
      const data = await dryRun('copy', ...flags, DB_STORE, 'photo.png', GENERAL_STORE, 'photo.png');
      expect(data).toMatchObject({ target: { path: 'photo.png', kind: 'none' }, refused: false });
      expect(data).not.toHaveProperty('requestedPath');
    }
  });

  it('a copy between two database-backed stores that replaces a file goes through the store\'s writer', async () => {
    mockFiles = [{ store: DB_STORE, path: 'photo.png' }, { store: GENERAL_STORE, path: 'photo.png' }];

    expect(await dryRun('copy', '--force', DB_STORE, 'photo.png', GENERAL_STORE, 'photo.png')).toMatchObject({
      target: { path: 'photo.webp', kind: 'none' }, requestedPath: 'photo.png', refused: false,
    });
    expect(await dryRun('copy', DB_STORE, 'photo.png', GENERAL_STORE, 'photo.png')).toMatchObject({
      target: { path: 'photo.png', kind: 'file' }, refused: true,
    });
  });

  it('a copy into a folder-backed store keeps the typed name', async () => {
    mockFiles = [{ store: DB_STORE, path: 'photo.png' }, { store: FOLDER_STORE, path: 'photo.webp' }];

    const data = await dryRun('copy', DB_STORE, 'photo.png', FOLDER_STORE, 'photo.png');
    expect(data).toMatchObject({ target: { path: 'photo.png', kind: 'none' }, refused: false });
    expect(data).not.toHaveProperty('requestedPath');
  });

  it("keeps a theme draft's picture as typed in Quilltap General", async () => {
    mockFiles = [PICTURE];

    expect(await dryRun('copy', FOLDER_STORE, 'photo.png', GENERAL_STORE, 'Themes/dusk/bg.png'))
      .toMatchObject({ target: { path: 'Themes/dusk/bg.png' }, refused: false });
  });
});

describe('a path typed in another letter case (S16.P1)', () => {
  it('write and delete find Today.md when typed as today.md, reporting the stored name', async () => {
    mockFiles = [{ store: DB_STORE, path: 'Today.md' }];

    const writeData = await preview(DB_STORE, 'today.md');
    expect(writeData).toMatchObject({
      target: { path: 'Today.md', kind: 'file' },
      refused: true,
    });
    expect(writeData).not.toHaveProperty('requestedPath');

    const deleteData = await dryRun('delete', DB_STORE, 'today.md');
    expect(deleteData).toMatchObject({
      target: { path: 'Today.md', kind: 'file' },
    });
  });

  it('copy reports Today.md as the source when typed as today.md', async () => {
    mockFiles = [{ store: DB_STORE, path: 'Today.md' }];

    const copyData = await dryRun('copy', DB_STORE, 'today.md', FOLDER_STORE, 'out.md');
    expect(copyData).toMatchObject({
      source: { path: 'Today.md', kind: 'file' },
    });
  });

  it('write of art/photo.png against stored art/Photo.webp reports the stored target and requestedPath', async () => {
    mockFiles = [{ store: DB_STORE, path: 'art/Photo.webp' }];

    const data = await preview(DB_STORE, 'art/photo.png');
    expect(data).toMatchObject({
      target: { path: 'art/Photo.webp', kind: 'file' },
      requestedPath: 'art/photo.png',
      refused: true,
    });
  });
});
