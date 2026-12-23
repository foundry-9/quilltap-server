import { getErrorMessage } from '@/lib/error-utils';
import { ApiFetchError } from '@/lib/query/fetcher';

/**
 * The words for a failed write on the shelf. React's handlers there throw
 * their own sentence when the server says no, whatever the server said, and
 * show any other error (no connection) in its own words.
 */
export function refusalMessage(err: unknown, failure: string): string {
  return err instanceof ApiFetchError ? failure : getErrorMessage(err, failure);
}
