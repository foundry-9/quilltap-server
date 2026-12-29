/**
 * Reads one row for each of many keys, where a row that cannot be read must
 * cost itself and not the rest.
 *
 * A row that does not validate throws in the strict scope
 * (`./strict-failures`), so a plain loop of `findById` there ends the whole
 * answer at the first damaged row. Outside the scope the same loop leaves the
 * row out and nobody is told. This is the door for both: the reads are strict
 * whoever asks, and the caller gets what it could not read, to say so. The
 * walk is `forEachRow`, so many keys do not hold the server.
 *
 * @module database/repositories/read-each
 */

import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { forEachRow } from '@/lib/utils/for-each-row';
import { isUnreadableError } from '../repository-errors';
import { withStrictRepositoryFailures } from './strict-failures';

export interface EachRow<K, T> {
  /** The rows, by key, in the order asked for. A key with no row is in neither list. */
  rows: Map<K, T>;
  unread: Array<{ key: K; error: unknown }>;
}

/** @throws what is not a failed read: a mistake in our own code, or a refusal */
export async function readEach<K, T>(
  keys: Iterable<K>,
  read: (key: K) => Promise<T | null | undefined>,
): Promise<EachRow<K, T>> {
  const rows = new Map<K, T>();
  const unread: EachRow<K, T>['unread'] = [];
  await forEachRow(new Set(keys), async (key) => {
    try {
      const row = await withStrictRepositoryFailures(() => read(key));
      if (row !== null && row !== undefined) rows.set(key, row);
    } catch (error) {
      if (!isUnreadableError(error)) throw error;
      unread.push({ key, error });
    }
  });
  if (unread.length > 0) {
    logger.warn('Some rows could not be read; the others are used', {
      context: 'database.read-each',
      read: rows.size,
      unread: unread.slice(0, 20).map(({ key, error }) => ({ key: String(key), error: getErrorMessage(error) })),
      unreadCount: unread.length,
    });
  }
  return { rows, unread };
}
