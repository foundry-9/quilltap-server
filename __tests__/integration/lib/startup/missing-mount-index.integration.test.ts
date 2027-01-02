/**
 * A start with the mount index missing stops (refactor 5.1, S15.P22, #1690).
 *
 * The mount index holds every character's vault. Opened with a call that makes
 * a missing file, it came back empty: the start went on, made new built-in
 * stores, pointed the instance settings at them, and every character was
 * dropped from the lists. On a real instance, the phases of a start that read
 * or write the databases are run in the table's order, as often as a case needs.
 */

jest.unmock('@/lib/startup/startup-state');
jest.unmock('@/lib/file-storage/character-vault-bridge');
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
jest.mock('@/lib/mount-index/db-store-events', () => ({
  ...jest.requireActual('@/lib/mount-index/db-store-events'), onDocumentWritten: jest.fn(),
}));

import '../../../helpers/real-instance-mocks';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { withJobsHeld } from '../../../helpers/jobs-held';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { whileReadsFail } from '../../../helpers/failing-reads';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { createBackup } from '@/lib/backup/backup-service';
import { deleteAllUserData } from '@/lib/backup/restore/delete-service';
import { parseBackupZip } from '@/lib/backup/restore/archive';
import { restore } from '@/lib/backup/restore/restore';
import { closeDatabase, _resetForTesting } from '@/lib/database/manager';
import { closeMountIndexSQLiteClient, getMountIndexSQLiteClient } from '@/lib/database/backends/sqlite/mount-index-client';
import { snapshotDatabase } from '@/lib/database/backends/sqlite/snapshot';
import { loadMountIndexConfig } from '@/lib/database/config';
import { getMountIndexDatabasePath, getLLMLogsDatabasePath, getSQLiteDatabasePath } from '@/lib/paths';
import { _endDeferredWorkForTesting, _reopenDeferredWorkForTesting } from '@/lib/process/deferred-work';
import { restoreInstanceSettingRows } from '@/lib/instance-settings/restore-rows';
import { readInstanceSettingTextSync, writeInstanceSettingTextSync } from '@/lib/instance-settings/raw-sync';
import { ensureCharacterVault } from '@/lib/mount-index/character-vault';
import { getRepositories, _resetRepositoriesForTesting } from '@/lib/repositories/factory';
import { runDailyDbOptimize } from '@/lib/startup/daily-db-optimize';
import { findMountIndexProblem } from '@/lib/startup/mount-index-gate';
import { createStartupContext, runStartupPhases, type StartupRunOutcome } from '@/lib/startup/phases/runner';
import { SERVER_STARTUP_PHASES } from '@/lib/startup/phases/server';
import { startupProgress } from '@/lib/startup/progress';
import { startupState } from '@/lib/startup/startup-state';
import { logger } from '@/lib/logger';
import { closeSQLite, getSQLiteDatabase, openEncryptedSqlite, openMountIndexDbIfPresent, openOrCreateMountIndexDb } from '@/migrations/lib/database-utils';
import type { Migration } from '@/migrations/types';

/** What of a start touches the databases, up to the stores being sure. */
const PHASES = new Set([
  'version-guard',
  'mount-index-gate',
  'daily-db-optimize',
  'run-migrations',
  'verify-structural-tables',
  'settle-interrupted-store-work',
  'ensure-built-in-stores',
  'character-vault-backfill',
  'project-store-backfill',
  'project-scenarios',
]);

let instance: RealInstance;
let originals: string;
const mountIndex = () => getMountIndexDatabasePath();
const dataDir = () => path.dirname(mountIndex());

/** Close everything, as the end of a process does, and leave the files. */
async function shutDown(): Promise<void> {
  await _endDeferredWorkForTesting();
  await closeDatabase();
  closeSQLite();
  _resetForTesting();
  _resetRepositoriesForTesting();
  _reopenDeferredWorkForTesting();
  startupState.reset();
  startupState.setPepperState('resolved');
}

