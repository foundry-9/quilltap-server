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
 * (a variable naming exactly the default file), and that nothing else reads
 * the variables. That start-up checks before anything opens a database is
 * pinned against the phase table, in `__tests__/unit/lib/startup/phase-table.test.ts`.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { defineFence } from '../../../helpers/fence';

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

defineFence({
  name: 'only the database config reads the retired path variables',
  door: 'QUILLTAP_DATA_DIR, through lib/database/config.ts',
  roots: ['lib', 'migrations', 'scripts', 'packages/quilltap/lib', 'packages/quilltap/bin', 'server'],
  extensions: ['.ts', '.tsx', '.js', '.mjs', '.cjs'],
  sees: ['lib/database/config.ts', 'packages/quilltap/bin/quilltap.js'],
  find: /\bSQLITE_(?:PATH|LLM_LOGS_PATH|MOUNT_INDEX_PATH)\b/,
  allowed: { 'lib/database/config.ts': 'refuses a retired variable that is set' },
  catches: [
    'const file = process.env.SQLITE_PATH',
    "const file = process.env['SQLITE_LLM_LOGS_PATH']",
    'const { SQLITE_MOUNT_INDEX_PATH } = process.env',
  ],
  passes: ['const dir = process.env.QUILLTAP_DATA_DIR'],
});
