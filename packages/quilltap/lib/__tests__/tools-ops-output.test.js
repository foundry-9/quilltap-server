/**
 * The operational commands on the output module and exit-code table (spec
 * 4.17 CLI surface, §5.4): logs, sync, migrations run, completion,
 * file-verify. Each runs through the real dispatcher in-process.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const STORE_ID = '11111111-2222-3333-4444-555555555555';

// sync resolves its store from a stand-in mount index; the rest of db-helpers
// is real, so --data-dir resolves as it does in use.
jest.mock('../db-helpers', () => ({
  ...jest.requireActual('../db-helpers'),
  loadDbKey: async () => null,
  openMountIndexDb: () => ({
    prepare: (sql) => ({
      get: () => (/sqlite_master/.test(sql)
        ? { ok: 1 }
        : { id: '11111111-2222-3333-4444-555555555555', name: 'Lore', mountType: 'database', basePath: null }),
      all: () => [{ id: '11111111-2222-3333-4444-555555555555', name: 'Lore', mountType: 'database', basePath: null }],
    }),
    close: () => {},
  }),
}));

const { runLine } = require('./helpers/invoke');
const { writeServerLock, fetchWithStatus, jsonResponse } = require('./helpers/server-stub');
const SCHEMAS = require('../cli/catalogue/schemas/tools-ops');
const { validate } = require('./helpers/schema-validate');
const { loadCatalogue } = require('../cli/catalogue');

let root;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-tools-ops-'));
  fs.mkdirSync(path.join(root, 'data'));
  fs.mkdirSync(path.join(root, 'logs'));
});

afterEach(() => {
  jest.restoreAllMocks();
  delete global.fetch;
  fs.rmSync(root, { recursive: true, force: true });
});

function schemaFor(command) {
  const schema = SCHEMAS[loadCatalogue().byName.get(command).output];
  if (!schema) throw new Error(`no schema for ${command}`);
  return schema;
}

describe('logs --json', () => {
  it('returns each line parsed, or { raw } when it is not JSON', async () => {
    fs.writeFileSync(path.join(root, 'logs', 'combined.log'), '{"level":"info","message":"a"}\nplain text\n');
    const r = await runLine(['logs', '--data-dir', root, '--json']);
    expect(r.code).toBe(0);
    expect(r.json.ok).toBe(true);
    expect(r.json.data).toEqual([{ level: 'info', message: 'a' }, { raw: 'plain text' }]);
    expect(validate(schemaFor('logs'), r.json.data)).toEqual([]);
  });

  it('names the stream when several are read', async () => {
    fs.writeFileSync(path.join(root, 'logs', 'combined.log'), '{"level":"info","message":"a"}\n');
    fs.writeFileSync(path.join(root, 'logs', 'error.log'), 'boom\n');
    const r = await runLine(['logs', '--data-dir', root, '--stream', 'combined,error', '--json']);
    expect(r.json.data).toEqual([{ level: 'info', message: 'a', stream: 'combined' }, { raw: 'boom', stream: 'error' }]);
  });

  it('refuses an invalid pattern or stream as a usage error (2)', async () => {
    expect((await runLine(['logs', '--data-dir', root, '--grep', '('])).code).toBe(2);
    const r = await runLine(['logs', '--data-dir', root, '--stream', 'nope', '--json']);
    expect(r.code).toBe(2);
    expect(r.json.error.code).toBe('BAD_VALUE');
  });
});

describe('completion', () => {
  it('prints the script unchanged in text mode', async () => {
    const r = await runLine(['completion', 'bash']);
    expect(r.code).toBe(0);
    // The script is generated from the catalogue into the template (lib/cli/completion.js).
    expect(r.stdout).toBe(require('../cli/completion').renderCompletion('bash'));
  });

  it('returns { shell, script } under --json', async () => {
    const r = await runLine(['completion', 'fish', '--json']);
    expect(r.json.data.shell).toBe('fish');
    expect(r.json.instance).toBeNull();
    expect(validate(schemaFor('completion'), r.json.data)).toEqual([]);
  });

  it('refuses an unknown shell with BAD_VALUE (2)', async () => {
    const r = await runLine(['completion', 'tcsh', '--json']);
    expect(r.code).toBe(2);
    expect(r.json.error.code).toBe('BAD_VALUE');
  });
});

describe('migrations run without --dry-run', () => {
  it('is a usage refusal (2) that points at migrations pending, and runs nothing', async () => {
    const r = await runLine(['migrations', 'run', '--data-dir', root]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('Error: The CLI does not run migrations');
    expect(r.stderr).toContain('quilltap migrations pending');
  });
});

describe('file-verify --json', () => {
  it('returns the summary as data when nothing needs fetching', async () => {
    const r = await runLine(['file-verify', '--data-dir', root, '--json']);
    expect(r.code).toBe(0);
    expect(r.json.data).toMatchObject({ targeted: 0, failed: 0, failedNames: [] });
    expect(validate(schemaFor('file-verify'), r.json.data)).toEqual([]);
  });
});

describe('sync', () => {
  function serve(summary, { ok = true, status = 200 } = {}) {
    const report = { storeId: STORE_ID, storeName: 'Lore', targetPath: '/x', dryRun: false, actions: [], summary, warnings: [], elapsedMs: 1 };
    // The server holds the instance (its status matches the lock written here).
    global.fetch = fetchWithStatus(writeServerLock(root), async () => jsonResponse(status, ok ? { data: report } : { error: 'nope' }));
    return report;
  }
  const clean = { created: 0, modified: 0, deleted: 0, touched: 0, described: 0, conflicts: 0, skipped: 0, failed: 0 };

  it('returns the report as data when clean', async () => {
    const report = serve(clean);
    const r = await runLine(['stores', 'sync', 'Lore', path.join(root, 'out'), '--data-dir', root, '-p', '3999', '--json']);
    expect(r.code).toBe(0);
    expect(r.json.data).toEqual(report);
    expect(validate(schemaFor('stores sync'), r.json.data)).toEqual([]);
  });

  it('exits 7 (CONFLICT) with the server\'s sentence when the store is switched off', async () => {
    const refusal = 'Cannot sync the document store "Lore": the store is disabled. Enable it and try again.';
    global.fetch = fetchWithStatus(writeServerLock(root), async () => jsonResponse(409, { error: refusal }));
    const line = ['stores', 'sync', 'Lore', path.join(root, 'out'), '--dry-run', '--data-dir', root, '-p', '3999'];
    const text = await runLine(line);
    expect(text.code).toBe(7);
    expect(text.stderr).toContain(`Error: ${refusal}`);
    const json = await runLine([...line, '--json']);
    expect(json.json.error).toMatchObject({ code: 'CONFLICT', message: refusal });
  });

  it('exits 7 (SYNC_CONFLICT) on an unresolved conflict, the report in details', async () => {
    const report = serve({ ...clean, conflicts: 2 });
    const r = await runLine(['stores', 'sync', 'Lore', path.join(root, 'out'), '--data-dir', root, '-p', '3999', '--json']);
    expect(r.code).toBe(7);
    expect(r.json.error.code).toBe('SYNC_CONFLICT');
    expect(r.json.error.details).toEqual(report);
  });

  it('exits 1 (ERROR) when an action failed, even alongside a conflict', async () => {
    serve({ ...clean, conflicts: 1, failed: 1 });
    const r = await runLine(['stores', 'sync', 'Lore', path.join(root, 'out'), '--data-dir', root, '-p', '3999']);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('Error: 1 sync action failed.');
  });

  it('maps a server 404 to NOT_FOUND (3)', async () => {
    serve(clean, { ok: false, status: 404 });
    const r = await runLine(['stores', 'sync', 'Lore', path.join(root, 'out'), '--data-dir', root, '-p', '3999', '--json']);
    expect(r.code).toBe(3);
    expect(r.json.error.message).toBe('nope');
  });

  it('exits 6 (SERVER_UNREACHABLE) when the server is not there', async () => {
    global.fetch = jest.fn(async () => { const e = new Error('fetch failed'); e.cause = { code: 'ECONNREFUSED' }; throw e; });
    const r = await runLine(['stores', 'sync', 'Lore', path.join(root, 'out'), '--data-dir', root, '-p', '3999', '--json']);
    expect(r.code).toBe(6);
    expect(r.json.error.code).toBe('SERVER_UNREACHABLE');
  });

  it('a missing path is MISSING_ARGUMENT (2)', async () => {
    const r = await runLine(['stores', 'sync', 'Lore', '--data-dir', root]);
    expect(r.code).toBe(2);
  });
});