/** With `gate: false`, a start as it was before S15.P22, which made the file by opening it. */
async function start({ gate = true } = {}): Promise<StartupRunOutcome> {
  await shutDown();
  if (!gate) openEncryptedSqlite(mountIndex()).close();
  const ctx = createStartupContext({ logger, startupState, startupProgress });
  const outcome = await runStartupPhases(SERVER_STARTUP_PHASES.filter((phase) => PHASES.has(phase.id) && (gate || phase.id !== 'mount-index-gate')), 'server', ctx);
  await ctx.vaultBackfillSettled;
  return outcome;
}

const names = async () => (await getRepositories().characters.findAll()).map((character) => character.name).sort();

/** The main database's settings and the stores its characters name, read from the closed file. */
function mainRows(): unknown {
  const db = openEncryptedSqlite(getSQLiteDatabasePath());
  try {
    return {
      settings: db.prepare(`SELECT "key", "value" FROM "instance_settings" ORDER BY "key"`).all(),
      vaults: db.prepare(`SELECT "id", "characterDocumentMountPointId" AS vault FROM "characters" ORDER BY "id"`).all(),
      ledger: db.prepare(`SELECT COUNT(*) AS n FROM "migrations_state"`).get(),
    };
  } finally {
    db.close();
  }
}

async function addCharacter(name: string): Promise<void> {
  const { characters } = getRepositories();
  const made = await characters.create({ userId: SINGLE_USER_ID, name } as never);
  const raw = await characters.findByIdRaw(made.id);
  if (!raw!.characterDocumentMountPointId) await ensureCharacterVault(raw!);
}

/** The stores that the settings and the project name. */
function pointers(): unknown {
  const db = openEncryptedSqlite(getSQLiteDatabasePath());
  try {
    return {
      builtIn: db.prepare(`SELECT "key", "value" FROM "instance_settings" WHERE "key" LIKE '%MountPointId' ORDER BY "key"`).all(),
      projects: db.prepare(`SELECT "name", "officialMountPointId" FROM "projects"`).all(),
    };
  } finally {
    db.close();
  }
}

/** The migrations that make the file for an instance that has none. */
const CREATORS = [
  'convert-project-files-to-document-stores-v1', 'create-group-join-tables-v1', 'provision-general-mount-v1', 'provision-lantern-backgrounds-mount-v1', 'provision-user-uploads-mount-v1',
];

const CAST = ['Ambrose Quillfeather', 'Lavinia Thrupp'];

beforeAll(async () => {
  originals = fs.mkdtempSync(path.join(os.tmpdir(), 'missing-mount-index-kept-'));
  instance = await startRealInstance('missing-mount-index');
  for (const name of CAST) await addCharacter(name);
  await getRepositories().projects.create({ userId: SINGLE_USER_ID, name: 'The Gazette', description: 'A weekly' } as never);
  expect(await names()).toEqual(CAST);
  // One start with everything there, so that the files are as a start leaves them.
  expect(await start()).toBe('completed');
  expect(await names()).toEqual(CAST);
  await shutDown();
  fs.cpSync(dataDir(), originals, { recursive: true });
}, 240_000);

afterEach(async () => {
  await shutDown();
  fs.rmSync(dataDir(), { recursive: true, force: true });
  fs.cpSync(originals, dataDir(), { recursive: true });
});

afterAll(async () => {
  await instance?.stop();
  fs.rmSync(originals, { recursive: true, force: true });
});

/** The start stopped at the missing file, and the server would stay up to say so. */
function expectStopped(cause: 'missing' | 'empty'): void {
  expect(startupState.getStartupStop()).toMatchObject({
    reason: 'file-unavailable',
    fileProblem: { file: 'mount-index', cause, fileName: 'quilltap-mount-index.db', folder: dataDir() },
  });
}

