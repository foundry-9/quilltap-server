import { injectQuery } from '@tanstack/angular-query';

import type { CustomToolDestinations } from '@/lib/pascal/workbench.types';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

/**
 * The Workbench's one read of the stores a definition may be kept in: whose
 * wardrobe may be browsed, the save dialog and the bench's characters all
 * come from it. The port of `useCustomToolDestinations`
 * (`components/custom-tools/use-custom-tool-destinations.ts`).
 */
export function injectCustomToolDestinations() {
  return injectQuery(() => ({
    queryKey: queryKeys.customTools.destinations(),
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      apiFetch<CustomToolDestinations>('/api/v1/custom-tools?action=destinations', { signal }),
  }));
}
