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
 * The calling suite must declare these mocks itself (Jest hoists `jest.mock`
 * per file, so a helper cannot do it for them):
 *
 *   - `better-sqlite3` → the real binding by absolute path (the root
 *     `__mocks__/better-sqlite3.ts` stands in for it otherwise);
 *   - `jest.unmock('@/lib/database/manager')`,
 *     `jest.unmock('@/lib/repositories/factory')` and
 *     `jest.unmock('@/lib/plugins/provider-validation')` (all mocked in
 *     `jest.setup.ts`; the last one's stand-in lacks functions profile reads
 *     call);
 *   - the integrity-check and checkpoint timers of the three databases and
 *     the instance lock, which would otherwise keep the worker alive.
 *
 * See `__tests__/integration/lib/repositories/single-user-equivalence.integration.test.ts`
 * for the block to copy.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import { initializeDatabase, closeDatabase, _resetForTesting } from '@/lib/database/manager';
import { getRepositories, _resetRepositoriesForTesting } from '@/lib/repositories/factory';
import type { MigrationRunResult } from '@/migrations/types';

const LIFECYCLE_EVENTS = ['SIGTERM', 'SIGINT', 'uncaughtException', 'unhandledRejection'] as const;

export interface RealInstance {
  /** The instance's base directory (`data/`, `files/`, `logs/` live under it). */
  baseDir: string;
  /** Close the databases, restore the environment and delete the directory. */
  stop(): Promise<void>;
}

/**
 * Create the instance, migrate it and connect. Throws if any migration
 * failed, deferred failures included, naming it, since a half-migrated
 * instance proves nothing.
 */
export interface RealInstanceOptions {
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

export async function startRealInstance(
  prefix: string,
  options: RealInstanceOptions = {},
): Promise<RealInstance> {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));
  const savedDataDir = process.env.QUILLTAP_DATA_DIR;
  process.env.QUILLTAP_DATA_DIR = baseDir;
  const listenersBefore = new Map(
    LIFECYCLE_EVENTS.map((event) => [event, process.listeners(event as NodeJS.Signals)]),
  );

  _resetForTesting();
  // A repository remembers that it has ensured its table. An instance started
  // earlier in this process must not answer for this one's databases.
  _resetRepositoriesForTesting();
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

  await initializeDatabase();

  // The dedicated-database repositories (mount index, LLM logs) create their
  // tables on first access; a joined read before then finds no table.
  const repos = getRepositories() as unknown as Record<string, { findAll?: () => Promise<unknown> }>;
  for (const repo of Object.values(repos)) {
    if (repo && typeof repo.findAll === 'function') await repo.findAll();
  }
  // `api_keys` is the one table a repository reaches outside its own
  // `findAll`: the connections repository ensures it, with its generated
  // `idx_api_keys_createdAt`, on the first read of the keys (#767).
  await getRepositories().connections.getApiKeys();

  return {
    baseDir,
    async stop() {
      await closeDatabase();
      // A suite that read the ledger (`loadMigrationState`) reopened the
      // migration connection; left open, the next instance in this process
      // would run its migrations against this one's deleted file.
      await migrationRunner.cleanup();
      _resetForTesting();
      _resetRepositoriesForTesting();
      if (savedDataDir === undefined) delete process.env.QUILLTAP_DATA_DIR;
      else process.env.QUILLTAP_DATA_DIR = savedDataDir;
      fs.rmSync(baseDir, { recursive: true, force: true });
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
