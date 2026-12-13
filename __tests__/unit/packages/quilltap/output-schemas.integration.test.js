/**
 * @jest-environment node
 *
 * Every read command's `data`, run with --json against a fixture instance,
 * matches the output schema its catalogue entry names (spec 4.17 CLI surface,
 * §5.3 and §7 Phase 3). Drives the binary against unencrypted SQLite
 * databases built from DDL.md (__tests__/helpers/cli-fixture-instance.js).
 * Commands that need the running server are not here.
 */

const path = require('path');
const { spawnSync } = require('child_process');

const { buildFixtureInstance, BIN, QUILLTAP_PKG, IDS } = require('../../../helpers/cli-fixture-instance');

const { loadCatalogue } = require(path.join(QUILLTAP_PKG, 'lib', 'cli', 'catalogue'));
const { loadSchemas } = require(path.join(QUILLTAP_PKG, 'lib', 'cli', 'catalogue', 'schemas'));
const { parseLine } = require(path.join(QUILLTAP_PKG, 'lib', 'cli', 'args'));
const { validate } = require(path.join(QUILLTAP_PKG, 'lib', '__tests__', 'helpers', 'schema-validate'));

/** The read commands, each with arguments the fixture can answer. */
const READ_LINES = [
  ['status'],
  ['doctor'],
  ['commands'],
  ['help', 'db'],
  ['instances', 'list'],
  ['instances', 'path'],
  ['db', 'schema'],
  ['db', 'schema', 'memories'],
  ['db', 'find', 'character', 'Lor'],
  ['db', 'chats'],
  ['db', 'messages', '--chat', 'Sunday'],
  ['db', 'logs', '--chat', 'Sunday'],
  ['db', 'message', IDS.msg],
  ['db', 'log', IDS.log],
  ['db', 'memories', '--character', 'Lorian'],
  ['db', 'characters'],
  ['db', 'characters', 'status'],
  ['db', 'characters', 'archives'],
  ['db', 'SELECT id, embedding FROM memories'],
  ['db', '--tables'],
  ['db', '--count', 'memories'],
  ['db', '--lock-status'],
  ['db', 'integrity'],
  ['docs', 'list'],
  ['docs', 'show', 'Notes'],
  ['docs', 'files', 'Notes'],
  ['docs', 'ls', 'Notes'],
  ['docs', 'tree', 'Notes'],
  ['docs', 'read', 'Notes', 'today.md'],
  ['docs', 'find', 'today'],
  ['docs', 'which', 'a'.repeat(64)],
  ['docs', 'grep', 'brass'],
  ['docs', 'status'],
  ['docs', 'status', '--mount', 'Notes'],
  ['docs', 'docker-mounts'],
  ['memories', 'ls', '--character', 'Lorian'],
  ['memories', 'find', 'brass'],
  ['memories', 'grep', 'brass'],
  ['memories', 'show', IDS.memory.slice(0, 8)],
  ['memories', 'tree', IDS.memory.slice(0, 8)],
  ['memories', 'status'],
  ['memories', 'status', '--character', 'Lorian'],
  ['memories', 'validate'],
  ['chats', 'ls'],
  ['chats', 'show', 'Sunday'],
  ['chats', 'grep', 'brass'],
  ['chats', 'grep', 'brass', '--by-chat'],
  ['chats', 'export', 'Sunday'],
  ['characters', 'ls'],
  ['characters', 'show', 'Lorian'],
  ['settings', 'get'],
  ['jobs', 'ls', '--status', 'all'],
  ['jobs', 'show', 'job-1'],
  ['profiles', 'ls'],
  ['logs', '--level', 'info'],
  ['migrations', 'status'],
  ['migrations', 'pending'],
  ['maintenance', 'status'],
  ['logs'],
  ['themes', 'list'],
  ['themes', 'registry', 'list'],
  ['completion', 'bash'],
];

let fixture;
beforeAll(() => {
  fixture = buildFixtureInstance();
});
afterAll(() => fixture.cleanup());