describe('an instance with characters, started with its mount index moved aside', () => {
  it('stops, creates nothing and rewrites no setting; with the file back, every character is there', async () => {
    const aside = path.join(originals, 'quilltap-mount-index.db');
    const before = mainRows();
    fs.rmSync(mountIndex());
    const filesBefore = fs.readdirSync(dataDir()).sort();

    expect(await start()).toBe('halted');

    expect(fs.existsSync(mountIndex())).toBe(false);
    expectStopped('missing');
    await shutDown();
    expect(mainRows()).toEqual(before);
    expect(fs.readdirSync(dataDir()).sort()).toEqual(filesBefore);

    fs.copyFileSync(aside, mountIndex());
    expect(await start()).toBe('completed');
    expect(startupState.getStartupStop()).toBeNull();
    expect(await names()).toEqual(CAST);
  }, 120_000);

  it('stops at a file of no bytes in its place, and leaves it so', async () => {
    const before = mainRows();
    fs.writeFileSync(mountIndex(), '');

    expect(await start()).toBe('halted');

    expectStopped('empty');
    await shutDown();
    expect(fs.statSync(mountIndex()).size).toBe(0);
    expect(mainRows()).toEqual(before);
  }, 120_000);
});

describe('a mount index that an earlier start made in the place of the missing one', () => {
  /** What a start before this rule left: an index with the built-in stores alone, and the settings at them. */
  async function afterAStartThatMadeOne(): Promise<void> {
    fs.rmSync(mountIndex());
    await start({ gate: false });
  }

  it('stops, and with the file back every character is there', async () => {
    await afterAStartThatMadeOne();
    await shutDown();
    const before = mainRows();

    expect(await start()).toBe('halted');

    expectStopped('empty');
    await shutDown();
    expect(mainRows()).toEqual(before);
    fs.copyFileSync(path.join(originals, 'quilltap-mount-index.db'), mountIndex());
    expect(await start()).toBe('completed');
    expect(await names()).toEqual(CAST);
  }, 120_000);

  /**
   * What becomes of work saved there, before this rule. The new character's row
   * is in the main database and its vault in the file that was made: a start
   * goes on while that file is there, and the character is out of sight when the
   * old one is back.
   */
  it('goes on once a character was made in it; with the old file back that one is out of sight, and the pointers are healed', async () => {
    const before = pointers();
    await afterAStartThatMadeOne();
    expect(pointers()).not.toEqual(before);
    await addCharacter('Hortensia Plimsoll');

    expect(await start()).toBe('completed');
    expect(await names()).toEqual(['Hortensia Plimsoll']);

    await shutDown();
    fs.copyFileSync(path.join(originals, 'quilltap-mount-index.db'), mountIndex());
    expect(await start()).toBe('completed');
    expect(await names()).toEqual(CAST);
    expect((await getRepositories().characters.findAllRaw()).map((row) => row.name)).toContain('Hortensia Plimsoll');
    expect(pointers()).toEqual(before);
    expect((await getRepositories().projects.findAll()).map((project) => project.description)).toEqual(['A weekly']);
  }, 120_000);
});

