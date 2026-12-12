/**
 * The developer diagnostics (recall-replay, anchor-probe, memory-diff) and the
 * server launcher (`start`) report through the CLI's output door: their data
 * is the envelope's `data`, their failures carry codes from the exit-code
 * table, and `start` ends with the server's own exit status (spec 4.17 CLI
 * surface, §5.4).
 *
 * @jest-environment node
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

jest.mock('../db-helpers', () => ({
  ...jest.requireActual('../db-helpers'),
  loadDbKey: async () => null,
  openMainDb: () => ({
    prepare: () => ({
      all: () => [
        { id: 'm1', chatId: 'chat-1', keywords: '["brass"]', tags: '[]', relatedMemoryIds: null, summary: 'Wound the clock' },
      ],
    }),
    close: () => {},
  }),
}));

jest.mock('../download-manager', () => ({
  getCacheRoot: () => '/nonexistent-cache-root',
  ensureStandalone: jest.fn(),
  markInUse: () => {},
  clearInUse: () => {},
  pruneCache: () => [],
}));

jest.mock('../native-modules', () => ({
  ...jest.requireActual('../native-modules'),
  ensureNativeModules: () => true,
  ensureDatabaseNativeModule: () => true,
  resolveModuleDir: () => null,
}));

jest.mock('child_process', () => ({
  ...jest.requireActual('child_process'),
  fork: jest.fn(),
}));

const { runLine } = require('./helpers/invoke');
const { writeServerLock, fetchWithStatus, apiCalls } = require('./helpers/server-stub');
const { validate } = require('./helpers/schema-validate');
const SCHEMAS = require('../cli/catalogue/schemas/tools-dev');
const { ensureStandalone } = require('../download-manager');
const childProcess = require('child_process');

const REPLAY = {
  chatId: 'chat-1',
  characterId: 'char-1',
  characterName: 'Lorian',
  turnIndex: 3,
  totalTurns: 5,
  signals: null,
  query: 'the brass chronometer',
  clockIso: '2026-12-06T05:09:12.000Z',
  oldPath: [{ memoryId: 'm1', summary: 'Wound the clock', kind: 'semantic', occurredAt: null, cosine: 0.71, selected: true, fired: [] }],
  newPath: [],
  fallbackPath: [],
  oldHeadSize: 5,
  newHeadSize: 5,
  tuning: 'defaults',
  signalsPinned: false,
  asOf: null,
  excludedAfterAsOf: 0,
  ring: [],
  ringSource: 'chat',
  trace: [{ stage: 'query', detail: { terms: 2 } }],
};

const PROBE = {
  characterId: 'char-1',
  sampled: 1,
  anchoredRows: 1,
  thresholds: { reinforce: 0.82, nearDuplicate: 0.93 },
  anchored: { reinforce: 0, nearDuplicate: 0 },
  anchorFree: { reinforce: 1, nearDuplicate: 0 },
  crossedOnlyWithoutAnchors: 1,
  embeddingsGenerated: 2,
  lexicalProfile: false,
  note: null,
  rows: [{ memoryId: 'm1', summary: 'Wound the clock', createdAt: '2026-12-06', hasAnchorLine: true, anchoredBest: 0.5, anchorFreeBest: 0.9, anchoredAction: 'insert', anchorFreeAction: 'reinforce' }],
};

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

let root;
let savedFetch;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-dev-diag-'));
  fs.mkdirSync(path.join(root, 'data'));
  savedFetch = global.fetch;
});

afterEach(() => {
  global.fetch = savedFetch;
  fs.rmSync(root, { recursive: true, force: true });
  jest.clearAllMocks();
});

/** The server: holds this test's instance (its lock), and answers `handler`. */
function serverAnswering(handler) {
  return fetchWithStatus(writeServerLock(root), handler);
}

