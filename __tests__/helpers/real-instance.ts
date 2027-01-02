/**
 * A real, throwaway Quilltap instance for integration suites.
 *
 * Builds an instance directory under the OS temp folder, runs the migration
 * runner against it the way start-up does (`migrationRunner.runMigrations()`,
 * which creates a new instance at the current schema), then
 * connects the real SQLite backend to all three databases (main, mount index,
 * LLM logs) and touches every repository once, so the dedicated-database
 * repositories create their tables as a running server's first requests do.
 * Reads and writes then go through `getRepositories()` against real files.
 *
 * With `{ template: true }` the first call in a Jest worker builds that
 * instance and sets it aside, and every call, the first included, connects to
 * a copy of its files. Prefer it: it connects in about a third of the time. A
 * suite about the migrations or about what a start-up finds builds its own
 * instance.
 *
 * The suite's first import is `./real-instance-mocks`, which has the mocks an
 * instance needs: the real driver, manager and factory, and stand-ins for the
 * checkpoint timers and the instance lock.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Database } from 'better-sqlite3';

import { initializeDatabase, closeDatabase, _resetForTesting } from '@/lib/database/manager';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawLLMLogsDatabase } from '@/lib/database/backends/sqlite/llm-logs-client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { _endDeferredWorkForTesting, _reopenDeferredWorkForTesting } from '@/lib/process/deferred-work';
import { getRepositories, _resetRepositoriesForTesting } from '@/lib/repositories/factory';
import { processSingleton } from '@/lib/utils/process-singleton';
import type { InstanceDatabase } from '@/migrations/bootstrap/schema-snapshot';
import type { MigrationRunResult } from '@/migrations/types';

const LIFECYCLE_EVENTS = ['SIGTERM', 'SIGINT', 'SIGHUP', 'uncaughtException', 'unhandledRejection'] as const;

const RAW_HANDLES: Record<InstanceDatabase, () => Database | null> = {
  main: getRawDatabase,
  mountIndex: getRawMountIndexDatabase,
  llmLogs: getRawLLMLogsDatabase,
};

export interface RealInstance {
  /** The instance's base directory (`data/`, `files/`, `logs/` live under it). */
  baseDir: string;
  /**
   * Damage a table, in whichever database has it, so that every read and write
   * of it is a real `SQLITE_CORRUPT`, on every connection. The rest of the
   * database still works. The table is damaged and not dropped: a repository
   * that ensures its table would make a dropped one again and find it empty.
   *
   * @returns mends the table; its rows are as they were
   */
  breakTable(name: string): () => void;
  /**
   * Shut one database's handle and leave it in place, so that every statement
   * on it fails until the instance stops.
   */
  closeDatabase(name: InstanceDatabase): void;
  /**
   * Stop the job processor, its child and its dispatcher, and wait for the work
   * their last batches left behind, if the suite used them; stop the folder
   * watchers that a restore or the suite started; drop the deferred
   * work that waits for its timer and wait for what is running; then close the
   * databases, restore the environment and delete the directory.
   */
  stop(): Promise<void>;
}

interface FreshInstanceOptions {
  template?: false;
  /**
   * Build the instance by running every migration from the 2.8 schema
   * instead of creating it at the current schema (`migrations/bootstrap`).
   */
  replayChain?: boolean;
  /**
   * Called with the instance's directory set and empty, before the migration
   * runner starts: to lay down files a start-up would find there.
   */
  beforeMigrations?: (baseDir: string) => void;
  /**
   * Called when the migration runner has finished and closed its connection,
   * before the backend connects and the repositories create anything.
   */
  afterMigrations?: (baseDir: string, result: MigrationRunResult) => void;
}

interface TemplateInstanceOptions {
  /** Copy the worker's template instead of running the migrations. */
  template: true;
  replayChain?: never;
  beforeMigrations?: never;
  afterMigrations?: never;
}

export type RealInstanceOptions = FreshInstanceOptions | TemplateInstanceOptions;

/**
 * Create the instance and connect. Throws if any migration failed, deferred
 * failures included, naming it, since a half-migrated instance proves nothing.
 */
export async function startRealInstance(
  prefix: string,
  options: RealInstanceOptions = {},
): Promise<RealInstance> {
  const template = options.template ? await ensureTemplate() : undefined;
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));
  const connection = await connect(baseDir, {
    // Nothing here has to outlive a power cut.
    environment: template === undefined ? {} : { SQLITE_SYNCHRONOUS: 'off' },
    prepare: () => (template === undefined
      ? migrate(baseDir, options)
      : fs.cpSync(template, baseDir, { recursive: true, mode: fs.constants.COPYFILE_FICLONE })),
  });
  if (template === undefined) await touchEveryRepository();

  return {
    baseDir,
    breakTable,
    closeDatabase(name) {
      openHandle(name).close();
    },
    async stop() {
      await connection.disconnect();
      fs.rmSync(baseDir, { recursive: true, force: true });
    },
  };
}