describe('a mount index without a store, or without the vaults, that is right', () => {
  const inMountIndex = (work: (db: ReturnType<typeof openEncryptedSqlite>) => void) => {
    const db = openEncryptedSqlite(mountIndex());
    try { work(db); } finally { db.close(); }
  };
  const inMain = (sql: string) => {
    const db = openEncryptedSqlite(getSQLiteDatabasePath());
    try { db.exec(sql); } finally { db.close(); }
  };

  it('starts after a restore that was cut short before its stores', async () => {
    await shutDown();
    inMountIndex((db) => db.exec('DELETE FROM doc_mount_points'));
    expect(await start()).toBe('completed');
  }, 120_000);

  it('starts after a wipe, which leaves the settings naming stores that are gone', async () => {
    await shutDown();
    inMain('DELETE FROM characters; DELETE FROM projects');
    inMountIndex((db) => db.exec('DELETE FROM doc_mount_points'));
    expect(await start()).toBe('completed');
    expect(await getRepositories().docMountPoints.findAll()).toHaveLength(3);
  }, 120_000);

  it('starts while one character of two has lost its vault', async () => {
    await shutDown();
    inMountIndex((db) => db.exec(`DELETE FROM doc_mount_points WHERE name LIKE 'Ambrose%'`));
    expect(await start()).toBe('completed');
    expect(startupState.getStartupStop()).toBeNull();
  }, 120_000);

  it('starts while the only character has lost its vault and other stores are in use', async () => {
    await start();
    await getRepositories().docMountPoints.create({
      name: 'Seaside Notes', basePath: '', mountType: 'database', storeType: 'documents', includePatterns: [], excludePatterns: [],
      enabled: true, lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
      fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
    } as never);
    await shutDown();
    inMain(`DELETE FROM characters WHERE name LIKE 'Lavinia%'`);
    inMountIndex((db) => db.exec(`DELETE FROM doc_mount_points WHERE storeType = 'character'`));

    expect(await start()).toBe('completed');
    expect(startupState.getStartupStop()).toBeNull();
  }, 120_000);

  it('does not take a failed read of the characters for a sound file', async () => {
    await shutDown();
    const asked = await whileReadsFail(
      getSQLiteDatabase(), (sql) => /FROM "characters"/.test(sql) && !/COUNT/.test(sql), findMountIndexProblem,
    );
    expect(asked.hits).toBe(1);
    expect(asked.error?.message).toBe('disk I/O error');
  }, 120_000);

  it('starts while every character is archived and no vault is there', async () => {
    await shutDown();
    inMain(`UPDATE characters SET archivedAt = '2026-01-01T00:00:00.000Z'`);
    inMountIndex((db) => db.exec(`DELETE FROM doc_mount_points WHERE storeType = 'character'`));
    expect(await start()).toBe('completed');
  }, 120_000);

  it('stops for an instance without characters too, when the file is missing', async () => {
    await shutDown();
    inMain('DELETE FROM characters');
    fs.rmSync(mountIndex());
    expect(await start()).toBe('halted');
    expectStopped('missing');
  }, 120_000);

  it('leaves a file that does not open to what opens it next', async () => {
    await shutDown();
    fs.writeFileSync(mountIndex(), 'This is no database, and it is not empty either.'.repeat(200));
    expect(await findMountIndexProblem()).toBeNull();
  }, 120_000);

  it('goes on without the LLM logs, with a warning', async () => {
    await shutDown();
    fs.rmSync(getLLMLogsDatabasePath());
    expect(await start()).toBe('completed');
    expect(fs.existsSync(getLLMLogsDatabasePath())).toBe(true);
    const warnings = jest.mocked(logger.child).mock.results.flatMap(({ value }) => (value.warn as jest.Mock).mock.calls.map((call: unknown[]) => call[0]));
    expect(warnings).toContainEqual(expect.stringMatching(/LLM logs database is not there/));
    expect(await names()).toEqual(CAST);
  }, 120_000);
});

const UNFINISHED = 'restore_unfinished_v1';

