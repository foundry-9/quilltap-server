/**
 * Repository locator
 *
 * The door every caller uses to reach the repository container:
 * `getRepositories()` and `getRepositoriesSafe()`. It holds no knowledge of how
 * the container is built. The composition root, `lib/repositories/factory.ts`,
 * statically imports the database repositories and registers the builder with
 * {@link provideRepositoryBuilder} when it is evaluated.
 *
 * Why two modules: the repositories import the document-store and vault
 * modules (overlays, folder paths, wardrobe sync), and those call
 * `getRepositories()`. When they imported the factory, which imports the
 * repositories, every one of them sat in one static import cycle. They import
 * this module instead, which imports the repositories for types only, so the
 * cycle is gone. A store module must never import the factory.
 * (docs/developer/features/complete/refactor-4-17-layering.md §5.3, Phase 12.)
 *
 * Everything else imports the factory, as before; that is what guarantees the
 * builder is registered before a store module asks for the container. With no
 * builder, the server path throws {@link RepositoriesNotComposedError}. The job
 * child never needs one: it gets the repositories proxy.
 *
 * Migrations run in instrumentation.ts BEFORE the server starts accepting
 * requests, so data is always in the correct format; the wait below is a
 * safety check.
 */

import { logger } from '@/lib/logger';
import type { RepositoryContainer as DatabaseRepositoryContainer } from '@/lib/database/repositories';
import { startupState } from '@/lib/startup/startup-state';
import { dryRepositories, isInDryScope } from './dry-scope';
import { isJobChild } from '@/lib/process/runtime';

/**
 * Type alias for repository container
 * Uses the database abstraction container as the canonical interface
 */
export type RepositoryContainer = DatabaseRepositoryContainer;

/** Builds the real (server-side) repository container. */
export type RepositoryBuilder = () => RepositoryContainer;

/**
 * Thrown when the server path asks for the container before the composition
 * root (`lib/repositories/factory.ts`) has been loaded in this module copy.
 */
export class RepositoriesNotComposedError extends Error {
  constructor() {
    super(
      'The repository container has no builder: lib/repositories/factory.ts was not loaded in this bundle. ' +
        'Import getRepositories from @/lib/repositories/factory in the entry point (route, start-up step, script) ' +
        'that reaches this code; only the store and overlay modules import @/lib/repositories/locator.',
    );
    this.name = 'RepositoriesNotComposedError';
  }
}

/**
 * The builder registered by the composition root.
 */
let repositoryBuilder: RepositoryBuilder | null = null;

/**
 * Lazy-loaded repository cache
 */
let cachedRepositories: RepositoryContainer | null = null;

/**
 * Track if we've already waited for migrations (safety check only)
 */
let migrationWaitComplete = false;

/**
 * Register the function that builds the repository container. Called once by
 * `lib/repositories/factory.ts` when it is evaluated; nothing else calls it.
 */
export function provideRepositoryBuilder(builder: RepositoryBuilder): void {
  repositoryBuilder = builder;
  logger.debug('Repository builder registered', {
    context: 'repository-locator.provideRepositoryBuilder',
  });
}

/**
 * Ensure migrations have completed before serving data
 *
 * With the new migration system, migrations run in instrumentation.ts
 * BEFORE the server starts accepting any requests. If migrations fail,
 * the process exits immediately.
 */
async function ensureMigrationsComplete(): Promise<void> {
  // Only check once per process
  if (migrationWaitComplete) {
    return;
  }

  // Check in-memory state first (fastest check)
  if (startupState.areMigrationsComplete()) {
    migrationWaitComplete = true;
    return;
  }

  // Fall back to the in-memory wait for edge cases
  const phase = startupState.getPhase();
  if (phase === 'pending' || phase === 'migrations' || phase === 'plugins') {
    logger.info('Waiting for migrations to complete before serving data', {
      context: 'repository-factory.ensureMigrationsComplete',
      currentPhase: phase,
    });

    // Wait for migrations (with 30 second timeout)
    const migrationsComplete = await startupState.waitForMigrations(30000);

    if (migrationsComplete) {
      logger.info('Migrations complete, proceeding with data access', {
        context: 'repository-factory.ensureMigrationsComplete',
      });
    } else {
      // Final fallback - proceed anyway since migrations likely completed in another process
      logger.warn('In-memory migration wait timed out, proceeding (migrations likely completed in instrumentation)', {
        context: 'repository-factory.ensureMigrationsComplete',
        currentPhase: startupState.getPhase(),
      });
    }
  }

  migrationWaitComplete = true;
}

/**
 * Get the repository container
 *
 * Uses the database abstraction layer which automatically selects
 * the appropriate backend based on configuration.
 *
 * @returns RepositoryContainer for the configured backend
 */
export function getRepositories(): RepositoryContainer {
  const container = getRepositoriesUndry();
  // Inside a dry scope (the storyteller bid) every write is discarded.
  return isInDryScope() ? dryRepositories(container) : container;
}

function getRepositoriesUndry(): RepositoryContainer {
  // Return cached repositories if already initialized
  if (cachedRepositories) {
    return cachedRepositories;
  }

  // Inside the forked job-runner child, hand back a proxy that intercepts
  // writes (buffering them for the parent to apply) and passes reads
  // through to the readonly SQLCipher connection.
  if (isJobChild()) {
    // Lazy require keeps proxy code out of the parent's module graph.
    const { getChildRepositoriesProxy } = require('@/lib/background-jobs/child/child-repositories-proxy') as
      typeof import('@/lib/background-jobs/child/child-repositories-proxy');
    cachedRepositories = getChildRepositoriesProxy();
    return cachedRepositories;
  }

  if (!repositoryBuilder) {
    logger.error('Repository container requested before the factory registered its builder', {
      context: 'repository-locator.getRepositories',
    });
    throw new RepositoriesNotComposedError();
  }

  cachedRepositories = repositoryBuilder();
  return cachedRepositories;
}

/**
 * Drop the cached container. For tests that start a second instance in one
 * process (see `_resetRepositoriesForTesting` in `./factory`); nothing in the
 * server calls this.
 */
export function _resetCachedRepositoriesForTesting(): void {
  cachedRepositories = null;
}

/**
 * Get the repository container with migration safety check
 *
 * With the new migration system, migrations run before the server accepts
 * any requests, so this is now just a safety check. The await call is kept
 * for backwards compatibility with existing code patterns.
 *
 * Use this for API routes and other request handlers.
 *
 * @returns Promise<RepositoryContainer> for SQLite backend
 */
export async function getRepositoriesSafe(): Promise<RepositoryContainer> {
  // Safety check - migrations should already be complete
  await ensureMigrationsComplete();

  return getRepositories();
}
