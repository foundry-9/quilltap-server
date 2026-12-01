/**
 * The retired per-file database path variables (#405).
 *
 * `SQLITE_PATH`, `SQLITE_LLM_LOGS_PATH` and `SQLITE_MOUNT_INDEX_PATH` were
 * read by the server's own connections and nothing else: migrations,
 * encryption conversion, the Almanack, the instance lock, the backups and the
 * CLI all used the files in the data directory. A moved file was therefore
 * half-served. They are retired in favour of `QUILLTAP_DATA_DIR`, and refused
 * rather than ignored, because ignoring one would boot a new, empty database
 * at the default location without a word.
 *
 * Pinned here: the refusal and its message, the accepted-with-a-warning case
 * (a variable naming exactly the default file), that start-up checks before
 * anything opens a database, and that nothing else reads the variables.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import type * as ConfigModule from '@/lib/database/config';

jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});

const RETIRED = ['SQLITE_PATH', 'SQLITE_LLM_LOGS_PATH', 'SQLITE_MOUNT_INDEX_PATH'] as const;
const FILES: Record<(typeof RETIRED)[number], string> = {
  SQLITE_PATH: 'quilltap.db',
  SQLITE_LLM_LOGS_PATH: 'quilltap-llm-logs.db',
  SQLITE_MOUNT_INDEX_PATH: 'quilltap-mount-index.db',
};

let base: string;
let saved: Record<string, string | undefined>;

/** A fresh copy of the config module, so its warn-once memory starts empty. */
function loadConfig(): typeof ConfigModule {
  let config: typeof ConfigModule | undefined;
  jest.isolateModules(() => {
    config = require('@/lib/database/config');
  });
  return config!;
}

/** The logger the fresh config module logs through. */
function logger(): { warn: jest.Mock; error: jest.Mock; debug: jest.Mock } {
  return jest.requireMock('@/lib/logger').logger;
}

beforeEach(() => {
  saved = {};
  for (const key of [...RETIRED, 'QUILLTAP_DATA_DIR']) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-retired-paths-'));
  process.env.QUILLTAP_DATA_DIR = base;
  jest.clearAllMocks();
});

afterEach(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(base, { recursive: true, force: true });
});

