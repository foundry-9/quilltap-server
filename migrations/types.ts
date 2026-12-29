/**
 * Migration Types
 *
 * Defines the interfaces for version upgrade migrations in Quilltap.
 * These types were originally in the qtap-plugin-upgrade plugin
 * but have been moved to the core app for startup-time execution.
 */

import type { RowRepair } from './lib/row-repairs/types';

/**
 * Result of running a single migration
 */
export interface MigrationResult {
  /** Migration ID */
  id: string;
  /** Whether the migration succeeded */
  success: boolean;
  /** Number of items affected (e.g., profiles converted) */
  itemsAffected: number;
  /** Human-readable message */
  message: string;
  /** Error message if failed */
  error?: string;
  /** Duration in milliseconds */
  durationMs: number;
  /** Timestamp when migration ran */
  timestamp: string;
}

/**
 * Migration definition interface
 */
export interface Migration {
  /** Unique identifier for this migration */
  id: string;
  /** Human-readable description */
  description: string;
  /** Version this migration was introduced */
  introducedInVersion: string;
  /** Dependencies on other migrations (by ID) */
  dependsOn?: string[];
  /**
   * A failure of this migration does not stop the boot. Set it only on a
   * data pass over rows that are already valid, or on a schema rebuild done
   * one table per transaction, where a failure rolls back to the old table
   * and the old table keeps working. Either way it writes no state the rest
   * of startup depends on and a later boot can finish it: its
   * `shouldRun` must still answer true after a failed pass, because the
   * runner records no ledger row for it. The runner logs the failure, defers
   * the migration to the next boot, and carries on. Anything that
   * `dependsOn` a deferred migration is deferred with it.
   */
  resumable?: boolean;
  /**
   * A `false` from `shouldRun` means "not yet", not "nothing to do": the
   * migration waits on something that happens later in startup (a startup
   * task setting an instance flag). The runner never baselines such a
   * migration (see `migrations/lib/baseline.ts`), so it is asked again at
   * every boot until it runs.
   */
  skipMeansNotYet?: boolean;
  /**
   * The migration gives a new instance something it needs beyond tables (a
   * provisioned document store, a seeded row). The bootstrap, which settles
   * every other migration without running it, leaves this one to run on the
   * database it has just created (see `migrations/bootstrap`).
   */
  provisionsNewInstance?: boolean;
  /**
   * For a migration that changes rows a backup carries: the repair a restore
   * and an import run on a file from before it, or why such a file needs none.
   * Neither runs migrations. `carried-rows-declared.test.ts` fails for one that
   * says neither.
   */
  carriedRows?: { repair: RowRepair } | { noRepair: string };
  /** Function to check if migration needs to run */
  shouldRun: () => Promise<boolean>;
  /** Function to run the migration */
  run: () => Promise<MigrationResult>;
  /** Optional rollback function */
  rollback?: () => Promise<MigrationResult>;
}

/**
 * Migration state stored in the migrations tracking collection
 */
export interface MigrationState {
  /** Migrations that have been completed */
  completedMigrations: MigrationRecord[];
  /** Last time migrations were checked */
  lastChecked: string;
  /** Current Quilltap version */
  quilltapVersion: string;
}

/**
 * Record of a completed migration
 */
export interface MigrationRecord {
  /** Migration ID */
  id: string;
  /** When the migration ran */
  completedAt: string;
  /** Version of Quilltap when migration ran */
  quilltapVersion: string;
  /** Items affected */
  itemsAffected: number;
  /** Result message */
  message: string;
}

/**
 * Result of running all migrations
 */
export interface MigrationRunResult {
  /** Whether all migrations succeeded */
  success: boolean;
  /** Number of migrations that ran */
  migrationsRun: number;
  /** Number of migrations skipped (already completed or conditions not met) */
  migrationsSkipped: number;
  /** Results for each migration that ran */
  results: MigrationResult[];
  /** Total duration in milliseconds */
  totalDurationMs: number;
  /** Failed migration IDs */
  failed?: string[];
  /**
   * Migrations that did not complete this boot but do not stop it: resumable
   * migrations that failed, and anything depending on one of those or on a
   * migration whose `shouldRun` threw (`unanswered`). Each is retried at the
   * next boot.
   */
  deferred?: string[];
  /**
   * Migrations whose `shouldRun` threw. Each is skipped for this boot,
   * written to no ledger, asked again at the next one, and reported to the
   * user through the migration-warnings channel (`migrations/lib/warnings.ts`).
   * Its dependents wait with it, as for a deferred migration, and are listed
   * in `deferred` (#744). A `shouldRun` that threw at every boot would hold
   * back everything behind it for good, so none may: a `shouldRun` guards
   * every table and column it names, and
   * `should-run-never-throws.integration.test.ts` asks every registered
   * migration against a database at the current schema.
   */
  unanswered?: string[];
  /**
   * Migrations whose `shouldRun` answered false and which were written to the
   * ledger as settled, because the database cannot hold the legacy data they
   * convert (see `migrations/lib/baseline.ts`).
   */
  baselined?: string[];
  /**
   * Migrations settled without running because this run created the
   * instance's databases at the current schema (see `migrations/bootstrap`).
   */
  createdAtCurrentSchema?: string[];
  /** Error message if overall process failed */
  error?: string;
}