// ---------------------------------------------------------------------------
// The template
// ---------------------------------------------------------------------------

/**
 * The folder of this worker's template, built if this is the first call in the
 * worker. The folder and not a variable holds it: each test file has its own
 * modules and globals. `jest.global-setup.js` makes the place for it and
 * `jest.global-teardown.js` removes it, so no run sees another's.
 */
async function ensureTemplate(): Promise<string> {
  const root = process.env.QUILLTAP_TEST_TEMPLATES;
  if (!root) throw new Error('startRealInstance: QUILLTAP_TEST_TEMPLATES is not set; jest.global-setup.js sets it');
  const template = path.join(root, `instance-${process.env.JEST_WORKER_ID ?? '1'}`);
  if (fs.existsSync(template)) return template;

  // Built beside its place and then renamed, so that a build that fails, or a
  // worker that dies in one, leaves no half a template behind.
  const building = fs.mkdtempSync(path.join(root, 'building-'));
  const connection = await connect(building, {
    environment: { SQLITE_SYNCHRONOUS: 'off' },
    prepare: () => migrate(building, {}),
  });
  try {
    await touchEveryRepository();
  } finally {
    await connection.disconnect();
  }
  fs.renameSync(building, template);
  return template;
}

// ---------------------------------------------------------------------------
// Building and connecting
// ---------------------------------------------------------------------------

/** Point the process at `baseDir`, let `prepare` fill it, and connect the backend. */
async function connect(
  baseDir: string,
  { environment, prepare }: { environment: Record<string, string>; prepare: () => void | Promise<void> },
): Promise<{ disconnect(): Promise<void> }> {
  const wanted: Record<string, string> = { ...environment, QUILLTAP_DATA_DIR: baseDir };
  const saved = Object.keys(wanted).map((name) => [name, process.env[name]] as const);
  Object.assign(process.env, wanted);
  const listenersBefore = new Map(
    LIFECYCLE_EVENTS.map((event) => [event, process.listeners(event as NodeJS.Signals)]),
  );

  _resetForTesting();
  // A repository remembers that it has ensured its table. An instance started
  // earlier in this process must not answer for this one's databases.
  _resetRepositoriesForTesting();
  _reopenDeferredWorkForTesting();
  await prepare();
  await initializeDatabase();

  return {
    async disconnect() {
      await finishJobWork();
      await stopFolderWatchers();
      // The follow-up to a write into a store, two seconds after it, would
      // otherwise start when this database, or all of Jest, has gone.
      await _endDeferredWorkForTesting();
      await closeDatabase();
      // A suite that read the ledger (`loadMigrationState`) reopened the
      // migration connection; left open, the next instance in this process
      // would run its migrations against this one's deleted file.
      const { migrationRunner } = await import('@/migrations');
      await migrationRunner.cleanup();
      _resetForTesting();
      _resetRepositoriesForTesting();
      for (const [name, value] of saved) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      // Connecting the backend installs the process's stop and fatal handlers
      // (lib/process-lifecycle.ts); left on the worker, Jest's own SIGTERM at
      // the end of the run would run a real shutdown.
      for (const event of LIFECYCLE_EVENTS) {
        const kept = listenersBefore.get(event) ?? [];
        for (const listener of process.listeners(event as NodeJS.Signals)) {
          if (!kept.includes(listener)) process.removeListener(event, listener as (...args: unknown[]) => void);
        }
      }
      (globalThis as { __quilltapProcessLifecycle?: unknown }).__quilltapProcessLifecycle = undefined;
    },
  };
}

/**
 * A restore ends by watching the folders of the stores it brought, and an open
 * watcher keeps Jest from exiting. The module is loaded only when one runs.
 */
async function stopFolderWatchers(): Promise<void> {
  const running = processSingleton('mount-index.watcher.watchers', () => new Map<string, unknown>());
  if (running.size === 0) return;
  const { stopMountWatchers } = await import('@/lib/mount-index/watcher');
  stopMountWatchers();
}

/**
 * Applying a job's writes starts hooks that nobody waits for, and they use the
 * databases. A job child is a process of its own, which keeps Jest from
 * exiting. The state of the processor and of the dispatcher is there only in a
 * suite that used them; one that did not is spared loading the modules.
 */
async function finishJobWork(): Promise<void> {
  if (globalThis.__quilltapJobHost) {
    const { stopProcessor } = await import('@/lib/background-jobs/host/processor-host');
    await stopProcessor();
    // What the child sent before it went.
    await Promise.allSettled([...globalThis.__quilltapJobHost.pendingParentWork]);
  }
  if (!globalThis.__quilltapJobDispatcher) return;
  const { settlePostCommitWork, stopDispatcher } = await import('@/lib/background-jobs/host/job-dispatcher');
  stopDispatcher();
  await settlePostCommitWork();
}