describe('recall-replay', () => {
  it('returns the replay as the envelope data under --json', async () => {
    global.fetch = serverAnswering(async () => jsonResponse(200, { data: REPLAY }));
    const r = await runLine(['dev', 'recall-replay', 'chat-1', '--port', '3999', '--data-dir', root, '--json']);
    expect(r.code).toBe(0);
    expect(r.json).toMatchObject({ ok: true, command: 'dev recall-replay', data: REPLAY });
    expect(validate(SCHEMAS.RecallReplay, r.json.data)).toEqual([]);
  });

  it('prints its table in text mode and exits 0', async () => {
    global.fetch = serverAnswering(async () => jsonResponse(200, { data: REPLAY }));
    const r = await runLine(['dev', 'recall-replay', 'chat-1', '--port', '3999', '--data-dir', root]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('the brass chronometer');
    expect(r.stdout).toContain('STAGE TRACE');
    expect(r.stderr).toContain('Replaying recall');
  });

  it('exits 6 (SERVER_UNREACHABLE) when nothing answers', async () => {
    global.fetch = jest.fn(async () => { throw new Error('connect ECONNREFUSED'); });
    const r = await runLine(['dev', 'recall-replay', 'chat-1', '--port', '3999', '--data-dir', root, '--json']);
    expect(r.code).toBe(6);
    expect(r.json.error).toMatchObject({ code: 'SERVER_UNREACHABLE' });
    expect(r.json.error.message).toContain('http://localhost:3999');
    expect(r.json.error.hint).toEqual(expect.any(String));
  });

  it('maps a server 400 to BAD_REQUEST (2) and keeps the validation issues', async () => {
    const details = [{ path: ['tuning', 'boostCap'], message: 'Expected number' }];
    global.fetch = serverAnswering(async () => jsonResponse(400, { error: 'Validation failed', details }));
    const r = await runLine(['dev', 'recall-replay', 'chat-1', '--port', '3999', '--data-dir', root]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('Error: Replay failed (status 400): Validation failed');
    expect(r.stderr).toContain('tuning.boostCap: Expected number');
  });

  it('maps a server 404 to NOT_FOUND (3)', async () => {
    global.fetch = serverAnswering(async () => jsonResponse(404, { error: 'Chat not found' }));
    expect((await runLine(['dev', 'recall-replay', 'chat-1', '--port', '3999', '--data-dir', root])).code).toBe(3);
  });

  it('refuses bad --tuning JSON and --tuning with --tuning-file (2), before calling the server', async () => {
    global.fetch = jest.fn();
    const bad = await runLine(['dev', 'recall-replay', 'chat-1', '--port', '3999', '--data-dir', root, '--tuning', '{nope']);
    expect(bad.code).toBe(2);
    expect(bad.stderr).toContain('Could not parse --tuning as JSON');
    const both = await runLine(['dev', 'recall-replay', 'chat-1', '--port', '3999', '--data-dir', root, '--tuning', '{}', '--tuning-file', 'x.json']);
    expect(both.code).toBe(2);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('takes the signals of an earlier --json envelope through --signals-from', async () => {
    const saved = path.join(root, 'replay.json');
    fs.writeFileSync(saved, JSON.stringify({ ok: true, data: { ...REPLAY, signals: { retrospective: true, entities: [] } } }));
    global.fetch = serverAnswering(async () => jsonResponse(200, { data: REPLAY }));
    const r = await runLine(['dev', 'recall-replay', 'chat-1', '--port', '3999', '--data-dir', root, '--turn', '3', '--signals-from', saved, '--json']);
    expect(r.code).toBe(0);
    expect(JSON.parse(apiCalls(global.fetch)[0][1].body).signals).toEqual({ retrospective: true, entities: [] });
  });

  it('exits 2 (MISSING_ARGUMENT) with no chat id', async () => {
    const r = await runLine(['dev', 'recall-replay', '--port', '3999', '--data-dir', root]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('Usage: quilltap dev recall-replay');
  });
});

describe('anchor-probe', () => {
  it('returns the probe as the envelope data under --json', async () => {
    global.fetch = serverAnswering(async () => jsonResponse(200, { data: PROBE }));
    const r = await runLine(['dev', 'anchor-probe', 'char-1', '--limit', '20', '--port', '3999', '--data-dir', root, '--json']);
    expect(r.code).toBe(0);
    expect(r.json.data).toEqual(PROBE);
    expect(JSON.parse(apiCalls(global.fetch)[0][1].body)).toEqual({ characterId: 'char-1', limit: 20 });
    expect(validate(SCHEMAS.AnchorProbe, r.json.data)).toEqual([]);
  });

  it('maps a 5xx to SERVER_ERROR (1)', async () => {
    global.fetch = serverAnswering(async () => jsonResponse(500, { error: 'boom' }));
    const r = await runLine(['dev', 'anchor-probe', 'char-1', '--port', '3999', '--data-dir', root, '--json']);
    expect(r.code).toBe(1);
    expect(r.json.error).toMatchObject({ code: 'SERVER_ERROR', message: 'Probe failed (status 500): boom' });
  });
});

describe('memory-diff', () => {
  function ndjson(events) {
    return new Response(events.map((e) => JSON.stringify(e)).join('\n') + '\n', { status: 200 });
  }

  beforeEach(() => {
    fs.writeFileSync(path.join(root, 'data', 'quilltap.db'), '');
  });

  it('writes both files and returns a summary of them', async () => {
    global.fetch = serverAnswering(async () => ndjson([
      { type: 'start', turnCount: 2 },
      { type: 'candidate', content: 'a' },
      { type: 'turn', index: 0, sourceMessageId: 'x', candidatesAdded: 1 },
      { type: 'turn-error', index: 1, error: 'model timed out' },
      { type: 'done', totalCandidates: 1 },
    ]));
    const outDir = path.join(root, 'out');
    const r = await runLine(['dev', 'memory-diff', 'chat-1', '--out', outDir, '--data-dir', root, '--port', '3999', '--json']);
    expect(r.code).toBe(0);
    expect(r.json.data).toEqual({
      chatId: 'chat-1',
      existingFile: path.join(outDir, 'chat-1-existing.json'),
      existingCount: 1,
      extractedFile: path.join(outDir, 'chat-1-extracted.json'),
      extractedCount: 1,
      serverReportedCount: 1,
      turns: 2,
      failedTurns: 1,
    });
    expect(validate(SCHEMAS.MemoryDiff, r.json.data)).toEqual([]);
    expect(JSON.parse(fs.readFileSync(path.join(outDir, 'chat-1-existing.json'), 'utf8'))[0].keywords).toEqual(['brass']);
    expect(r.stderr).toContain('FAILED');
  });

  it('prints its summary line on stdout in text mode', async () => {
    global.fetch = serverAnswering(async () => ndjson([{ type: 'start', turnCount: 0 }, { type: 'done', totalCandidates: 0 }]));
    const r = await runLine(['dev', 'memory-diff', 'chat-1', '--out', path.join(root, 'out'), '--data-dir', root, '--port', '3999']);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('1 existing → 0 re-extracted\n');
  });

  it('still writes the partial files on a fatal server error, then fails with SERVER_ERROR (1)', async () => {
    global.fetch = serverAnswering(async () => ndjson([
      { type: 'start', turnCount: 1 },
      { type: 'candidate', content: 'a' },
      { type: 'fatal', error: 'no cheap LLM' },
    ]));
    const outDir = path.join(root, 'out');
    const r = await runLine(['dev', 'memory-diff', 'chat-1', '--out', outDir, '--data-dir', root, '--port', '3999', '--json']);
    expect(r.code).toBe(1);
    expect(r.json.error).toMatchObject({ code: 'SERVER_ERROR', message: 'Server reported fatal error: no cheap LLM' });
    expect(r.json.error.details).toMatchObject({ extractedCount: 1, serverReportedCount: null });
    expect(fs.existsSync(path.join(outDir, 'chat-1-extracted.json'))).toBe(true);
  });

  it('colours its stderr lines by stderr, not stdout (#568)', async () => {
    const saved = { out: process.stdout.isTTY, err: process.stderr.isTTY, noColor: process.env.NO_COLOR };
    process.stdout.isTTY = true;
    process.stderr.isTTY = false;
    delete process.env.NO_COLOR;
    try {
      global.fetch = serverAnswering(async () => ndjson([
        { type: 'start', turnCount: 2 },
        { type: 'candidate', content: 'a' },
        { type: 'turn', index: 0, sourceMessageId: 'x', candidatesAdded: 1 },
        { type: 'fold', pass: 'second', slices: 1, candidatesAdded: 0, skippedReason: 'nothing new' },
        { type: 'turn-error', index: 1, error: 'model timed out' },
        { type: 'done', totalCandidates: 3 },
      ]));
      let r;
      await jest.isolateModulesAsync(async () => {
        r = await require('./helpers/invoke').runLine(['dev', 'memory-diff', 'chat-1', '--out', path.join(root, 'out'), '--data-dir', root, '--port', '3999']);
      });
      expect(r.code).toBe(0);
      expect(r.stderr).toContain('Streaming re-extraction');
      expect(r.stderr).toContain('FAILED');
      expect(r.stderr).toContain('server reported 3 total candidates');
      expect(r.stderr).not.toMatch(/\x1b\[/);
    } finally {
      process.stdout.isTTY = saved.out;
      process.stderr.isTTY = saved.err;
      if (saved.noColor !== undefined) process.env.NO_COLOR = saved.noColor;
    }
  });

  it('exits 3 (NOT_FOUND) when the instance has no main database', async () => {
    fs.rmSync(path.join(root, 'data', 'quilltap.db'));
    global.fetch = jest.fn();
    const r = await runLine(['dev', 'memory-diff', 'chat-1', '--out', path.join(root, 'out'), '--data-dir', root, '--port', '3999']);
    expect(r.code).toBe(3);
    expect(r.stderr).toContain('Database not found');
  });
});

describe('start', () => {
  let child;

  beforeEach(() => {
    const standalone = path.join(root, 'standalone');
    fs.mkdirSync(standalone);
    fs.writeFileSync(path.join(standalone, 'server.js'), '');
    ensureStandalone.mockResolvedValue(standalone);
    child = new EventEmitter();
    child.pid = undefined;
    child.kill = jest.fn();
    childProcess.fork.mockReturnValue(child);
  });

  async function startAndExit(code, signal) {
    const before = { SIGINT: process.listenerCount('SIGINT'), SIGTERM: process.listenerCount('SIGTERM') };
    const pending = runLine(['start', '--data-dir', root, '--port', '3999']);
    // Let the handler reach the fork, then end the "server".
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(childProcess.fork).toHaveBeenCalled();
    child.emit('exit', code, signal);
    const r = await pending;
    // The forwarders are gone once the server has ended.
    expect(process.listenerCount('SIGINT')).toBe(before.SIGINT);
    expect(process.listenerCount('SIGTERM')).toBe(before.SIGTERM);
    return r;
  }

  it('ends with 0 when the server exits 0', async () => {
    const r = await startAndExit(0, null);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('Starting server...');
  });

  it('ends with 0 when the server dies of a signal', async () => {
    expect((await startAndExit(null, 'SIGTERM')).code).toBe(0);
  });

  it("passes the server's own exit status through", async () => {
    const r = await startAndExit(3, null);
    expect(r.code).toBe(3);
    expect(r.stderr).toContain('The Quilltap server exited with status 3.');
  });

  it('refuses --json (start has no JSON form)', async () => {
    expect((await runLine(['start', '--data-dir', root, '--json'])).code).toBe(2);
    expect(childProcess.fork).not.toHaveBeenCalled();
  });
});
