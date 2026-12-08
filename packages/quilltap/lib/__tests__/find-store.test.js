/**
 * The CLI finds a document store the way the server does (#510).
 *
 * `findStore(db, spec)` (`db-helpers.js`) loads `doc_mount_points` and asks
 * the server's own `matchStoreRef`, from the core bundle: the current name
 * (folded by `foldStoreName`, so any letter's case and surrounding space),
 * then the id, then a name the store used to carry. Before it, the CLI
 * matched names with SQLite's `LOWER`, which folds ASCII letters only and
 * trims nothing, so "émile notes" did not find "Émile Notes". Two stores whose
 * names fold alike are reported as ambiguous before any match is tried.
 *
 * Replaces `find-mount-by-former-name.test.js`: the former-name cases are here.
 *
 * @jest-environment node
 */

'use strict';

const path = require('path');

// The real driver, by absolute path: jest maps the bare specifier to a mock.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

// `docs show` runs against an in-memory mount index; everything else in
// db-helpers is the real thing, `findStore` included.
let mockOpenIndex;
jest.mock('../db-helpers', () => ({
  ...jest.requireActual('../db-helpers'),
  resolveDataDirAndPassphrase: () => ({ dataDir: '/nowhere', passphrase: '' }),
  printDefaultInstanceHint: () => {},
  loadDbKey: async () => null,
  openMountIndexDb: () => mockOpenIndex(),
}));

const { findStore } = require('../db-helpers');
const { invoke } = require('./helpers/invoke');

const EMILE = '0a1b2c3d-0000-4000-8000-000000000001';
const LORE = '0a1b2c3d-0000-4000-8000-000000000002';

