import { getErrorMessage } from '@/lib/error-utils';
import { ApiFetchError } from '@/lib/query/fetcher';

/**
 * The words for a failed write on the shelf. The caller's own sentence is shown
 * when the server says no, whatever the server said; any other error (no
 * connection) is shown in its own words.
 */
export function refusalMessage(err: unknown, failure: string): string {
  return err instanceof ApiFetchError ? failure : getErrorMessage(err, failure);
}
