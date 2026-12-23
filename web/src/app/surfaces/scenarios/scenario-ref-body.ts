import { injectQuery } from '@tanstack/angular-query';

import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

/** One scenario file, wherever it lives. A `store` selection is one. */
export interface ScenarioFileRef {
  mountPointId: string;
  path: string;
}

/**
 * One scenario's body by ref (`GET /api/v1/scenarios?action=read`), cached per
 * ref: the port of `useScenarioRefBody`
 * (`components/scenario/ScenarioBrowserDialog.tsx`). The one reader behind the
 * browser's preview and the pickers' preview of a `store` selection. A null
 * ref reads nothing. Call it in an injection context.
 *
 * @example
 * private readonly preview = injectScenarioRefBody(() => {
 *   const selection = this.selection();
 *   return selection.kind === 'store' ? selection : null;
 * });
 * // this.preview.data()?.scenario.body
 */
export function injectScenarioRefBody(ref: () => ScenarioFileRef | null) {
  return injectQuery(() => {
    const { mountPointId, path } = ref() ?? { mountPointId: '', path: '' };
    return {
      queryKey: queryKeys.scenarios.ref(mountPointId, path),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        apiFetch<{ scenario: { body: string } }>(
          `/api/v1/scenarios?action=read&mountPointId=${encodeURIComponent(mountPointId)}&path=${encodeURIComponent(path)}`,
          { signal },
        ),
      enabled: ref() !== null,
      retry: false,
    };
  });
}