function createIndex({ withFormerNames = true } = {}) {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE doc_mount_points (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    ${withFormerNames ? "formerNames TEXT NOT NULL DEFAULT '[]'," : ''}
    mountType TEXT NOT NULL DEFAULT 'filesystem',
    enabled INTEGER NOT NULL DEFAULT 1
  )`);
  // The server's own unique index: NOCASE folds ASCII letters only.
  db.exec('CREATE UNIQUE INDEX idx_doc_mount_points_name_nocase ON doc_mount_points (name COLLATE NOCASE)');
  return db;
}

function insert(db, id, name, formerNames) {
  if (formerNames === undefined) {
    db.prepare('INSERT INTO doc_mount_points (id, name) VALUES (?, ?)').run(id, name);
  } else {
    db.prepare('INSERT INTO doc_mount_points (id, name, formerNames) VALUES (?, ?, ?)').run(id, name, formerNames);
  }
}

describe('findStore', () => {
  let db;
  beforeEach(() => {
    db = createIndex();
  });
  afterEach(() => db.close());

  it('finds a store by its name in any case', () => {
    insert(db, LORE, 'Lore');
    expect(findStore(db, 'lore')).toEqual({ store: expect.objectContaining({ id: LORE, name: 'Lore' }), via: 'name' });
    expect(findStore(db, 'LORE').store.id).toBe(LORE);
  });

  it('folds non-ASCII letters as the server does', () => {
    insert(db, EMILE, 'Émile Notes');
    expect(findStore(db, 'émile notes')).toEqual({ store: expect.objectContaining({ id: EMILE }), via: 'name' });
    expect(findStore(db, 'ÉMILE NOTES').store.id).toBe(EMILE);
  });

  it('ignores space around the name, on either side', () => {
    insert(db, EMILE, 'Émile Notes');
    insert(db, LORE, ' Lore ');
    expect(findStore(db, '  Émile Notes ').store.id).toBe(EMILE);
    expect(findStore(db, 'lore').store.id).toBe(LORE);
  });

  it('finds a store by its id', () => {
    insert(db, LORE, 'Lore');
    expect(findStore(db, LORE)).toEqual({ store: expect.objectContaining({ id: LORE }), via: 'id' });
  });

  it('returns the whole row', () => {
    insert(db, LORE, 'Lore');
    expect(findStore(db, 'Lore').store).toEqual({ id: LORE, name: 'Lore', formerNames: '[]', mountType: 'filesystem', enabled: 1 });
  });

  it('reports two stores whose names fold alike as ambiguous, before any match', () => {
    // Distinct to SQLite's NOCASE index, one name to the server.
    insert(db, EMILE, 'Émile Notes');
    insert(db, LORE, 'émile Notes');
    const found = findStore(db, 'émile notes');
    expect(found.store).toBeUndefined();
    expect(found.ambiguous.map((r) => r.id).sort()).toEqual([EMILE, LORE]);
  });

  it('counts padded names as the same name when judging ambiguity', () => {
    insert(db, EMILE, 'Notes');
    insert(db, LORE, 'notes ');
    expect(findStore(db, 'NOTES').ambiguous).toHaveLength(2);
  });

  it('prefers the current holder of a name over a store that used to carry it', () => {
    insert(db, EMILE, 'Novel', JSON.stringify(['Lore']));
    insert(db, LORE, 'Lore');
    expect(findStore(db, 'Lore')).toEqual({ store: expect.objectContaining({ id: LORE }), via: 'name' });
  });

  it('finds nothing for a name no store holds or held', () => {
    insert(db, LORE, 'Lore');
    expect(findStore(db, 'Nonesuch')).toBeNull();
    expect(findStore(db, '   ')).toBeNull();
  });

  // The former-name cases, from find-mount-by-former-name.test.js.
  it('finds the store that used to carry the name, ignoring case and surrounding space', () => {
    insert(db, EMILE, 'Novel', JSON.stringify(['Novel Drafts']));
    insert(db, LORE, 'Lore', '[]');
    expect(findStore(db, '  novel drafts ')).toEqual({
      store: expect.objectContaining({ id: EMILE, name: 'Novel' }),
      via: 'former-name',
    });
  });

  it('finds a former name in another case outside ASCII', () => {
    insert(db, EMILE, 'Novel', JSON.stringify(['Émile Notes']));
    expect(findStore(db, 'émile notes').via).toBe('former-name');
  });

  it('matches neither store when two claim one former name', () => {
    insert(db, EMILE, 'One', JSON.stringify(['Shared']));
    insert(db, LORE, 'Two', JSON.stringify(['shared']));
    expect(findStore(db, 'Shared')).toBeNull();
  });

  it('reads a malformed column as no former names', () => {
    insert(db, EMILE, 'Novel', 'not json');
    insert(db, LORE, 'Lore', JSON.stringify({ not: 'an array' }));
    expect(findStore(db, 'Novel Drafts')).toBeNull();
    expect(findStore(db, 'Novel').store.id).toBe(EMILE);
  });

  it('finds by name and id in a database from before stores kept their former names', () => {
    const old = createIndex({ withFormerNames: false });
    insert(old, EMILE, 'Novel');
    expect(findStore(old, 'Novel Drafts')).toBeNull();
    expect(findStore(old, 'novel').store.id).toBe(EMILE);
    expect(findStore(old, EMILE).store.id).toBe(EMILE);
    old.close();
  });
});

describe('docs show finds the store by the name the app would accept', () => {
  let stdout;
  let stderr;

  function showIndex() {
    const db = createIndex();
    for (const t of ['doc_mount_file_links', 'doc_mount_chunks', 'doc_mount_blobs', 'doc_mount_documents']) {
      db.exec(`CREATE TABLE ${t} (id TEXT PRIMARY KEY, mountPointId TEXT, fileId TEXT)`);
    }
    insert(db, EMILE, 'Émile Notes');
    return db;
  }

  beforeEach(() => {
    stdout = [];
    stderr = [];
    mockOpenIndex = showIndex;
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation((...a) => { stderr.push(a.join(' ')); });
    jest.spyOn(process.stdout, 'write').mockImplementation((s) => { stdout.push(String(s)); return true; });
    jest.spyOn(process, 'exit').mockImplementation((code) => { throw new Error(`exit:${code}`); });
  });
  afterEach(() => jest.restoreAllMocks());

  it.each([['Émile Notes'], ['émile notes'], [' Émile Notes '], ['ÉMILE NOTES']])('docs show %p', async (spec) => {
    // --json is global: the record is the handler's data (the envelope's `data`).
    const data = await invoke(['docs', 'show', '--json', spec]);
    expect(stderr).toEqual([]);
    expect(stdout).toEqual([]);
    expect(data).toMatchObject({ id: EMILE, name: 'Émile Notes' });
  });

  it('lists both stores and stops when the name is ambiguous', async () => {
    mockOpenIndex = () => {
      const db = showIndex();
      insert(db, LORE, 'émile Notes');
      return db;
    };
    // An ambiguous name is AMBIGUOUS (exit 4), the matches its candidates.
    const err = await invoke(['docs', 'show', '--json', 'émile notes']).then(() => null, (e) => e);
    expect(err).toMatchObject({ code: 'AMBIGUOUS', exitCode: 4, hint: 'Pass the UUID instead.' });
    expect(err.message.split('\n')[0]).toBe('Ambiguous mount name "émile notes" matches multiple mounts:');
    expect(err.message).toContain(EMILE);
    expect(err.message).toContain(LORE);
    expect(err.candidates.map((c) => c.id).sort()).toEqual([EMILE, LORE].sort());
    expect(stdout).toEqual([]);
  });
});
