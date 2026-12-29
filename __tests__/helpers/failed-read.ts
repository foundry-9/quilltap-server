import { safeQuery } from '@/lib/database/repositories/safe-query'

import { sqliteError } from './sqlite-fault'

/**
 * A read that fails as a repository's does: it answers `fallback`, and throws
 * inside `withStrictRepositoryFailures`. A mock that always throws would pass
 * a caller that never asked for the failure.
 */
export const failedRead = <T>(fallback: T): Promise<T> =>
  safeQuery<T>(async () => { throw sqliteError('SQLITE_IOERR_READ') }, 'Error finding', {}, fallback)
