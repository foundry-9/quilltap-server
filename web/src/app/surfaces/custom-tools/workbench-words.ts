import { ApiFetchError, apiErrorMessage } from '@/lib/query/fetcher';

/** The server's own word for a house locked while a person was at the bench is only "Locked". */
const LOCKED = 'Quilltap is locked, so Pascal has done nothing. Unlock it, then ask him again.';

/** Why a request of the Workbench's was refused. */
export function workbenchError(error: unknown, fallback: string): string {
  if (error instanceof ApiFetchError && error.status === 423) return LOCKED;
  return apiErrorMessage(error, fallback);
}
