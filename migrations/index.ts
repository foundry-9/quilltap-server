/**
 * Migration Runner
 *
 * Handles running data migrations at server startup.
 * Migrations MUST complete successfully before the server accepts any requests.
 * If migrations fail, the process exits with code 1. The exception is a
 * migration marked `resumable`: its failure is logged and deferred to the
 * next boot (see `deferResumable`).
 *
 * This ensures data compatibility before any API requests can access the database.
 */

import { logger } from './lib/logger';
import {
  closeDatabase,
  waitForDatabaseReady,
  detectDatabaseBackend,
  isMainDatabaseEmpty,
} from './lib/database-utils';
import { baselineReason, bornVersionOf, INITIAL_SCHEMA_MIGRATION_ID } from './lib/baseline';
import { createInstanceAtCurrentSchema } from './bootstrap';
import { writingThrough } from '../lib/mount-index/write-through';
import { beginMigration, endMigration } from './lib/progress';
import { addMigrationWarning } from './lib/warnings';
import {
  loadMigrationState,
  isMigrationCompleted,
  recordCompletedMigration,
  recordBaselinedMigrations,
  getQuilltapVersion,
  readFreshRunVersion,
  writeFreshRunVersion,
  clearFreshRunVersion,
} from './state';
import type { Migration, MigrationResult, MigrationState, MigrationRunResult } from './types';

// Import all migrations
import { migrations } from './scripts';

// Re-export types for external use
export type { Migration, MigrationResult, MigrationState, MigrationRunResult };

/**
 * Sort migrations by dependencies using topological sort
 */
function sortMigrationsByDependency(migrations: Migration[]): Migration[] {
  const sorted: Migration[] = [];
  const visited = new Set<string>();
  const visiting = new Set<string>();

  function visit(migration: Migration): void {
    if (visited.has(migration.id)) return;
    if (visiting.has(migration.id)) {
      throw new Error(`Circular dependency detected in migrations: ${migration.id}`);
    }

    visiting.add(migration.id);

    // Visit dependencies first
    if (migration.dependsOn) {
      for (const depId of migration.dependsOn) {
        const dep = migrations.find(m => m.id === depId);
        if (dep) {
          visit(dep);
        }
      }
    }

    visiting.delete(migration.id);
    visited.add(migration.id);
    sorted.push(migration);
  }

  for (const migration of migrations) {
    visit(migration);
  }

  return sorted;
}

/**
 * A failed resumable migration is deferred to the next boot rather than
 * stopping this one: no ledger row is written, so its `shouldRun` is asked
 * again next time. Returns false for an ordinary migration, whose failure
 * the caller treats as fatal.
 */
function deferResumable(migration: Migration, deferred: string[]): boolean {
  if (!migration.resumable) return false;
  deferred.push(migration.id);
  logger.warn('Resumable migration deferred to the next boot; continuing startup', {
    context: 'migrations.runMigrations',
    migrationId: migration.id,
  });
  return true;
}

/**
 * MigrationRunner class
 *
 * Orchestrates the execution of all migrations at server startup.
 * Ensures migrations run in dependency order and tracks completion state.
 */
/** What a caller may ask of one run. */
export interface RunMigrationsOptions {
  /**
   * Called once, as soon as the first migration of this run is in the
   * ledger, or as soon as this run has created the instance at the current
   * schema: from then on this version has changed the database. Start-up
   * stores the highest-version marker here (#724), so an older version is
   * refused even if a later migration fails or the process is killed. Not
   * called for a run that runs nothing, nor for baselined migrations, which
   * change no data. A throw is logged and does not fail the run.
   */
  onFirstMigrationRecorded?: () => void | Promise<void>;
  /**
   * Build a new instance by running every migration from
   * `sqlite-initial-schema-v1`, as every version before the bootstrap did,
   * instead of creating it at the current schema. For the snapshot generator
   * and the drift test, which need the schema the chain leaves; start-up
   * never sets it.
   */
  replayChain?: boolean;
}

/** The loading-screen label while a new instance's databases are created. */
const BOOTSTRAP_PROGRESS_LABEL = 'subsystem:migrations:bootstrap';

export class MigrationRunner {
  private migrations: Migration[];

  constructor() {
    this.migrations = migrations;
  }

