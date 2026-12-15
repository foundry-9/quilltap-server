/**
 * Jest stand-in for `@/lib/repositories/locator`.
 *
 * The document-store and vault modules reach the repository container through
 * the locator; everything else, and hundreds of tests, through the factory.
 * Both Jest configs map `@/lib/repositories/locator` here, so those modules get
 * whatever the test made of the factory: its `jest.mock` (automock or a
 * factory function) when there is one, the real factory otherwise. The real
 * factory imports the real locator by relative path, which this mapping does
 * not catch, and registers its builder there.
 *
 * The locator's own test imports it by relative path.
 * (docs/developer/features/complete/refactor-4-17-layering.md §5.3, Phase 12.)
 */

export { getRepositories, getRepositoriesSafe } from '@/lib/repositories/factory';
export type { RepositoryContainer } from '@/lib/repositories/factory';
