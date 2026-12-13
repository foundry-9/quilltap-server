/**
 * @jest-environment node
 *
 * `quilltap characters archives` and the archived form of `characters export`
 * read an archive bundle from `files/<archiveFileId>/` and its `bundle.json`
 * sidecar (refactor 4.17 Phase 11), never a `files` row: the table is gone.
 * Runs the verbs in-process against a plaintext temporary instance on the
 * real driver.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const QUILLTAP_PKG = path.join(__dirname, '..', '..', '..', '..', 'packages', 'quilltap');
const dbCommands = require(path.join(QUILLTAP_PKG, 'lib', 'db-commands'));
const output = require(path.join(QUILLTAP_PKG, 'lib', 'cli', 'output'));
const { parse } = require(path.join(QUILLTAP_PKG, 'lib', '__tests__', 'helpers', 'invoke'));

function loadDriver() {
  try {
    return require(path.join(QUILLTAP_PKG, 'node_modules', 'better-sqlite3-multiple-ciphers'));
  } catch {
    return require(path.join(QUILLTAP_PKG, '..', '..', 'node_modules', 'better-sqlite3'));
  }
}

const HELD = '00000000-0000-4000-8000-0000000000a1';
const LOOSE = '00000000-0000-4000-8000-0000000000b2';
const MISSING = '00000000-0000-4000-8000-0000000000c3';
// A bundle from before archive encryption: plaintext NDJSON, passed through.
const PLAINTEXT_BUNDLE = Buffer.from('{"kind":"__envelope__","format":"qtap-ndjson"}\n');

let instanceDir;
let dataDir;
let filesDir;
let dbPath;

function placeBundle(id, createdAt, { sidecar = true } = {}) {
  const dir = path.join(filesDir, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'character-archive.qtap'), PLAINTEXT_BUNDLE);
  if (sidecar) {
    fs.writeFileSync(path.join(dir, 'bundle.json'), JSON.stringify({
      id,
      sha256: 'a'.repeat(64),
      size: PLAINTEXT_BUNDLE.length,
      originalFilename: `${createdAt.replace(/[:.]/g, '-')}-character-archive.qtap`,
      mimeType: 'application/octet-stream',
      createdAt,
      updatedAt: createdAt,
    }));
  }
}

beforeAll(() => {
  const Database = loadDriver();
  instanceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-archives-'));
  dataDir = path.join(instanceDir, 'data');
  filesDir = path.join(instanceDir, 'files');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(filesDir, { recursive: true });
  dbPath = path.join(dataDir, 'quilltap.db');
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE characters (id TEXT PRIMARY KEY, name TEXT NOT NULL, archivedAt TEXT, archiveFileId TEXT,
      characterDocumentMountPointId TEXT);
  `);
  const ch = db.prepare('INSERT INTO characters VALUES (?, ?, ?, ?, NULL)');
  ch.run('c-held', 'Wilhelmina Thorne', '2026-11-02T00:00:00.000Z', HELD);
  ch.run('c-missing', 'Augustus Pell', '2026-11-03T00:00:00.000Z', MISSING);
  ch.run('c-live', 'Percival Mott', null, null);
  db.close();

  placeBundle(HELD, '2026-11-02T00:00:00.000Z');
  placeBundle(LOOSE, '2026-10-01T00:00:00.000Z');
  // Bytes with no record: neither listed nor exportable.
  placeBundle(MISSING, '2026-11-03T00:00:00.000Z', { sidecar: false });
  // Not a bundle directory at all.
  fs.mkdirSync(path.join(filesDir, '_thumbnails'));
});

afterAll(() => {
  fs.rmSync(instanceDir, { recursive: true, force: true });
});

afterEach(() => {
  output.resetCurrent();
});

function ctx() {
  const Database = loadDriver();
  return {
    dataDir,
    pepper: null,
    openMain: () => new Database(dbPath, { readonly: true }),
    openMounts: () => { throw new Error('no mount index here'); },
  };
}

async function run(argv) {
  const parsed = parse([...argv, '--json']);
  output.setCurrent(output.createOutput({ json: true }));
  const value = await dbCommands.runVerb(parsed.entry.handler[1], parsed, ctx());
  return output.isResult(value) ? value.data : value;
}

describe('characters archives', () => {
  it('lists bundles from their sidecars, flags loose bundles and held ids with no sidecar', async () => {
    const data = await run(['characters', 'archives']);

    expect(data.archivedCharacters.map((c) => c.id)).toEqual(['c-missing', 'c-held']);
    expect(data.bundles).toEqual([
      {
        id: HELD,
        originalFilename: '2026-11-02T00-00-00-000Z-character-archive.qtap',
        storageKey: `${HELD}/character-archive.qtap`,
        size: PLAINTEXT_BUNDLE.length,
        createdAt: '2026-11-02T00:00:00.000Z',
      },
      expect.objectContaining({ id: LOOSE }),
    ]);
    expect(data.looseBundles.map((b) => b.id)).toEqual([LOOSE]);
    expect(data.missingBundles).toEqual([MISSING]);
  });
});

describe('characters export (archived)', () => {
  it('reads the bundle named by the sidecar, offline', async () => {
    const outPath = path.join(instanceDir, 'held.qtap');
    const data = await run(['characters', 'export', 'Wilhelmina', '--out', outPath]);

    expect(data).toMatchObject({ character: { id: 'c-held' }, source: 'archive', bytes: PLAINTEXT_BUNDLE.length });
    expect(fs.readFileSync(outPath).equals(PLAINTEXT_BUNDLE)).toBe(true);
  });

  it('says plainly when the bundle has no sidecar', async () => {
    await expect(run(['characters', 'export', 'Augustus', '--out', path.join(instanceDir, 'missing.qtap')]))
      .rejects.toThrow(/bundle\.json\) is missing or unreadable/);
  });
});