describe('a restore that was cut short', () => {
  const zips: string[] = [];
  const unfinished = () => readInstanceSettingTextSync(UNFINISHED);
  const backUp = async () => {
    const { zipPath } = await createBackup(SINGLE_USER_ID);
    zips.push(zipPath);
    return zipPath;
  };
  afterEach(() => zips.splice(0).forEach((zip) => fs.rmSync(zip, { force: true })));

  /** The data folder as a process leaves it that dies as the restore asks for its `nth` store. */
  async function dieAtStore(nth: number, mode: 'replace' | 'new-account', zip: string): Promise<void> {
    const dead = fs.mkdtempSync(path.join(os.tmpdir(), 'missing-mount-index-dead-'));
    const stores = getRepositories().docMountPoints;
    const create = stores.create.bind(stores);
    let asked = 0;
    const spy = jest.spyOn(stores, 'create').mockImplementation(async (...args) => {
      if (++asked === nth) fs.cpSync(dataDir(), dead, { recursive: true });
      return create(...args);
    });
    try {
      await restore(zip, { mode });
    } finally {
      spy.mockRestore();
    }
    expect(asked).toBeGreaterThanOrEqual(nth);
    await shutDown();
    fs.rmSync(dataDir(), { recursive: true });
    fs.cpSync(dead, dataDir(), { recursive: true });
    fs.rmSync(dead, { recursive: true });
  }

  async function startsTwice(): Promise<void> {
    expect(await start()).toBe('completed');
    expect(await start()).toBe('completed');
    expect(startupState.getStartupStop()).toBeNull();
  }

  const storeTypes = () => {
    const db = openEncryptedSqlite(mountIndex());
    try { return db.prepare('SELECT storeType FROM doc_mount_points').pluck().all(); } finally { db.close(); }
  };

  it('before its first store starts twice, and the restore can be run again', async () => {
    await start();
    const zip = await backUp();
    await dieAtStore(1, 'replace', zip);
    expect(storeTypes()).toEqual([]);

    await startsTwice();

    expect(unfinished()).not.toBeNull();
    await restore(zip, { mode: 'replace' });
    expect(await names()).toEqual(CAST);
    expect(unfinished()).toBeNull();
  }, 240_000);

  it('after a store that is no vault starts twice', async () => {
    await start();
    await dieAtStore(2, 'replace', await backUp());
    expect(storeTypes()).toEqual(['documents']);

    await startsTwice();
  }, 240_000);

  it('beside what an instance without characters had starts twice', async () => {
    await start();
    const zip = await backUp();
    await shutDown();
    const db = openEncryptedSqlite(getSQLiteDatabasePath());
    db.exec('DELETE FROM characters');
    db.close();
    const index = openEncryptedSqlite(mountIndex());
    index.exec(`DELETE FROM doc_mount_points WHERE storeType = 'character'`);
    index.close();
    await start();
    await dieAtStore(1, 'new-account', zip);

    await startsTwice();
  }, 240_000);

  it('that ended without a single vault starts twice too', async () => {
    await start();
    const zip = await backUp();
    const stores = getRepositories().docMountPoints;
    const create = stores.create.bind(stores);
    const spy = jest.spyOn(stores, 'create').mockImplementation(async (...args) => {
      if ((args[0] as { storeType: string }).storeType === 'character') throw new Error('disk I/O error');
      return create(...args);
    });
    try {
      await restore(zip, { mode: 'replace' });
    } finally {
      spy.mockRestore();
    }

    await startsTwice();
  }, 240_000);

  it.each(['missing', 'empty'] as const)('still stops at a file that is %s', async (cause) => {
    await start();
    writeInstanceSettingTextSync(UNFINISHED, '2026-01-01T00:00:00.000Z');
    await shutDown();
    fs.rmSync(mountIndex());
    if (cause === 'empty') fs.writeFileSync(mountIndex(), '');

    expect(await start()).toBe('halted');
    expectStopped(cause);
  }, 120_000);

  it('is not carried into another instance by a backup, in either mode', async () => {
    await start();
    writeInstanceSettingTextSync(UNFINISHED, '2026-01-01T00:00:00.000Z');
    const zip = await backUp();
    expect(JSON.stringify((await parseBackupZip(zip)).data.instanceSettings)).not.toContain(UNFINISHED);
    for (const mode of ['replace', 'new-account'] as const) {
      await restoreInstanceSettingRows([{ key: UNFINISHED, value: 'theirs' }], { mode });
      expect(unfinished()).toBe('2026-01-01T00:00:00.000Z');
    }
  }, 120_000);

  it('is over when all data is deleted', async () => {
    await start();
    writeInstanceSettingTextSync(UNFINISHED, '2026-01-01T00:00:00.000Z');
    await withJobsHeld(() => deleteAllUserData());
    expect(unfinished()).toBeNull();
    await startsTwice();
  }, 120_000);
});