  /**
   * Run all pending migrations
   *
   * @param options see `RunMigrationsOptions`
   * @returns MigrationRunResult with success status and details
   */
  async runMigrations(options: RunMigrationsOptions = {}): Promise<MigrationRunResult> {
    const startTime = Date.now();
    const results: MigrationResult[] = [];
    let migrationsRun = 0;
    let migrationsSkipped = 0;
    const failed: string[] = [];
    const deferred: string[] = [];
    const unanswered: string[] = [];

    const backend = detectDatabaseBackend();
    logger.info('Starting migration runner', {
      context: 'migrations.runMigrations',
      totalMigrations: this.migrations.length,
      backend,
    });

    // Wait for the database to be ready
    logger.info(`Waiting for ${backend} to be ready`, {
      context: 'migrations.runMigrations',
    });

    const dbReady = await waitForDatabaseReady();
    if (!dbReady) {
      const error = `${backend} not accessible - cannot run migrations`;
      logger.error(error, {
        context: 'migrations.runMigrations',
      });
      return {
        success: false,
        migrationsRun: 0,
        migrationsSkipped: 0,
        results: [],
        totalDurationMs: Date.now() - startTime,
        failed: [],
        error,
      };
    }

    // Load the ledger. A ledger that cannot be read stops the run: carrying
    // on with an empty one would ask every migration as if none had ever run.
    let state: MigrationState;
    try {
      state = await loadMigrationState();
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      const message = `The migration ledger could not be read - cannot run migrations: ${errorMessage}`;
      logger.error(message, {
        context: 'migrations.runMigrations',
      });
      return {
        success: false,
        migrationsRun: 0,
        migrationsSkipped: 0,
        results: [],
        totalDurationMs: Date.now() - startTime,
        failed: [],
        error: message,
      };
    }

    // What the baseline needs to know, read before anything runs: a database
    // with an empty ledger and no tables is being created by this boot. That
    // is written down (the fresh-run marker) so that a boot which stops
    // partway is still known, at the next one, as this release's own
    // creation; the marker goes when a run finishes with nothing left over.
    const freshRun = this.resolveFreshRun(state);
    const freshDatabase = freshRun.fresh;

    // A wholly new instance is created at the current schema, with the
    // migrations that lead to it settled unrun (`migrations/bootstrap`). What
    // the bootstrap leaves (a migration that provisions a new instance, one
    // newer than the snapshot) runs below as usual. If it cannot be done the
    // chain builds the instance, as it always did.
    let createdAtCurrentSchema: string[] = [];
    let firstRecordedNotified = false;
    const notifyFirstRecorded = async (migrationId: string): Promise<void> => {
      if (firstRecordedNotified || !options.onFirstMigrationRecorded) return;
      firstRecordedNotified = true;
      try {
        await options.onFirstMigrationRecorded();
      } catch (error) {
        logger.error('The first-migration-recorded callback failed; continuing the run', {
          context: 'migrations.runMigrations',
          migrationId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    };
    if (freshDatabase && !options.replayChain && state.completedMigrations.length === 0) {
      beginMigration(BOOTSTRAP_PROGRESS_LABEL);
      try {
        const outcome = createInstanceAtCurrentSchema(state, this.migrations);
        if (outcome.created) {
          state = outcome.state;
          createdAtCurrentSchema = outcome.settled;
          await notifyFirstRecorded(INITIAL_SCHEMA_MIGRATION_ID);
        } else {
          logger.info('Not creating the instance at the current schema; running the migrations', {
            context: 'migrations.runMigrations',
            reason: outcome.reason,
          });
        }
      } catch (error) {
        logger.error('Could not create the instance at the current schema; running the migrations instead', {
          context: 'migrations.runMigrations',
          error: error instanceof Error ? error.message : String(error),
        });
      } finally {
        endMigration();
      }
    }
    const bornVersion = bornVersionOf(state);
    logger.debug('Migration baseline context', {
      context: 'migrations.runMigrations',
      freshDatabase,
      bornVersion,
    });
    const knownIds = new Set(this.migrations.map(m => m.id));
    const baselines: Array<{ id: string; reason: string }> = [];
    const baselinedIds = new Set<string>();
    const isSettled = (id: string): boolean =>
      !knownIds.has(id) || isMigrationCompleted(state, id) || baselinedIds.has(id);

    // Sort migrations by dependency
    const sortedMigrations = sortMigrationsByDependency(this.migrations);
    for (const migration of sortedMigrations) {
      // Check if already completed
      if (isMigrationCompleted(state, migration.id)) {
        migrationsSkipped++;
        continue;
      }

      // A migration that depends on one that did not complete this boot
      // waits with it: one deferred, or one whose shouldRun threw, so that
      // nothing runs ahead of a step it was ordered after (#744).
      const deferredDependency = migration.dependsOn?.find(
        depId => deferred.includes(depId) || unanswered.includes(depId)
      );
      if (deferredDependency) {
        deferred.push(migration.id);
        logger.warn('Migration deferred to the next boot: a dependency did not complete', {
          context: 'migrations.runMigrations',
          migrationId: migration.id,
          dependsOn: deferredDependency,
          dependencyUnanswered: unanswered.includes(deferredDependency),
        });
        continue;
      }

      // Check if migration should run
      try {
        const shouldRun = await migration.shouldRun();
        if (!shouldRun) {
          const reason = baselineReason(migration, {
            freshDatabase,
            bornVersion: freshDatabase ? null : bornVersion,
            isSettled,
          });
          if (reason) {
            baselines.push({ id: migration.id, reason });
            baselinedIds.add(migration.id);
            logger.debug('Migration baselined: nothing it converts can exist here', {
              context: 'migrations.runMigrations',
              migrationId: migration.id,
              reason,
            });
          }
          migrationsSkipped++;
          continue;
        }
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        logger.error('Error checking if migration should run', {
          context: 'migrations.runMigrations',
          migrationId: migration.id,
          error: errorMessage,
        });
        // Skip this migration if we can't determine if it should run. It is
        // left out of the ledger and asked again next boot, and the user is
        // told: the same throw at every boot would otherwise go unseen.
        // Migrations that depend on it wait with it (see `unanswered` on
        // MigrationRunResult).
        unanswered.push(migration.id);
        addMigrationWarning(
          `One of the House's renovations ("${migration.id}") could not so much as determine ` +
            `whether it had any work to do, and was passed over for this start. It will be ` +
            `consulted again at the next one. Should this notice greet you at every start, ` +
            `a word to the maintainers, with the particulars, would be most welcome. (${errorMessage})`
        );
        migrationsSkipped++;
        continue;
      }

      // Run the migration
      logger.info('Running migration', {
        context: 'migrations.runMigrations',
        migrationId: migration.id,
        description: migration.description,
      });
      beginMigration(migration.id);

      try {
        // The stores that are switched off are migrated with the rest.
        const result = await writingThrough('migration', () => migration.run());

        if (result.success) {
          try {
            state = await recordCompletedMigration(state, result);
          } catch (error) {
            // The migration ran and its ledger row could not be written.
            // There is nowhere else to record it, so the run stops here,
            // resumable or not, and the next boot asks its shouldRun again.
            const errorMessage = error instanceof Error ? error.message : String(error);
            logger.error('Migration ran, but its ledger row could not be written', {
              context: 'migrations.runMigrations',
              migrationId: migration.id,
              error: errorMessage,
            });
            results.push({
              ...result,
              success: false,
              message: 'Migration ran, but its ledger row could not be written',
              error: errorMessage,
            });
            failed.push(migration.id);
            endMigration();
            break;
          }
          results.push(result);
          migrationsRun++;
          await notifyFirstRecorded(migration.id);
          logger.info('Migration completed successfully', {
            context: 'migrations.runMigrations',
            migrationId: migration.id,
            itemsAffected: result.itemsAffected,
            durationMs: result.durationMs,
          });
        } else {
          results.push(result);
          logger.error('Migration failed', {
            context: 'migrations.runMigrations',
            migrationId: migration.id,
            error: result.error,
            message: result.message,
          });
          if (deferResumable(migration, deferred)) {
            endMigration();
            continue;
          }
          failed.push(migration.id);
          // Stop on first failure - critical migrations must succeed
          endMigration();
          break;
        }
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        logger.error('Migration threw an exception', {
          context: 'migrations.runMigrations',
          migrationId: migration.id,
          error: errorMessage,
        });

        results.push({
          id: migration.id,
          success: false,
          itemsAffected: 0,
          message: 'Migration failed with exception',
          error: errorMessage,
          durationMs: Date.now() - startTime,
          timestamp: new Date().toISOString(),
        });

        if (deferResumable(migration, deferred)) {
          endMigration();
          continue;
        }
        failed.push(migration.id);
        // Stop on exception
        endMigration();
        break;
      }
      endMigration();
    }

    // Settle the skipped migrations that can never have work here, so a later
    // boot cannot mistake current rows for their legacy data. A failure to
    // write them only means they are asked again next boot.
    let baselined: string[] = [];
    if (baselines.length > 0) {
      try {
        state = await recordBaselinedMigrations(state, baselines);
        baselined = baselines.map(b => b.id);
        logger.info('Baselined migrations with nothing to convert', {
          context: 'migrations.runMigrations',
          count: baselined.length,
          freshDatabase,
          bornVersion,
        });
      } catch (error) {
        logger.error('Could not record baselined migrations; they will be asked again next boot', {
          context: 'migrations.runMigrations',
          count: baselines.length,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    // The first run is over once nothing is left for a later boot to settle
    // under it: no failure, no deferral, no shouldRun that could not answer,
    // and the baseline written.
    if (
      freshRun.markerHeld &&
      failed.length === 0 &&
      deferred.length === 0 &&
      unanswered.length === 0 &&
      baselined.length === baselines.length
    ) {
      try {
        clearFreshRunVersion();
      } catch (error) {
        logger.warn('Could not clear the fresh-run marker; it is checked again next boot', {
          context: 'migrations.runMigrations',
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    const totalDurationMs = Date.now() - startTime;
    const allSucceeded = failed.length === 0;

    logger.info('Migration runner completed', {
      context: 'migrations.runMigrations',
      success: allSucceeded,
      migrationsRun,
      migrationsSkipped,
      baselined: baselined.length,
      createdAtCurrentSchema: createdAtCurrentSchema.length,
      failed: failed.length > 0 ? failed : undefined,
      deferred: deferred.length > 0 ? deferred : undefined,
      unanswered: unanswered.length > 0 ? unanswered : undefined,
      totalDurationMs,
    });

    return {
      success: allSucceeded,
      migrationsRun,
      migrationsSkipped,
      results,
      totalDurationMs,
      failed: failed.length > 0 ? failed : undefined,
      deferred: deferred.length > 0 ? deferred : undefined,
      unanswered: unanswered.length > 0 ? unanswered : undefined,
      baselined: baselined.length > 0 ? baselined : undefined,
      createdAtCurrentSchema: createdAtCurrentSchema.length > 0 ? createdAtCurrentSchema : undefined,
    };
  }

  /**
   * Whether this run is (still) the database's first: it began on a database
   * with no ledger rows and no tables, or an earlier boot of this same
   * version did and no run has finished since. `markerHeld` says the marker
   * is on disk for this version, to be cleared when the run finishes clean.
   * A marker left by another version is removed: its release is over, and
   * the birth-release rule applies from here on.
   */
  private resolveFreshRun(state: MigrationState): { fresh: boolean; markerHeld: boolean } {
    const version = getQuilltapVersion();
    // Without a version there is nothing to tell one release's marker from
    // another's, so only this boot's own look at the database counts.
    const versionKnown = version !== 'unknown';

    let marker: string | null = null;
    try {
      marker = readFreshRunVersion();
    } catch (error) {
      logger.warn('Could not read the fresh-run marker; baselining without it', {
        context: 'migrations.runMigrations',
        error: error instanceof Error ? error.message : String(error),
      });
    }

    if (marker !== null) {
      if (versionKnown && marker === version) {
        logger.info('Continuing the first migration run of a database this release created', {
          context: 'migrations.runMigrations',
          version,
        });
        return { fresh: true, markerHeld: true };
      }
      logger.info('Removing a fresh-run marker left by another version', {
        context: 'migrations.runMigrations',
        marker,
        version,
      });
      try {
        clearFreshRunVersion();
      } catch (error) {
        logger.warn('Could not remove the stale fresh-run marker', {
          context: 'migrations.runMigrations',
          error: error instanceof Error ? error.message : String(error),
        });
      }
      return { fresh: false, markerHeld: false };
    }

    if (state.completedMigrations.length > 0) return { fresh: false, markerHeld: false };

    let fresh = false;
    try {
      fresh = isMainDatabaseEmpty();
    } catch (error) {
      logger.warn('Could not tell whether the database is new; baselining only by birth release', {
        context: 'migrations.runMigrations',
        error: error instanceof Error ? error.message : String(error),
      });
    }
    if (!fresh) return { fresh: false, markerHeld: false };

    if (!versionKnown) return { fresh: true, markerHeld: false };
    try {
      writeFreshRunVersion(version);
      return { fresh: true, markerHeld: true };
    } catch (error) {
      logger.warn('Could not record the fresh-run marker; a boot that stops early will not be known as fresh', {
        context: 'migrations.runMigrations',
        error: error instanceof Error ? error.message : String(error),
      });
      return { fresh: true, markerHeld: false };
    }
  }

  /**
   * Get list of all available migrations
   */
  getAllMigrations(): Migration[] {
    return this.migrations;
  }

  /**
   * Get list of pending migration IDs
   */
  async getPendingMigrations(): Promise<string[]> {
    const state = await loadMigrationState();
    const pending: string[] = [];
    // As `runMigrations` orders and decides: a migration whose shouldRun
    // throws is not settled, and neither is anything that depends on one
    // that is pending, which waits for it.
    const waiting = new Set<string>();

    for (const migration of sortMigrationsByDependency(this.migrations)) {
      if (isMigrationCompleted(state, migration.id)) continue;
      if (migration.dependsOn?.some(depId => waiting.has(depId))) {
        waiting.add(migration.id);
        pending.push(migration.id);
        continue;
      }
      try {
        if (await migration.shouldRun()) pending.push(migration.id);
      } catch {
        waiting.add(migration.id);
        pending.push(migration.id);
      }
    }

    return pending;
  }

  /**
   * Get current migration state
   */
  async getMigrationState(): Promise<MigrationState> {
    return loadMigrationState();
  }

  /**
   * Close any open database connections
   */
  async cleanup(): Promise<void> {
    await closeDatabase();
  }
}

// Export singleton instance for convenience
export const migrationRunner = new MigrationRunner();
