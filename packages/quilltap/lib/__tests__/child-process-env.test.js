/**
 * The environment of the processes the CLI starts (spec 4.17 CLI surface, §6
 * Phase 9).
 *
 * The CLI hands a child the environment without the variables the server
 * withholds from its own children (`CHILD_ENV_WITHHELD_KEYS`,
 * `lib/process/withheld-env.ts`, reached through the generated core): the
 * database pepper and the database passphrase. The one exception is the
 * server itself, started by `quilltap start`, which needs both.
 *
 * - The lock check's process probe (`ps` / `tasklist`, through the core's
 *   `pidLooksLikeNode`) gets the trimmed environment, which still has PATH.
 * - Every other `child_process` call in the CLI's own code passes it, except
 *   the one that starts the server.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

// The probe is watched: the bundle's exports are getters, so the module is
// stood in for by a copy whose `pidLooksLikeNode` records its calls.
jest.mock('../cli-core.generated', () => {
  const actual = jest.requireActual('../cli-core.generated');
  return { ...actual, pidLooksLikeNode: jest.fn(() => true) };
});

const core = require('../cli-core.generated');
const { assessLock } = require('../lock-helpers');
const { stripComments } = require('../../../../__tests__/helpers/source-tree');

const WITHHELD = ['ENCRYPTION_MASTER_PEPPER', 'QUILLTAP_DB_PASSPHRASE'];

describe('the withheld keys come from the core', () => {
  it('lists the pepper and the database passphrase', () => {
    expect([...core.CHILD_ENV_WITHHELD_KEYS].sort()).toEqual([...WITHHELD].sort());
  });

  it('withoutWithheldEnv drops them, keeps the rest, and leaves its argument alone', () => {
    const given = { PATH: '/usr/bin', HOME: '/home/someone', ENCRYPTION_MASTER_PEPPER: 'p', QUILLTAP_DB_PASSPHRASE: 'q' };
    const env = core.withoutWithheldEnv(given);
    expect(env).toEqual({ PATH: '/usr/bin', HOME: '/home/someone' });
    expect(given.ENCRYPTION_MASTER_PEPPER).toBe('p');
  });
});

describe('the lock check\'s process probe', () => {
  let other;
  const saved = {};

  beforeAll(() => {
    // A live process that is not this one, so the probe runs.
    other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1 << 30)'], { stdio: 'ignore' });
  });
  afterAll(() => other.kill());

  beforeEach(() => {
    for (const key of WITHHELD) saved[key] = process.env[key];
    process.env.ENCRYPTION_MASTER_PEPPER = 'pepper-value';
    process.env.QUILLTAP_DB_PASSPHRASE = 'passphrase-value';
  });

  afterEach(() => {
    for (const key of WITHHELD) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  it('is handed the environment without the pepper and the passphrase, and still with PATH', () => {
    const probe = core.pidLooksLikeNode;
    probe.mockClear();
    const now = new Date().toISOString();
    assessLock({ pid: other.pid, hostname: require('os').hostname(), startedAt: now, lastHeartbeat: now, history: [] });
    expect(probe).toHaveBeenCalledTimes(1);
    const { env } = probe.mock.calls[0][1];
    for (const key of WITHHELD) expect(env).not.toHaveProperty(key);
    expect(env.PATH).toBe(process.env.PATH);
    // This process keeps its own.
    expect(process.env.QUILLTAP_DB_PASSPHRASE).toBe('passphrase-value');
  });
});

describe('every process the CLI starts', () => {
  const LIB = path.join(__dirname, '..');
  const BIN = path.join(LIB, '..', 'bin');
  const PROCESS_CALL = /(?<![.\w])(?:spawn|spawnSync|exec|execSync|execFile|execFileSync|fork)\s*\(/g;
  /** The server itself needs the pepper and the passphrase. */
  const SERVER_START = { file: 'start-command.js', call: /\bfork\(serverJs,/ };

  function sources() {
    const files = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== '__tests__' && entry.name !== 'node_modules') walk(full);
        } else if (/\.(c|m)?js$/.test(entry.name) && !entry.name.endsWith('.generated.js')) {
          files.push(full);
        }
      }
    };
    walk(LIB);
    walk(BIN);
    return files.map((file) => ({
      rel: path.relative(LIB, file),
      // Comments out, so prose is not a call.
      text: stripComments(fs.readFileSync(file, 'utf8')),
    }));
  }

  it('passes the trimmed environment, except the server start', () => {
    const starters = sources().filter(({ text }) => /require\(\s*['"](node:)?child_process['"]\s*\)/.test(text));
    expect(starters.map((s) => s.rel).sort()).toEqual(['native-modules.js', 'start-command.js']);
    const offenders = [];
    for (const { rel, text } of starters) {
      const calls = (text.match(PROCESS_CALL) || []).length - (rel === SERVER_START.file && SERVER_START.call.test(text) ? 1 : 0);
      const trimmed = (text.match(/\bwithoutWithheldEnv\(\s*process\.env\s*\)/g) || []).length;
      if (trimmed < calls) offenders.push(`${rel}: ${calls} process start(s), ${trimmed} trimmed environment(s)`);
    }
    expect(offenders).toEqual([]);
  });
});
