/**
 * `docs` through the dispatcher (refactor 4.17 S4.P3): what each verb's
 * `--json` envelope carries and which exit status a failure gets.
 *
 *   - `docs find` is a list: default limit 50 (was 100), `--offset`, `--all`
 *     and `--limit 0`, with `page.total` exact; `data` keeps
 *     `{ pattern, type, results }`.
 *   - `docs docker-mounts --format json` is `--json`: the envelope, whose
 *     `data` is the plan; `--format args` stays plain lines.
 *   - `docs read --json` returns `{ store, path, …, encoding, content }`; text
 *     mode prints the bytes unchanged.
 *   - an ambiguous store is AMBIGUOUS (4) with candidates; an unknown one
 *     NOT_FOUND (3).
 *
 * The mount index is an in-memory database; the rest of db-helpers is real.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

// The real driver, by absolute path: jest maps the bare specifier to a mock.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

let mockOpenIndex;
jest.mock('../db-helpers', () => ({
  ...jest.requireActual('../db-helpers'),
  resolveDataDirAndPassphrase: () => ({ dataDir: '/nowhere', passphrase: '', instanceName: 'Sandbox', source: 'instance-flag' }),
  printDefaultInstanceHint: () => {},
  loadDbKey: async () => null,
  openMountIndexDb: () => mockOpenIndex(),
}));

const { runLine } = require('./helpers/invoke');
const { validate } = require('./helpers/schema-validate');
const { loadSchemas } = require('../cli/catalogue/schemas');

const NOTES = '11111111-2222-3333-4444-555555555555';
const ATLAS = '66666666-7777-8888-9999-000000000000';
const TWIN = '77777777-7777-8888-9999-000000000000';

let storeDir;

function index({ twin = false } = {}) {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE doc_mount_points (id TEXT PRIMARY KEY, name TEXT NOT NULL, formerNames TEXT NOT NULL DEFAULT '[]',
      mountType TEXT NOT NULL, storeType TEXT, basePath TEXT, enabled INTEGER NOT NULL DEFAULT 1,
      fileCount INTEGER DEFAULT 0, chunkCount INTEGER DEFAULT 0, totalSizeBytes INTEGER DEFAULT 0, scanStatus TEXT DEFAULT 'idle',
      conversionStatus TEXT DEFAULT 'idle', lastScannedAt TEXT, lastScanError TEXT, conversionError TEXT, createdAt TEXT, updatedAt TEXT);
    CREATE TABLE doc_mount_files (id TEXT PRIMARY KEY, fileType TEXT, source TEXT, fileSizeBytes INTEGER, sha256 TEXT);
    CREATE TABLE doc_mount_file_links (id TEXT PRIMARY KEY, fileId TEXT, mountPointId TEXT, relativePath TEXT,
      lastModified TEXT, updatedAt TEXT, extractedText TEXT, chunkCount INTEGER DEFAULT 0, conversionStatus TEXT DEFAULT 'none',
      fileName TEXT, extractionStatus TEXT DEFAULT 'none', extractedTextSha256 TEXT, extractionError TEXT);
    CREATE TABLE doc_mount_chunks (id TEXT PRIMARY KEY, linkId TEXT, mountPointId TEXT, chunkIndex INTEGER, content TEXT, embedding BLOB);
    CREATE TABLE doc_mount_documents (fileId TEXT PRIMARY KEY, content TEXT);
    CREATE TABLE doc_mount_blobs (fileId TEXT PRIMARY KEY, data BLOB);
    CREATE TABLE doc_mount_folders (id TEXT PRIMARY KEY, mountPointId TEXT, name TEXT, path TEXT, parentId TEXT, createdAt TEXT, updatedAt TEXT);
  `);
  const store = db.prepare('INSERT INTO doc_mount_points (id, name, mountType, storeType, basePath) VALUES (?, ?, ?, ?, ?)');
  store.run(NOTES, 'Notes', 'database', 'documents', null);
  store.run(ATLAS, 'Atlas', 'filesystem', 'documents', storeDir);
  if (twin) store.run(TWIN, 'notes', 'database', 'documents', null);
  const file = db.prepare('INSERT INTO doc_mount_files VALUES (?, ?, ?, ?, ?)');
  const linkStmt = db.prepare('INSERT INTO doc_mount_file_links (id, fileId, mountPointId, relativePath, lastModified, updatedAt, fileName) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const link = {
    run: (id, fileId, mountId, rel, modified, updated) => linkStmt.run(id, fileId, mountId, rel, modified, updated, path.posix.basename(rel)),
  };
  for (let i = 0; i < 60; i++) {
    const n = String(i).padStart(2, '0');
    file.run(`f${n}`, 'markdown', 'database', 10, null);
    link.run(`l${n}`, `f${n}`, NOTES, `chapter-${n}.md`, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z');
    db.prepare('INSERT INTO doc_mount_documents VALUES (?, ?)').run(`f${n}`, `Chapter ${n}\n`);
  }
  file.run('fimg', 'blob', 'database', 3, null);
  link.run('limg', 'fimg', NOTES, 'map.webp', null, null);
  db.prepare('INSERT INTO doc_mount_blobs VALUES (?, ?)').run('fimg', Buffer.from([1, 2, 3]));
  return db;
}

beforeEach(() => {
  storeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-output-'));
  mockOpenIndex = () => index();
});

afterEach(() => {
  fs.rmSync(storeDir, { recursive: true, force: true });
});

describe('docs find (a list)', () => {
  it('defaults to 50 rows and says how many there are', async () => {
    const r = await runLine(['docs', 'find', 'chapter', '--json']);
    expect(r.code).toBe(0);
    expect(r.json.data.pattern).toBe('chapter');
    expect(r.json.data.type).toBe('file');
    expect(r.json.data.results).toHaveLength(50);
    expect(r.json.page).toEqual({ limit: 50, offset: 0, returned: 50, total: 60, more: true, next: { offset: 50 } });
  });

  it('takes --offset and --all', async () => {
    const next = await runLine(['docs', 'find', 'chapter', '--offset', '50', '--json']);
    expect(next.json.data.results.map((x) => x.relativePath)[0]).toBe('chapter-50.md');
    expect(next.json.page).toMatchObject({ returned: 10, total: 60, more: false, next: null });
    const all = await runLine(['docs', 'find', 'chapter', '--all', '--json']);
    expect(all.json.data.results).toHaveLength(60);
    expect(all.json.page.limit).toBeNull();
  });

  it('--limit 0 returns no rows and still counts them', async () => {
    const r = await runLine(['docs', 'find', 'chapter', '--limit', '0', '--json']);
    expect(r.json.data.results).toEqual([]);
    expect(r.json.page.total).toBe(60);
  });

  it('notes the next page on stderr in text mode', async () => {
    const r = await runLine(['docs', 'find', 'chapter', '--limit', '2']);
    expect(r.code).toBe(0);
    expect(r.stdout.trim().split('\n')).toHaveLength(3);
    expect(r.stderr).toContain('--offset 2');
  });

  it('refuses a bad --type as a usage error', async () => {
    const r = await runLine(['docs', 'find', 'chapter', '--type', 'cupboard', '--json']);
    expect(r.code).toBe(2);
    expect(r.json.error.code).toBe('BAD_VALUE');
  });
});

describe('a frozen store (`enabled` is off)', () => {
  beforeEach(() => {
    mockOpenIndex = () => {
      const db = index();
      db.prepare('UPDATE doc_mount_points SET enabled = 0 WHERE id = ?').run(NOTES);
      return db;
    };
  });

  it('is said to be frozen in the list and on its own page, and the list no longer says enabled', async () => {
    const list = (await runLine(['stores', 'list'])).stdout;
    expect(list).toMatch(/frozen/i);
    expect(list).not.toMatch(/enabled/i);
    expect(list.split('\n').find((line) => line.includes('Notes'))).toMatch(/\byes\b/);
    expect(list.split('\n').find((line) => line.includes('Atlas'))).toMatch(/\bno\b/);
    expect((await runLine(['stores', 'show', 'Notes'])).stdout).toMatch(/Frozen: +yes/);
    expect((await runLine(['stores', 'show', 'Atlas'])).stdout).toMatch(/Frozen: +no/);
  });

  it('keeps `enabled` in the JSON, with the meaning it had', async () => {
    const rows = (await runLine(['stores', 'list', '--json'])).json.data;
    expect(Object.fromEntries(rows.map((row) => [row.name, row.enabled]))).toEqual({ Notes: 0, Atlas: 1 });
    expect(rows[0]).not.toHaveProperty('frozen');
    expect((await runLine(['stores', 'show', 'Notes', '--json'])).json.data.enabled).toBe(0);
  });

  it('is refused, by every command that reads its files, while no scan of its folder has finished', async () => {
    fs.writeFileSync(path.join(storeDir, 'tides.md'), 'High water at nine\n');
    const scannedAt = (when) => {
      mockOpenIndex = () => {
        const db = index();
        db.prepare("INSERT INTO doc_mount_files VALUES ('fd', 'markdown', 'filesystem', 19, NULL)").run();
        db.prepare(`INSERT INTO doc_mount_file_links (id, fileId, mountPointId, relativePath, fileName)
          VALUES ('ld', 'fd', ?, 'tides.md', 'tides.md')`).run(ATLAS);
        db.prepare('UPDATE doc_mount_points SET enabled = 0, lastScannedAt = ? WHERE id = ?').run(when, ATLAS);
        return db;
      };
    };
    scannedAt(null);
    expect((await runLine(['stores', 'show', 'Atlas'])).stdout).toMatch(/Frozen: +yes \(not read until it is unfrozen and scanned\)/);
    for (const line of [['read', 'Atlas', 'tides.md'], ['read', 'Atlas', 'tides.md', '--rendered'], ['export', 'Atlas', path.join(storeDir, 'out')]]) {
      const answer = await runLine(['stores', ...line]);
      expect(answer.code).toBe(7);
      expect(answer.stderr).toContain('has not been scanned here yet');
      expect(answer.stdout).not.toContain('High water');
    }
    expect((await runLine(['stores', 'grep', '--mount', 'Atlas', 'High water'])).stdout).not.toContain('High water');
    scannedAt('2026-01-01T00:00:00.000Z');
    expect((await runLine(['stores', 'show', 'Atlas'])).stdout).toMatch(/\(read, never written\)/);
    expect((await runLine(['stores', 'read', 'Atlas', 'tides.md'])).stdout).toContain('High water');
  });

  it('is read, and searched', async () => {
    expect((await runLine(['stores', 'read', 'Notes', 'chapter-07.md'])).stdout).toContain('Chapter 07');
    expect((await runLine(['stores', 'grep', '--mount', 'Notes', 'Chapter 07', '--json'])).code).toBe(0);
  });
});

describe('docs docker-mounts', () => {
  it('--json is the envelope with the plan as data', async () => {
    const r = await runLine(['docs', 'docker-mounts', '--json']);
    expect(r.code).toBe(0);
    expect(r.json.ok).toBe(true);
    expect(r.json.command).toBe('stores docker-mounts');
    expect(r.json.warnings.map((w) => w.code)).not.toContain('DEPRECATED_ALIAS');
    expect(r.json.data).toEqual({
      binds: [{ hostPath: storeDir, containerPath: storeDir, stores: ['Atlas'] }],
      skipped: [],
      warnings: expect.any(Array),
      unsupported: false,
    });
  });

  it('--format json, the old spelling of --json, is a bad value (exit 2)', async () => {
    const r = await runLine(['docs', 'docker-mounts', '--format', 'json', '--json']);
    expect(r.code).toBe(2);
    expect(r.json.error.code).toBe('BAD_VALUE');
  });

  it('--format args prints only the flags on stdout', async () => {
    const r = await runLine(['docs', 'docker-mounts', '--format', 'args']);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe(`-v\n${storeDir}:${storeDir}\n`);
  });
});

describe('docs read', () => {
  it('prints a text file unchanged in text mode', async () => {
    const r = await runLine(['docs', 'read', 'Notes', 'chapter-07.md']);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('Chapter 07\n');
  });

  it('returns the text as data under --json', async () => {
    const r = await runLine(['docs', 'read', 'Notes', 'chapter-07.md', '--json']);
    expect(r.json.data).toEqual({
      store: { id: NOTES, name: 'Notes' },
      path: 'chapter-07.md',
      fileType: 'markdown',
      source: 'database',
      rendered: false,
      encoding: 'utf8',
      content: 'Chapter 07\n',
    });
  });

  it('returns binary bytes as a blob, with the bytes under --blobs base64', async () => {
    const r = await runLine(['docs', 'read', 'Notes', 'map.webp', '--json']);
    expect(r.json.data.encoding).toBe('binary');
    expect(r.json.data.content).toEqual({ blob: { bytes: 3 } });
    const b = await runLine(['docs', 'read', 'Notes', 'map.webp', '--json', '--blobs', 'base64']);
    expect(b.json.data.content).toEqual({ blob: { bytes: 3, base64: 'AQID' } });
  });

  it('a missing file is NOT_FOUND (3)', async () => {
    const r = await runLine(['docs', 'read', 'Notes', 'nowhere.md', '--json']);
    expect(r.code).toBe(3);
    expect(r.json.error.code).toBe('NOT_FOUND');
  });
});

describe('a document whose entry still holds the text of an earlier version (L184)', () => {
  const stale = () => {
    const db = index();
    db.prepare("UPDATE doc_mount_file_links SET extractedText = 'An old draft', extractionStatus = 'converted' WHERE id = 'l07'").run();
    // An upload kept as bytes: the extracted text is the only text it has.
    db.prepare("UPDATE doc_mount_file_links SET extractedText = 'A chart of the bay' WHERE id = 'limg'").run();
    return db;
  };
  beforeEach(() => { mockOpenIndex = stale; });

  it('docs read --rendered prints the document as it is now', async () => {
    const r = await runLine(['docs', 'read', 'Notes', 'chapter-07.md', '--rendered']);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('Chapter 07\n');
  });

  it('docs grep searches the document as it is now', async () => {
    const found = await runLine(['docs', 'grep', '--mount', 'Notes', 'Chapter 07', '--json']);
    expect(found.json.data.results.map((x) => x.relativePath)).toEqual(['chapter-07.md']);
    const old = await runLine(['docs', 'grep', '--mount', 'Notes', 'old draft', '--json']);
    expect(old.json.data.results).toEqual([]);
  });

  it('a file on disk is read from the disk', async () => {
    fs.writeFileSync(path.join(storeDir, 'tides.md'), 'High water at nine\n');
    mockOpenIndex = () => {
      const db = stale();
      db.prepare("INSERT INTO doc_mount_files VALUES ('fd', 'markdown', 'filesystem', 19, NULL)").run();
      db.prepare(`INSERT INTO doc_mount_file_links (id, fileId, mountPointId, relativePath, fileName, extractedText)
        VALUES ('ld', 'fd', ?, 'tides.md', 'tides.md', 'High water at six')`).run(ATLAS);
      return db;
    };
    const r = await runLine(['docs', 'read', 'Atlas', 'tides.md', '--rendered']);
    expect(r.stdout).toBe('High water at nine\n');
    const old = await runLine(['docs', 'grep', '--mount', 'Atlas', 'at six', '--json']);
    expect(old.json.data.results).toEqual([]);
  });

  it('a file with no text of its own still answers with the extracted one', async () => {
    const r = await runLine(['docs', 'read', 'Notes', 'map.webp', '--rendered']);
    expect(r.stdout).toBe('A chart of the bay');
    const found = await runLine(['docs', 'grep', '--mount', 'Notes', 'the bay', '--json']);
    expect(found.json.data.results.map((x) => x.relativePath)).toEqual(['map.webp']);
  });
});

describe('a text file on disk that is not UTF-8 (L195)', () => {
  const LATIN = Buffer.from('cr\xe8me, two eggs\n', 'latin1');
  beforeEach(() => {
    fs.writeFileSync(path.join(storeDir, 'menu.txt'), LATIN);
    fs.writeFileSync(path.join(storeDir, 'soup.txt'), '\uFEFFcrème \uFFFD\n');
    mockOpenIndex = () => {
      const db = index();
      for (const name of ['menu', 'soup']) {
        db.prepare("INSERT INTO doc_mount_files VALUES (?, 'txt', 'filesystem', 16, NULL)").run(name);
        db.prepare('INSERT INTO doc_mount_file_links (id, fileId, mountPointId, relativePath, fileName) VALUES (?, ?, ?, ?, ?)')
          .run(`l-${name}`, name, ATLAS, `${name}.txt`, `${name}.txt`);
      }
      return db;
    };
  });

  it('is given as binary under --json, with every byte', async () => {
    const r = await runLine(['stores', 'read', 'Atlas', 'menu.txt', '--json', '--blobs', 'base64']);
    expect(r.code).toBe(0);
    expect(r.json.data).toMatchObject({ fileType: 'txt', encoding: 'binary', content: { blob: { bytes: LATIN.length, base64: LATIN.toString('base64') } } });
    expect(validate(loadSchemas().StoreRead, r.json.data)).toEqual([]);
  });

  it('is said to be damaged where text was asked for', async () => {
    const r = await runLine(['stores', 'read', 'Atlas', 'menu.txt', '--rendered', '--json']);
    expect(r.json.data).toMatchObject({ encoding: 'utf8', notUtf8: true, content: 'cr\uFFFDme, two eggs\n' });
    expect(validate(loadSchemas().StoreRead, r.json.data)).toEqual([]);
    const text = await runLine(['stores', 'read', 'Atlas', 'menu.txt', '--rendered']);
    expect(text.code).toBe(0);
    expect(text.stdout).toBe('cr\uFFFDme, two eggs\n');
    expect(text.stderr).toMatch(/menu\.txt is not saved as UTF-8/);
  });

  it('a UTF-8 file is text, with a byte-order mark and a replacement character of its own', async () => {
    for (const more of [[], ['--rendered']]) {
      const r = await runLine(['stores', 'read', 'Atlas', 'soup.txt', '--json', ...more]);
      expect(r.json.data).toMatchObject({ encoding: 'utf8', content: '\uFEFFcrème \uFFFD\n' });
      expect(r.json.data).not.toHaveProperty('notUtf8');
      expect(r.json.warnings ?? []).toEqual([]);
    }
  });
});

describe('store lookup', () => {
  it('an unknown store is NOT_FOUND (3)', async () => {
    const r = await runLine(['docs', 'show', 'Nonesuch']);
    expect(r.code).toBe(3);
    expect(r.stderr).toContain('Error: No mount point found with name "Nonesuch"');
  });

  it('an ambiguous store is AMBIGUOUS (4) with the candidates', async () => {
    mockOpenIndex = () => index({ twin: true });
    const r = await runLine(['docs', 'show', 'NOTES', '--json']);
    expect(r.code).toBe(4);
    expect(r.json.error.code).toBe('AMBIGUOUS');
    expect(r.json.error.hint).toBe('Pass the UUID instead.');
    expect(r.json.error.candidates.map((c) => c.id).sort()).toEqual([NOTES, TWIN].sort());
  });
});

describe('stores status', () => {
  it('counts every editable text file type as text-native and other types as non-text', async () => {
    const db = index();
    const file = db.prepare('INSERT INTO doc_mount_files VALUES (?, ?, ?, ?, ?)');
    const link = db.prepare(
      'INSERT INTO doc_mount_file_links (id, fileId, mountPointId, relativePath, lastModified, updatedAt, fileName) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    for (const [i, fileType] of ['txt', 'json', 'jsonl', 'pdf'].entries()) {
      const name = `extra-${i}.${fileType}`;
      file.run(`fextra${i}`, fileType, 'database', 10, null);
      link.run(`lextra${i}`, `fextra${i}`, NOTES, name, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z', name);
    }
    mockOpenIndex = () => db;

    const r = await runLine(['stores', 'status', '--mount', 'Notes', '--json']);
    expect(r.code).toBe(0);
    expect(r.json.data.mounts[0].files).toMatchObject({
      'text-native': 63,
      'non-text-total': 2,
    });
  });
});

describe('the data matches the schemas the catalogue names', () => {
  it.each([
    [['docs', 'list'], 'StoreList'],
    [['docs', 'files', 'Notes'], 'StoreFiles'],
    [['docs', 'find', 'chapter'], 'StoreFind'],
    [['docs', 'docker-mounts'], 'DockerMountPlan'],
    [['docs', 'read', 'Notes', 'chapter-07.md'], 'StoreRead'],
    [['docs', 'read', 'Notes', 'map.webp'], 'StoreRead'],
    [['docs', 'show', 'Notes'], 'StoreShow'],
    [['docs', 'ls', 'Notes'], 'StoreLs'],
    [['docs', 'tree', 'Notes'], 'StoreTree'],
    [['docs', 'grep', 'Chapter 1'], 'StoreGrep'],
    [['docs', 'status'], 'StoreStatus'],
  ])('%j', async (argv, schema) => {
    const r = await runLine([...argv, '--json']);
    expect(r.code).toBe(0);
    expect(validate(loadSchemas()[schema], r.json.data)).toEqual([]);
  });
});
