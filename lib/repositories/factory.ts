/**
 * Repository Factory
 *
 * Provides access to the SQLite-backed data repositories.
 *
 * This is the composition root: it statically imports the database
 * repositories and, when evaluated, registers their builder with the locator
 * (`./locator`), which owns `getRepositories()` and `getRepositoriesSafe()`
 * (the dry scope, the cached container, the job child's proxy and the
 * migration wait). Every caller outside the document-store and vault modules
 * imports from here, which is what guarantees the builder is registered; those
 * modules import the locator, so they are not in a static cycle with the
 * repositories (docs/developer/features/complete/refactor-4-17-layering.md §5.3).
 *
 * The locator is imported by relative path: the Jest configs map
 * `@/lib/repositories/locator` to a shim that re-exports from this module.
 */

import {
  getRepositories as getDatabaseRepos,
  _resetRepositoriesForTesting as resetDatabaseRepos,
} from '@/lib/database/repositories';
import { provideRepositoryBuilder, _resetCachedRepositoriesForTesting } from './locator';

export {
  getRepositories,
  getRepositoriesSafe,
  provideChildRepositories,
  type RepositoryContainer,
} from './locator';

provideRepositoryBuilder(() => getDatabaseRepos());

/**
 * Drop every cached repository, as `_resetForTesting` (`lib/database/manager.ts`)
 * drops the backend: the next `getRepositories()` builds new ones, which ensure
 * their tables again. For tests that start more than one instance in a
 * process (`__tests__/helpers/real-instance.ts`); nothing in the server calls it.
 */
export function _resetRepositoriesForTesting(): void {
  _resetCachedRepositoriesForTesting();
  resetDatabaseRepos();
}
