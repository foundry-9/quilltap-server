/**
 * `quilltap memories` through the output module and the exit-code table
 * (spec 4.17 CLI surface, §5.4): a dangling link is PROBLEMS_FOUND (exit 8)
 * with the report as `error.details`; a stopped server is exit 6; a list
 * carries `page`; `status` without --character prints one row per holder.
 *
 * The database is a stand-in that answers the handful of queries each verb
 * issues; the graph scanners are stubbed to report what each case needs.
 *
 * @jest-environment node
 */

'use strict';

const HOLDER = '11111111-2222-3333-4444-555555555555';
const MEMORY = 'aaaaaaaa-1111-2222-3333-444455556666';

let scan = { danglingEdges: 0 };

jest.mock('../native-modules', () => ({ ensureDatabaseNativeModule: () => {} }));
jest.mock('../graph-integrity', () => ({
  loadMemoryIds: () => new Set(),
  memoryColumns: () => new Set(),
  scanDanglingEdges: () => ({
    nodes: 3, withLinks: 1, isolated: 2, totalEdges: 2, avgDegree: 2, maxDegree: 2,
    danglingEdges: scan.danglingEdges,
  }),
  scanDigestIntegrity: () => ({ consolidatedFrom: { links: 0, digests: 0 }, supersededBy: 0, missingEmbeddings: 1 }),
}));

function memoryRow() {
  return {
    id: MEMORY, characterId: HOLDER, aboutCharacterId: HOLDER, chatId: null, projectId: null,
    sourceMessageId: null, content: 'A brass key.', summary: 'The key', keywords: '[]', tags: '[]',
    importance: 0.5, reinforcedImportance: 0.6, reinforcementCount: 1, lastReinforcedAt: null,
    lastAccessedAt: null, source: 'MANUAL', tier: 'hot', supersededById: null, consolidatedFrom: '[]',
    consolidatedAt: null, keystone: 0, relatedMemoryIds: '[]', createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z', hasEmbedding: 1, holderName: 'Ottoline', aboutCharName: 'Ottoline',
    chatTitle: null, projectName: null,
  };
}

/** Every statement the stand-in database was asked to prepare. */
const preparedSql = [];