function runJson(argv) {
  return spawnSync(process.execPath, [BIN, ...argv, '--json', '-d', fixture.root], {
    encoding: 'utf8',
    // The registry and the theme folders live under HOME: a throwaway one.
    env: { ...process.env, HOME: fixture.root, USERPROFILE: fixture.root, APPDATA: fixture.root, NO_COLOR: '1' },
  });
}

describe('each read command\'s data matches its schema', () => {
  const schemas = loadSchemas();

  it.each(READ_LINES.map((argv) => [argv.join(' '), argv]))('%s', (_label, argv) => {
    const entry = parseLine(argv, loadCatalogue()).entry;
    expect(entry.output).toBeTruthy();
    const schema = schemas[entry.output];
    expect(schema).toBeTruthy();

    const r = runJson(argv);
    const env = JSON.parse(r.stdout);
    expect({ ok: env.ok, error: env.error, stderr: r.status === 0 ? '' : r.stderr }).toEqual({ ok: true, error: undefined, stderr: '' });
    expect(r.status).toBe(0);
    expect(env.command).toBe(entry.name);
    expect(validate(schema, env.data)).toEqual([]);
    if (entry.list) {
      expect(env.page).toEqual(expect.objectContaining({ limit: entry.defaultLimit || 50, offset: 0 }));
    } else {
      expect(env.page).toBeUndefined();
    }
  });
});

describe('the two status commands summarise without a filter (§5.4)', () => {
  it('memories status: one summary row per holder; --character gives the holder in full', () => {
    const summary = JSON.parse(runJson(['memories', 'status']).stdout).data.holders;
    expect(summary).toEqual([expect.objectContaining({ holder: { id: IDS.lorian, name: 'Lorian' }, total: 2, lastJob: null })]);
    expect(summary[0].counts).toBeUndefined();
    const full = JSON.parse(runJson(['memories', 'status', '--character', 'Lorian']).stdout).data.holders;
    expect(full[0]).toEqual(expect.objectContaining({ counts: expect.objectContaining({ total: 2 }), graph: expect.any(Object) }));
  });

  it('docs status: the counts without the oldest-file lists; --mount or --top brings them back', () => {
    const summary = JSON.parse(runJson(['docs', 'status']).stdout).data.mounts[0];
    expect(summary.files['text-native']).toBe(1);
    expect(summary.oldestPendingExtractions).toEqual([]);
    expect(summary.oldestFailedExtractions).toEqual([]);
    const text = spawnSync(process.execPath, [BIN, 'docs', 'status', '-d', fixture.root], { encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
    expect(text.stdout.split('\n')[0]).toMatch(/^store\s+text-native\s+extracted\s+pending\s+failed\s+chunks\s+embedded\s+emb-pending$/);
    expect(text.stdout).toMatch(/^Notes\s+1\s+0\s+0\s+0\s+0\s+0\s+0$/m);
    const detail = spawnSync(process.execPath, [BIN, 'docs', 'status', '--top', '3', '-d', fixture.root], { encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
    expect(detail.stdout).toMatch(/^Mount: Notes/m);
  });
});

describe('migrations status and pending do not promise every unrecorded migration will run (#583)', () => {
  function runText(argv) {
    return spawnSync(process.execPath, [BIN, ...argv, '-d', fixture.root], { encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
  }

  it('the fixture has unrecorded migrations to list', () => {
    expect(JSON.parse(runJson(['migrations', 'pending']).stdout).data.length).toBeGreaterThan(0);
  });

  it('pending says some may have been checked and had nothing to do', () => {
    const r = runText(['migrations', 'pending']);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Not recorded as applied.');
    expect(r.stdout).toContain('had nothing to do');
  });

  it('status says the same beside its count, not that they will all run', () => {
    const r = runText(['migrations', 'status']);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^Not yet recorded:\s+\d+\s+\(some may have been checked at a start and had nothing to do\)$/m);
    expect(r.stdout).not.toContain('shouldRun()');
  });
});

describe('the catalogue names a schema for every runnable command', () => {
  it('every entry with a handler but start has an output schema that exists', () => {
    const schemas = loadSchemas();
    const missing = loadCatalogue().entries
      .filter((e) => e.handler && e.json !== false)
      .filter((e) => !e.output || !schemas[e.output])
      .map((e) => e.name);
    expect(missing).toEqual([]);
  });
});
