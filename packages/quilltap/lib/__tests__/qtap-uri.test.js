/**
 * The CLI's `qtap://` codec is the server's own (`lib/doc-edit/qtap-uri.ts`),
 * from the core bundle: the CLI keeps no copy of the grammar. These cases
 * mirror the server codec's tests (§3.4 / §2.3) — same grammar, same encoding.
 *
 * The producer rule comes with it (#504): a store whose name is a reserved
 * authority (`self`, `project`, `general`, in any case) is printed by its id,
 * as one with an ambiguous name is, because the server reads
 * `qtap://Project/…` as the chat's project scope, not as the store.
 *
 * @jest-environment node
 */

'use strict';

const path = require('path');

// The real driver, by absolute path: jest maps the bare specifier to a mock.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

// `docs files` runs against an in-memory mount index; the rest of db-helpers
// is real.
let mockOpenIndex;
jest.mock('../db-helpers', () => ({
  ...jest.requireActual('../db-helpers'),
  resolveDataDirAndPassphrase: () => ({ dataDir: '/nowhere', passphrase: '' }),
  printDefaultInstanceHint: () => {},
  loadDbKey: async () => null,
  openMountIndexDb: () => mockOpenIndex(),
}));

const {
  isQtapUri,
  parseQtapUri,
  formatQtapUri,
  formatDocStoreUri,
  QtapUriError,
} = require('../cli-core.generated');
const { invoke } = require('./helpers/invoke');

describe('CLI isQtapUri', () => {
  it('accepts qtap:// (case-insensitive), rejects others', () => {
    expect(isQtapUri('qtap://self/x.md')).toBe(true);
    expect(isQtapUri('QTAP://self/x.md')).toBe(true);
    expect(isQtapUri('https://x')).toBe(false);
    expect(isQtapUri('self/x')).toBe(false);
    expect(isQtapUri(undefined)).toBe(false);
  });
});

describe('CLI parseQtapUri — worked examples', () => {
  it('self vault', () => {
    expect(parseQtapUri('qtap://self/Mail/a.md')).toEqual({
      scope: 'document_store',
      mountPoint: 'self',
      path: 'Mail/a.md',
    });
  });

  it('encoded name with space + colon', () => {
    const p = parseQtapUri('qtap://Project%20Files%3A%20Voyages/Knowledge/x.md');
    expect(p.mountPoint).toBe('Project Files: Voyages');
    expect(p.path).toBe('Knowledge/x.md');
  });

  it('UUID authority', () => {
    expect(parseQtapUri('qtap://550e8400-e29b-41d4-a716-446655440000/n/t.md').mountPoint).toBe(
      '550e8400-e29b-41d4-a716-446655440000'
    );
  });

  it('project + general scopes', () => {
    expect(parseQtapUri('qtap://project/Outline.md')).toEqual({ scope: 'project', path: 'Outline.md' });
    expect(parseQtapUri('qtap://general/S/intro.md')).toEqual({ scope: 'general', path: 'S/intro.md' });
  });

  it('fragment heading + level', () => {
    expect(parseQtapUri('qtap://self/Backstory.md#Childhood:2')).toEqual({
      scope: 'document_store',
      mountPoint: 'self',
      path: 'Backstory.md',
      heading: 'Childhood',
      level: 2,
    });
  });

  it('store root, with and without trailing slash', () => {
    expect(parseQtapUri('qtap://self/').path).toBe('');
    expect(parseQtapUri('qtap://self').path).toBe('');
  });

  it('reserved words win, case-insensitively', () => {
    expect(parseQtapUri('qtap://SELF/x').mountPoint).toBe('self');
    expect(parseQtapUri('qtap://Project/x').scope).toBe('project');
  });
});

describe('CLI parseQtapUri — errors', () => {
  it('NOT_A_QTAP_URI / EMPTY_AUTHORITY / BAD_LEVEL', () => {
    expect(() => parseQtapUri('https://x')).toThrow(QtapUriError);
    expect(() => parseQtapUri('qtap:///foo')).toThrow(/empty authority/i);
    expect(() => parseQtapUri('qtap://self/x#H:0')).toThrow(/level/i);
    expect(() => parseQtapUri('qtap://self/x#H:x')).toThrow(/level/i);
  });
});