const fakeDb = {
  prepare(sql) {
    preparedSql.push(sql);
    return {
      all: () => {
        if (/PRAGMA/.test(sql)) return [{ name: 'tier' }, { name: 'keystone' }];
        if (/FROM characters c|FROM \(SELECT DISTINCT characterId/.test(sql)) return [{ id: HOLDER, name: 'Ottoline', cnt: 3 }];
        if (/background_jobs/.test(sql)) return [];
        if (/SELECT id, summary, reinforcedImportance\s+FROM memories/.test(sql)) return [];
        if (/SELECT id FROM memories WHERE LOWER\(id\) LIKE/.test(sql)) return [{ id: MEMORY }];
        return [memoryRow()];
      },
      get: () => {
        if (/COUNT\(\*\) AS n/.test(sql)) return { n: 3 };
        if (/COUNT\(\*\) AS total/.test(sql)) {
          return { total: 3, auto: 2, manual: 1, selfRef: 3, aboutOthers: 0, legacy: 0, withEmbedding: 2, withoutEmbedding: 1 };
        }
        if (/SUM\(CASE WHEN COALESCE\(tier/.test(sql)) return { hot: 3, cold: 0, consolidated: 0 };
        return memoryRow();
      },
    };
  },
  close() {},
};

jest.mock('../db-helpers', () => ({
  ...jest.requireActual('../db-helpers'),
  resolveDataDirAndPassphrase: () => ({ dataDir: '/nonexistent/quilltap-test', passphrase: '', source: 'data-dir-flag' }),
  loadDbKey: async () => null,
  openMainDb: () => fakeDb,
  openMountIndexDb: () => fakeDb,
}));

const { runLine } = require('./helpers/invoke');
const { fetchWithStatus, jsonResponse } = require('./helpers/server-stub');
const { validate } = require('./helpers/schema-validate');
const { loadSchemas } = require('../cli/catalogue/schemas');
const { loadCatalogue } = require('../cli/catalogue');

/** The problems of `data` against the output schema of `command`. */
function schemaProblems(command, data) {
  return validate(loadSchemas()[loadCatalogue().byName.get(command).output], data);
}

const D = ['-d', '/nonexistent/quilltap-test'];

beforeEach(() => {
  scan = { danglingEdges: 0 };
  // No server answers: the connection is refused.
  global.fetch = jest.fn(async () => {
    const err = new TypeError('fetch failed');
    err.cause = { code: 'ECONNREFUSED' };
    throw err;
  });
});

afterEach(() => {
  delete global.fetch;
  jest.restoreAllMocks();
});

describe('memories validate', () => {
  it('exits 0 with the report as data when the graph is clean', async () => {
    const r = await runLine(['memories', 'validate', '--json', ...D]);
    expect(r.code).toBe(0);
    expect(r.json.ok).toBe(true);
    expect(r.json.data.totals.danglingEdges).toBe(0);
    expect(r.json.warnings.map((w) => w.code)).toContain('MISSING_EMBEDDINGS');
    expect(schemaProblems('memories validate', r.json.data)).toEqual([]);
  });

  it('a dangling link is PROBLEMS_FOUND (exit 8), the report in error.details', async () => {
    scan = { danglingEdges: 2 };
    const r = await runLine(['memories', 'validate', '--json', ...D]);
    expect(r.code).toBe(8);
    expect(r.json.ok).toBe(false);
    expect(r.json.error.code).toBe('PROBLEMS_FOUND');
    expect(r.json.error.details.totals.danglingEdges).toBe(2);
    expect(r.json.error.details.scanned).toBe('all');
  });

  it('prints the report in text mode, then the error on stderr', async () => {
    scan = { danglingEdges: 2 };
    const r = await runLine(['memories', 'validate', ...D]);
    expect(r.code).toBe(8);
    expect(r.stdout).toContain('Scanned 1 holders: 3 memories, 2 edges, 2 dangling');
    expect(r.stdout).not.toContain('Warning:');
    expect(r.stderr).toContain('Warning: 1 memories have no embedding');
    expect(r.stderr).toContain('Error: 2 dangling memory links');
  });

  it('--write without --repair is a usage error (exit 2)', async () => {
    const r = await runLine(['memories', 'validate', '--write', ...D]);
    expect(r.code).toBe(2);
  });

  it('--repair with no server is exit 6', async () => {
    const r = await runLine(['memories', 'validate', '--repair', '--json', ...D]);
    expect(r.code).toBe(6);
    expect(r.json.error.code).toBe('SERVER_NOT_RUNNING');
  });
});

describe('memories status', () => {
  it('prints one summary row per holder without --character', async () => {
    const r = await runLine(['memories', 'status', ...D]);
    expect(r.code).toBe(0);
    const lines = r.stdout.trim().split('\n');
    expect(lines).toHaveLength(3); // header, rule, one holder
    expect(lines[0]).toMatch(/^holder\s+id\s+total/);
    expect(lines[2]).toMatch(/^Ottoline\s+11111111\s+3\s/);
    expect(r.stdout).not.toContain('Top by reinforcedImportance');
  });

  it('prints the holder in full with --character', async () => {
    const r = await runLine(['memories', 'status', '--character', HOLDER, ...D]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('Holder: ');
    expect(r.stdout).toContain('Total memories:        3');
  });

  it('summarises each holder under --json too, without --character', async () => {
    const r = await runLine(['memories', 'status', '--json', ...D]);
    expect(r.code).toBe(0);
    expect(r.json.data.holders[0]).toMatchObject({ holder: { id: HOLDER }, total: 3 });
    expect(r.json.data.holders[0].counts).toBeUndefined();
    expect(schemaProblems('memories status', r.json.data)).toEqual([]);
  });

  it('carries the holder in full under --json with --character', async () => {
    const r = await runLine(['memories', 'status', '--character', HOLDER, '--json', ...D]);
    expect(r.code).toBe(0);
    // The stand-in database resolves the character to its own row.
    expect(r.json.data.holders).toHaveLength(1);
    expect(r.json.data.holders[0]).toMatchObject({ counts: { total: 3 }, aboutDistribution: expect.any(Object) });
    // The schema check of the full shape is in output-schemas.integration.test.js
    // (this stand-in database's character row carries no name).
  });
});

describe('memories ls', () => {
  it('returns { sort, count, memories } with a page', async () => {
    const r = await runLine(['memories', 'ls', '--json', '--limit', '1', ...D]);
    expect(r.code).toBe(0);
    expect(Object.keys(r.json.data)).toEqual(['sort', 'count', 'memories']);
    expect(r.json.page).toEqual({ limit: 1, offset: 0, returned: 1, total: 3, more: true, next: { offset: 1 } });
    expect(schemaProblems('memories ls', r.json.data)).toEqual([]);
  });
});

describe('memories find --in (#565)', () => {
  beforeEach(() => {
    preparedSql.length = 0;
  });

  it('searches the summary only when --in is not given, as its help says', async () => {
    const flag = loadCatalogue().byName.get('memories find').flags.find((f) => f.name === 'in');
    expect(flag.summary).toMatch(/default summary/);
    const r = await runLine(['memories', 'find', 'key', '--json', ...D]);
    expect(r.code).toBe(0);
    expect(r.json.data.in).toBe('summary');
    const search = preparedSql.filter((sql) => /m\.summary LIKE \?/.test(sql));
    expect(search.length).toBeGreaterThan(0);
    expect(search.some((sql) => /m\.content LIKE \?/.test(sql))).toBe(false);
  });

  it('--in both searches the summary and the content', async () => {
    const r = await runLine(['memories', 'find', 'key', '--in', 'both', '--json', ...D]);
    expect(r.code).toBe(0);
    expect(r.json.data.in).toBe('both');
    expect(preparedSql.some((sql) => /m\.summary LIKE \? OR m\.content LIKE \?/.test(sql))).toBe(true);
  });
});

describe('memories show', () => {
  it('returns the memory with its related graph', async () => {
    const r = await runLine(['memories', 'show', MEMORY, '--json', ...D]);
    expect(r.code).toBe(0);
    expect(r.json.page).toBeUndefined();
    expect(r.json.data.id).toBe(MEMORY);
    expect(schemaProblems('memories show', r.json.data)).toEqual([]);
  });
});

describe('memories keystone', () => {
  it('with --dry-run says what would change, as data', async () => {
    const r = await runLine(['memories', 'keystone', MEMORY, '--dry-run', '--json', ...D]);
    expect(r.code).toBe(0);
    expect(r.json.data).toEqual({ id: MEMORY, keystone: false, wouldBe: true, changed: false, dryRun: true });
    expect(schemaProblems('memories keystone', r.json.data)).toEqual([]);
  });

  it('without --write or --dry-run changes nothing and exits 2, the preview in the error (§5.5)', async () => {
    const r = await runLine(['memories', 'keystone', MEMORY, '--json', ...D]);
    expect(r.code).toBe(2);
    expect(r.json.error.code).toBe('WRITE_REQUIRED');
    expect(r.json.error.details).toEqual({ id: MEMORY, keystone: false, wouldBe: true, changed: false });
  });

  it('with --write and no server is exit 6', async () => {
    const r = await runLine(['memories', 'keystone', MEMORY, '--write', ...D]);
    expect(r.code).toBe(6);
    // No lock names a server for the instance, and no port was given.
    expect(r.stderr).toContain('Error: No Quilltap server is running for instance');
  });
});

describe('memories grep --semantic', () => {
  it('without --character is a usage error (exit 2)', async () => {
    const r = await runLine(['memories', 'grep', 'key', '--semantic', '--json', ...D]);
    expect(r.code).toBe(2);
    expect(r.json.error.code).toBe('MISSING_ARGUMENT');
  });

  it('with no server is exit 6', async () => {
    const r = await runLine(['memories', 'grep', 'key', '--semantic', '--character', HOLDER, ...D]);
    expect(r.code).toBe(6);
  });

  it.each([
    [{ error: 'Embedding dimension mismatch: query 768, stored 1536' }],
    [{ error: 'No embedding provider is configured', code: 'EMBEDDING_FAILED' }],
  ])('an embedding failure (a server 400) is exit 1, as docs has it: %j', async (body) => {
    // The server at --port reports no lock (the stand-in instance has none to
    // compare), so the identity is unchecked, and the search gets the 400.
    global.fetch = fetchWithStatus(null, async () => jsonResponse(400, body));
    const r = await runLine(['memories', 'grep', 'key', '--semantic', '--character', HOLDER, '--json', '--port', '3999', ...D]);
    expect(r.code).toBe(1);
    expect(r.json.error.code).toBe('ERROR');
  });
});

describe('memories maintain', () => {
  it('without --character is a usage error (exit 2)', async () => {
    const r = await runLine(['memories', 'maintain', ...D]);
    expect(r.code).toBe(2);
  });
});