async function migrate(baseDir: string, options: RealInstanceOptions): Promise<void> {
  // Loaded here rather than at the top so a suite that never starts an
  // instance does not pull in every migration.
  const { migrationRunner } = await import('@/migrations');
  options.beforeMigrations?.(baseDir);
  const result = await migrationRunner.runMigrations({ replayChain: options.replayChain });
  await migrationRunner.cleanup();
  // A resumable migration's failure is deferred to the next boot, which
  // leaves `result.success` true; a fresh instance should have none, so each
  // migration's own result is checked too.
  const failed = result.results.filter((r) => !r.success).map((r) => `${r.id}: ${r.error ?? r.message}`);
  if (!result.success || failed.length > 0) {
    throw new Error(`Migrations failed on the test instance: ${failed.join('; ') || result.error}`);
  }

  options.afterMigrations?.(baseDir, result);
}

/**
 * The dedicated-database repositories (mount index, LLM logs) create their
 * tables on first access; a joined read before then finds no table.
 */
async function touchEveryRepository(): Promise<void> {
  const repos = getRepositories() as unknown as Record<string, { findAll?: () => Promise<unknown> }>;
  for (const repo of Object.values(repos)) {
    if (repo && typeof repo.findAll === 'function') await repo.findAll();
  }
  // `api_keys` is the one table a repository reaches outside its own
  // `findAll`: the connections repository ensures it, with its generated
  // `idx_api_keys_createdAt`, on the first read of the keys (#767).
  await getRepositories().connections.getApiKeys();
}

// ---------------------------------------------------------------------------
// Damage
// ---------------------------------------------------------------------------

function openHandle(name: InstanceDatabase): Database {
  const db = RAW_HANDLES[name]();
  if (!db?.open) throw new Error(`The test instance's ${name} database is not open`);
  return db;
}

/** Numbers the triggers, so that a table may be broken twice. */
let triggersMade = 0;

/**
 * The table's root page is taken for an index's, and the root page of each of
 * its indexes for a table's. SQLite sees at the first step into either that
 * the page is of the wrong kind. The indexes go too, because a read that an
 * index answers by itself never opens the table.
 *
 * A `DELETE` with no `WHERE` is the one statement that would not see it: SQLite
 * clears such a table by its pages and asks nothing of them, so it would empty
 * the other index and leave this table whole. A table with a trigger is deleted
 * from row by row, so a broken one has a trigger that does nothing. It is part of
 * the schema and not `TEMP`, because every connection must see it.
 */
function breakTable(name: string): () => void {
  interface SchemaRow { rowid: number; type: string; rootpage: number }
  const holder = (Object.keys(RAW_HANDLES) as InstanceDatabase[])
    .map((key) => RAW_HANDLES[key]())
    .find((db) => db?.open && db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
  if (!holder) throw new Error(`breakTable: no open database of the test instance has a table "${name}"`);

  const own = holder
    .prepare('SELECT rowid, type, rootpage FROM sqlite_master WHERE tbl_name = ? AND rootpage > 0')
    .all(name) as SchemaRow[];
  const pagesOf = (type: string) => holder
    .prepare('SELECT rootpage FROM sqlite_master WHERE type = ? AND tbl_name <> ? AND rootpage > 0')
    .pluck().all(type, name) as number[];
  const pages: Record<string, number[]> = { table: pagesOf('index'), index: pagesOf('table') };
  // A virtual table has no page of its own, and a table WITHOUT ROWID has an index's.
  const kind = holder.prepare('SELECT type, wr FROM pragma_table_list WHERE name = ?').get(name) as { type: string; wr: number };
  if (kind.type !== 'table' || kind.wr === 1) throw new Error(`breakTable: "${name}" is not an ordinary table`);

  const point = (rows: SchemaRow[]) => {
    holder.unsafeMode(true);
    try {
      holder.pragma('writable_schema = ON');
      const update = holder.prepare('UPDATE sqlite_master SET rootpage = ? WHERE rowid = ?');
      holder.transaction(() => {
        for (const row of rows) update.run(row.rootpage, row.rowid);
        // Other connections, and statements already prepared, read the schema again.
        holder.pragma(`schema_version = ${(holder.pragma('schema_version', { simple: true }) as number) + 1}`);
      })();
    } finally {
      holder.pragma('writable_schema = RESET');
      holder.unsafeMode(false);
    }
  };
  const trigger = `break_table_${++triggersMade}`;
  holder.exec(`CREATE TRIGGER "${trigger}" BEFORE DELETE ON "${name}" BEGIN SELECT 1; END`);
  // A page each: SQLite refuses two indexes of one table on the same page.
  point(own.map((row, i) => ({ ...row, rootpage: pages[row.type][i % pages[row.type].length] })));
  return () => {
    point(own);
    holder.exec(`DROP TRIGGER "${trigger}"`);
  };
}