describe('CLI formatQtapUri — canonical', () => {
  it('encodes colon as %3A and spaces as %20', () => {
    expect(
      formatQtapUri({ scope: 'document_store', mountPoint: 'A: B', path: 'c d.md' })
    ).toBe('qtap://A%3A%20B/c%20d.md');
  });

  it('store root has trailing slash', () => {
    expect(formatQtapUri({ scope: 'document_store', mountPoint: 'self', path: '' })).toBe('qtap://self/');
  });

  it('formatDocStoreUri builds a store URI', () => {
    expect(formatDocStoreUri({ mountPointName: 'My Store', mountPointId: 'id-1', path: 'a/b.md' })).toBe(
      'qtap://My%20Store/a/b.md'
    );
    expect(formatDocStoreUri({ mountPointName: 'My Store', mountPointId: 'id-1', path: '' })).toBe('qtap://My%20Store/');
  });

  it('formatDocStoreUri prints the id for an ambiguous name', () => {
    expect(
      formatDocStoreUri({ mountPointName: 'My Store', mountPointId: 'id-1', path: 'a.md', nameIsAmbiguous: true })
    ).toBe('qtap://id-1/a.md');
  });
});

describe('CLI round-trip', () => {
  const cases = [
    ['qtap://self/Mail/a.md', 'qtap://self/Mail/a.md'],
    ['qtap://Project%20Files:%20Voyages/k.md', 'qtap://Project%20Files%3A%20Voyages/k.md'],
    ['qtap://project/Outline.md', 'qtap://project/Outline.md'],
    ['qtap://self', 'qtap://self/'],
  ];
  it.each(cases)('%s → %s', (input, expected) => {
    expect(formatQtapUri(parseQtapUri(input))).toBe(expected);
  });
});

describe('a store named Project prints its id (#504)', () => {
  const STORE_ID = '0a1b2c3d-0000-4000-8000-0000000000aa';

  it.each([['Project'], ['project'], ['General'], ['SELF'], [' Project ']])(
    'formatDocStoreUri for a store named %p uses the id, and the address parses back to the store',
    (name) => {
      const uri = formatDocStoreUri({ mountPointName: name, mountPointId: STORE_ID, path: 'plan.md' });
      expect(uri).toBe(`qtap://${STORE_ID}/plan.md`);
      expect(parseQtapUri(uri)).toEqual({ scope: 'document_store', mountPoint: STORE_ID, path: 'plan.md' });
    }
  );

  describe('docs files --json', () => {
    let stdout;

    function index(storeName) {
      const db = new Database(':memory:');
      db.exec(`
        CREATE TABLE doc_mount_points (id TEXT PRIMARY KEY, name TEXT NOT NULL, formerNames TEXT NOT NULL DEFAULT '[]',
          mountType TEXT NOT NULL DEFAULT 'filesystem', enabled INTEGER NOT NULL DEFAULT 1);
        CREATE TABLE doc_mount_files (id TEXT PRIMARY KEY, fileType TEXT, source TEXT, fileSizeBytes INTEGER);
        CREATE TABLE doc_mount_file_links (id TEXT PRIMARY KEY, fileId TEXT, mountPointId TEXT, relativePath TEXT,
          chunkCount INTEGER, conversionStatus TEXT);
      `);
      db.prepare('INSERT INTO doc_mount_points (id, name) VALUES (?, ?)').run(STORE_ID, storeName);
      db.exec("INSERT INTO doc_mount_files VALUES ('f1', 'markdown', 'filesystem', 10)");
      db.prepare("INSERT INTO doc_mount_file_links VALUES ('l1', 'f1', ?, 'plan.md', 0, 'none')").run(STORE_ID);
      return db;
    }

    beforeEach(() => {
      stdout = [];
      jest.spyOn(console, 'log').mockImplementation(() => {});
      jest.spyOn(console, 'error').mockImplementation(() => {});
      jest.spyOn(process.stdout, 'write').mockImplementation((s) => { stdout.push(String(s)); return true; });
      jest.spyOn(process, 'exit').mockImplementation((code) => { throw new Error(`exit:${code}`); });
    });
    afterEach(() => jest.restoreAllMocks());

    it('prints the id for a store named Project', async () => {
      mockOpenIndex = () => index('Project');
      // --json is global: the rows are the handler's data (the envelope's `data`).
      const [row] = await invoke(['docs', 'files', '--json', 'Project']);
      expect(stdout).toEqual([]);
      expect(row.uri).toBe(`qtap://${STORE_ID}/plan.md`);
      expect(parseQtapUri(row.uri).scope).toBe('document_store');
    });

    it('prints the name for an ordinary store', async () => {
      mockOpenIndex = () => index('Project Notes');
      const rows = await invoke(['docs', 'files', '--json', 'Project Notes']);
      expect(rows[0].uri).toBe('qtap://Project%20Notes/plan.md');
    });
  });
});