describe('assertNoRetiredDatabasePathOverrides', () => {
  it('passes quietly when none is set', () => {
    const { assertNoRetiredDatabasePathOverrides } = loadConfig();

    expect(() => assertNoRetiredDatabasePathOverrides()).not.toThrow();
    expect(logger().warn).not.toHaveBeenCalled();
    expect(logger().error).not.toHaveBeenCalled();
  });

  it.each(RETIRED)('refuses %s pointing anywhere but its file in data/, and says how to move the data', (env) => {
    process.env[env] = '/srv/elsewhere/moved.db';
    const { assertNoRetiredDatabasePathOverrides, RetiredDatabasePathOverrideError } = loadConfig();

    let thrown: unknown;
    try {
      assertNoRetiredDatabasePathOverrides();
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(RetiredDatabasePathOverrideError);
    const error = thrown as InstanceType<typeof RetiredDatabasePathOverrideError>;
    const expected = path.join(base, 'data', FILES[env]);
    expect(error.overrides).toEqual([{ env, value: '/srv/elsewhere/moved.db', defaultPath: expected }]);
    expect(error.message).toContain(`${env}=/srv/elsewhere/moved.db (this instance expects ${expected})`);
    expect(error.message).toContain('new, empty database');
    expect(error.message).toContain('QUILLTAP_DATA_DIR');
    expect(error.message).toContain(`unset ${env}`);
    expect(logger().error).toHaveBeenCalledWith(
      'Refusing to open the databases: a retired database path variable is set',
      { overrides: error.overrides, dataDir: path.join(base, 'data') },
    );
  });

  it('names every offending variable in one refusal', () => {
    process.env.SQLITE_PATH = '/a/main.db';
    process.env.SQLITE_MOUNT_INDEX_PATH = '/b/mount.db';
    const { assertNoRetiredDatabasePathOverrides, RetiredDatabasePathOverrideError } = loadConfig();

    try {
      assertNoRetiredDatabasePathOverrides();
      throw new Error('expected a refusal');
    } catch (error) {
      expect(error).toBeInstanceOf(RetiredDatabasePathOverrideError);
      const refused = (error as InstanceType<typeof RetiredDatabasePathOverrideError>).overrides.map((o) => o.env);
      expect(refused).toEqual(['SQLITE_PATH', 'SQLITE_MOUNT_INDEX_PATH']);
      expect((error as Error).message).toContain('SQLITE_PATH, SQLITE_MOUNT_INDEX_PATH are no longer supported');
    }
  });

  it('accepts a variable naming exactly the default file, however it is spelled, with one warning', () => {
    // Same file, spelled with a detour.
    process.env.SQLITE_LLM_LOGS_PATH = path.join(base, 'data', '..', 'data', 'quilltap-llm-logs.db');
    const { assertNoRetiredDatabasePathOverrides } = loadConfig();

    expect(() => assertNoRetiredDatabasePathOverrides()).not.toThrow();
    expect(() => assertNoRetiredDatabasePathOverrides()).not.toThrow();

    expect(logger().warn).toHaveBeenCalledTimes(1);
    expect(logger().warn).toHaveBeenCalledWith(
      'SQLITE_LLM_LOGS_PATH is no longer supported; it names the default location, so it changes nothing. Remove it',
      { env: 'SQLITE_LLM_LOGS_PATH', value: process.env.SQLITE_LLM_LOGS_PATH, relocateWith: 'QUILLTAP_DATA_DIR' },
    );
  });

  it('treats an empty variable as unset', () => {
    for (const env of RETIRED) process.env[env] = '';
    const { assertNoRetiredDatabasePathOverrides } = loadConfig();

    expect(() => assertNoRetiredDatabasePathOverrides()).not.toThrow();
    expect(logger().warn).not.toHaveBeenCalled();
  });

  it('follows QUILLTAP_DATA_DIR: the default file is wherever the instance is', () => {
    const other = path.join(base, 'other-instance');
    process.env.QUILLTAP_DATA_DIR = other;
    process.env.SQLITE_PATH = path.join(base, 'data', 'quilltap.db');
    const { assertNoRetiredDatabasePathOverrides, RetiredDatabasePathOverrideError } = loadConfig();

    // Right file name, wrong instance: still a moved database.
    expect(() => assertNoRetiredDatabasePathOverrides()).toThrow(RetiredDatabasePathOverrideError);
  });
});

describe('the retirement holds everywhere', () => {
  const ROOT = path.resolve(__dirname, '../../../..');
  const DOOR = path.join('lib', 'database', 'config.ts');

  function walk(dir: string, out: string[] = []): string[] {
    if (!fs.existsSync(dir)) return out;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name.startsWith('.') || entry.name === '__tests__') continue;
        walk(full, out);
      } else if (/\.(ts|tsx|js|mjs|cjs)$/.test(entry.name) && !/\.test\./.test(entry.name)) {
        out.push(full);
      }
    }
    return out;
  }

  it('no code but lib/database/config.ts reads the retired variables', () => {
    const files = [
      ...['lib', 'app', 'migrations', 'scripts', 'packages/quilltap/lib', 'packages/quilltap/bin'].flatMap((dir) =>
        walk(path.join(ROOT, dir)),
      ),
      path.join(ROOT, 'instrumentation.ts'),
      path.join(ROOT, 'server.ts'),
    ];
    const offenders: string[] = [];
    for (const file of files) {
      const rel = path.relative(ROOT, file);
      if (rel === DOOR) continue;
      fs.readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (/\bSQLITE_(PATH|LLM_LOGS_PATH|MOUNT_INDEX_PATH)\b/.test(line)) offenders.push(`${rel}:${i + 1}`);
        });
    }
    expect(offenders).toEqual([]);
  });

  it('start-up checks before it claims the lock, converts, guards, optimizes or migrates', () => {
    const source = fs.readFileSync(path.join(ROOT, 'instrumentation.ts'), 'utf8');
    const at = (needle: string) => {
      const index = source.indexOf(needle);
      expect(index).toBeGreaterThan(-1);
      return index;
    };

    const check = at('assertNoRetiredDatabasePathOverrides();');
    expect(check).toBeLessThan(at('claimInstanceLockForStartup()'));
    expect(check).toBeLessThan(at('convertDatabaseToEncrypted(mainDbPath'));
    expect(check).toBeLessThan(at('checkVersionGuard()'));
    expect(check).toBeLessThan(at('runDailyDbOptimize()'));
    expect(check).toBeLessThan(at('migrationRunner.runMigrations()'));
  });
});
