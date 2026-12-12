/**
 * @jest-environment node
 *
 * One case per row of the exit-code table (spec 4.17 CLI surface, §5.4;
 * lib/cli/errors.js), each run through the binary twice: in text mode
 * (`Error: …` on stderr, nothing on stdout) and with --json (one error
 * envelope on stdout whose `error.code` names the case).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const { buildFixtureInstance, BIN, QUILLTAP_PKG, IDS } = require('../../../helpers/cli-fixture-instance');

const { EXIT_TABLE } = require(path.join(QUILLTAP_PKG, 'lib', 'cli', 'errors'));

let fixture;
let cwd;
let deadPort;

/** A port nothing listens on: bound once, then closed. */
function freePort() {
  const net = require('net');
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

beforeAll(async () => {
  deadPort = await freePort();
  fixture = buildFixtureInstance();
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-exit-cwd-'));
  // 7: `themes create Sample` refuses when ./sample exists.
  fs.mkdirSync(path.join(cwd, 'sample'));
  // 8: a theme folder whose theme.json is not a theme.
  fs.mkdirSync(path.join(cwd, 'not-a-theme'));
  fs.writeFileSync(path.join(cwd, 'not-a-theme', 'theme.json'), '{}');
});

afterAll(() => {
  fixture.cleanup();
  fs.rmSync(cwd, { recursive: true, force: true });
});

function run(argv, { json = false } = {}) {
  return spawnSync(process.execPath, [BIN, ...argv, ...(json ? ['--json'] : [])], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, HOME: fixture.root, USERPROFILE: fixture.root, APPDATA: fixture.root, NO_COLOR: '1' },
  });
}

/** A lock record held by this (live, node) test process: the CLI sees the instance in use. */
function holdLock() {
  const now = new Date().toISOString();
  fs.writeFileSync(path.join(fixture.root, 'data', 'quilltap.lock'), JSON.stringify({
    pid: process.pid,
    hostname: os.hostname(),
    startedAt: now,
    lastHeartbeat: now,
    environment: 'local',
    processTitle: 'node',
    processArgv0: process.argv[0],
    history: [],
  }, null, 2));
}

function releaseLock() {
  fs.rmSync(path.join(fixture.root, 'data', 'quilltap.lock'), { force: true });
}

const d = () => ['-d', fixture.root];

/** [exit, code, argv, before?, after?] — one per row of the table. */
const CASES = [
  [0, null, () => ['db', 'chats', ...d()]],
  [1, 'SQL_ERROR', () => ['db', 'SELEC 1', ...d()]],
  [2, 'UNKNOWN_COMMAND', () => ['docs', 'lss']],
  [3, 'NOT_FOUND', () => ['db', 'messages', '--chat', 'Nobody', ...d()]],
  [4, 'AMBIGUOUS', () => ['db', 'messages', '--chat', 'Coffee', ...d()]],
  [5, 'LOCKED', () => ['db', 'optimize', 'main', '--write', ...d()], holdLock, releaseLock],
  [6, 'SERVER_UNREACHABLE', () => ['docs', 'scan', 'Notes', '-p', String(deadPort), ...d()]],
  [7, 'DEST_EXISTS', () => ['themes', 'create', 'Sample']],
  [8, 'PROBLEMS_FOUND', () => ['themes', 'validate', 'not-a-theme']],
];

describe('the exit-code table', () => {
  it('has the nine rows these cases cover', () => {
    expect(EXIT_TABLE.map((r) => r.exit)).toEqual(CASES.map((c) => c[0]));
  });

  it.each(CASES.map((c) => [c[0], c[1] || 'ok', c]))('exit %i (%s)', (exit, code, [, , argvOf, before, after]) => {
    const row = EXIT_TABLE.find((r) => r.exit === exit);
    if (code !== 'ok') expect(row.codes).toContain(code);
    if (before) before();
    try {
      const text = run(argvOf());
      expect(text.status).toBe(exit);
      if (exit !== 0) {
        // Problems found print their report as the result, then the error.
        if (exit !== 8) expect(text.stdout).toBe('');
        expect(text.stderr).toMatch(/^Error: /m);
      }

      const json = run(argvOf(), { json: true });
      expect(json.status).toBe(exit);
      const env = JSON.parse(json.stdout);
      if (exit === 0) {
        expect(env.ok).toBe(true);
      } else {
        expect(env.ok).toBe(false);
        expect(env.error.code).toBe(code);
        expect(typeof env.error.message).toBe('string');
      }
    } finally {
      if (after) after();
    }
  });

  it('an ambiguous match carries its candidates', () => {
    const env = JSON.parse(run(['db', 'messages', '--chat', 'Coffee', ...d()], { json: true }).stdout);
    expect(env.error.candidates.map((c) => c.id).sort()).toEqual([IDS.chat, IDS.chat2].sort());
  });

  it('problems found carry the report as error.details', () => {
    const env = JSON.parse(run(['themes', 'validate', 'not-a-theme'], { json: true }).stdout);
    expect(env.error.details).toEqual(expect.objectContaining({ valid: false }));
  });

  it('a line that does not parse still answers with an envelope under --json', () => {
    const r = run(['db', 'chats', '--limt', '3', ...d()], { json: true });
    expect(r.status).toBe(2);
    expect(JSON.parse(r.stdout)).toEqual(expect.objectContaining({
      ok: false,
      command: null,
      error: expect.objectContaining({ code: 'UNKNOWN_FLAG' }),
    }));
  });
});