describe('who opens the mount index', () => {
  const { openMountIndexDb: openForCli } = jest.requireActual<{ openMountIndexDb: (dir: string, pepper: string | null, opts: object) => unknown }>(
    '@/packages/quilltap/lib/db-helpers.js',
  );

  const UNMADE = /is missing|not found|unable to open database file/;
  /** Each with the main database open and naming stores, and the file gone. What it answers instead: null, or an error. */
  const openers: Array<[string, () => unknown, null | undefined | RegExp]> = [
    ['the server, connecting its databases', () => getMountIndexSQLiteClient(loadMountIndexConfig()), null],
    ['the job child', () => {
      process.env.QUILLTAP_JOB_CHILD = '1';
      try { return getMountIndexSQLiteClient(loadMountIndexConfig()); } finally { delete process.env.QUILLTAP_JOB_CHILD; }
    }, null],
    ['the daily optimize', () => runDailyDbOptimize(new Date('2031-05-05T12:00:00')), undefined],
    ['a migration that reads it', () => openMountIndexDbIfPresent(), null],
    ['a migration that may make it', () => openOrCreateMountIndexDb(), UNMADE],
    ['the command line, to write', () => openForCli(dataDir(), process.env.ENCRYPTION_MASTER_PEPPER ?? null, { readonly: false }), UNMADE],
    ['a snapshot', () => snapshotDatabase('mount-index', path.join(instance.baseDir, 'copy.db')), UNMADE],
  ];

  it.each(openers)('%s does not make it', async (_who, open, answer) => {
    await start();
    closeMountIndexSQLiteClient();
    fs.rmSync(mountIndex());

    const opening = Promise.resolve().then(open);
    if (answer instanceof RegExp) await expect(opening).rejects.toThrow(answer);
    else expect(await opening).toBe(answer);

    expect(fs.existsSync(mountIndex())).toBe(false);
  }, 120_000);

  const shouldRunOf = async (migration: Migration) => migration.shouldRun().catch(() => false);
  it('no migration does, asked or run', async () => {
    const { migrations } = await import('@/migrations/scripts');
    await shutDown();
    fs.rmSync(mountIndex());
    const made: string[] = [];
    for (const migration of migrations) {
      await shouldRunOf(migration);
      if (fs.existsSync(mountIndex())) { made.push(`${migration.id} (asked)`); fs.rmSync(mountIndex()); }
    }
    // The folder that the first of them turns into a store, as a 4.2 left it.
    const project = getSQLiteDatabase().prepare('SELECT id FROM projects').pluck().get() as string;
    const folder = path.join(instance.baseDir, 'files', project);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'notes.md'), '# Notes');
    for (const id of CREATORS) {
      const migration = migrations.find((m) => m.id === id)!;
      const result = await migration.run().catch((error: Error) => ({ success: false, error: error.message }));
      if (fs.existsSync(mountIndex())) { made.push(`${id} (run)`); fs.rmSync(mountIndex()); }
      expect({ id, success: result.success }).toEqual({ id, success: false });
    }
    expect(made).toEqual([]);
    expect(fs.readdirSync(folder)).toEqual(['notes.md']);
    fs.rmSync(folder, { recursive: true });
  }, 120_000);
});

describe('a missing mount index that is right', () => {
  /** An empty data folder, as a new instance's. */
  const emptyFolder = () => {
    fs.rmSync(dataDir(), { recursive: true, force: true });
    fs.mkdirSync(dataDir(), { recursive: true });
  };

  it('starts a new instance', async () => {
    await shutDown();
    emptyFolder();

    expect(await start()).toBe('completed');

    expect(startupState.getStartupStop()).toBeNull();
    expect(fs.existsSync(mountIndex())).toBe(true);
    expect(await getRepositories().docMountPoints.findAll()).toHaveLength(3);
  }, 120_000);

  it('starts an instance from before the mount index, whose migrations make one', async () => {
    await shutDown();
    emptyFolder();
    // The instance as 2.8 left it: a main database, and no other.
    const { sqliteInitialSchemaMigration } = await import('@/migrations/scripts/sqlite-initial-schema');
    await sqliteInitialSchemaMigration.run();
    closeSQLite();
    const db = openEncryptedSqlite(getSQLiteDatabasePath());
    db.prepare(`INSERT INTO "characters" ("id", "userId", "name", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?)`)
      .run('7d5d5f0e-6b0c-4a53-9f5b-3f4c6f0e9a11', SINGLE_USER_ID, 'Percival Wragge', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
    db.close();
    expect(fs.existsSync(mountIndex())).toBe(false);

    expect(await start()).toBe('completed');

    expect(startupState.getStartupStop()).toBeNull();
    expect(await names()).toEqual(['Percival Wragge']);
  }, 240_000);
});
