import { inject, type Signal } from '@angular/core';
import { QueryClient, injectMutation, injectQuery, type QueryKey } from '@tanstack/angular-query';

import { apiFetch } from '@/lib/query/fetcher';

import { ToastService } from '../../../ui/toast.service';

export interface InstanceSetting<T> {
  readonly data: Signal<T | undefined>;
  readonly isLoading: Signal<boolean>;
  readonly loadError: Signal<Error | null>;
  readonly saving: Signal<boolean>;
  /** PUT one patch; the server merges it over what is stored. Resolves whether it was saved. */
  save: (patch: Partial<T>) => Promise<boolean>;
}

/**
 * One instance-wide setting (`/api/v1/settings/…`): its GET, cached under
 * `queryKey`, and its PUT, whose answer replaces the cached value. A save says
 * `saved`, or `failed(error)`, as a toast. Two controls over one setting each
 * send only their own field. Call it in an injection context.
 */
export function injectInstanceSetting<T extends object>(options: {
  queryKey: QueryKey;
  url: string;
  saved: string;
  failed: (error: Error) => string;
}): InstanceSetting<T> {
  const { queryKey, url, saved, failed } = options;
  const queryClient = inject(QueryClient);
  const toasts = inject(ToastService);

  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- url is left out of the key: the caller's key names the setting, and url is its one fixed address
  const query = injectQuery(() => ({
    queryKey,
    queryFn: ({ signal }: { signal: AbortSignal }) => apiFetch<T>(url, { signal }),
  }));
  const mutation = injectMutation(() => ({
    mutationFn: (patch: Partial<T>) =>
      apiFetch<T>(url, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      }),
    onSuccess: (settings: T) => {
      queryClient.setQueryData(queryKey, settings);
      toasts.success(saved);
    },
    onError: (error: Error) => {
      const message = failed(error);
      console.warn('[Settings] An instance setting was not saved', { url, error: message });
      toasts.error(message);
    },
  }));

  return {
    data: query.data as Signal<T | undefined>,
    isLoading: query.isLoading,
    loadError: query.error,
    saving: mutation.isPending,
    save: async (patch) => {
      try {
        await mutation.mutateAsync(patch);
        return true;
      } catch {
        return false;
      }
    },
  };
}
