import { computed, inject, linkedSignal, signal, type Signal, type WritableSignal } from '@angular/core';
import { QueryClient, injectQuery, type QueryKey } from '@tanstack/angular-query';

import { readErrorText, writeErrorText } from '@/lib/query/error-text';
import { apiFetch } from '@/lib/query/fetcher';

import { ToastService } from '../../../ui/toast.service';

/** What a control sends: the fields it changed, inside an object or a map too. A map's entry is taken away with `null`. */
export type MemorySettingsPatch<T> = {
  [K in keyof T]?: T[K] extends readonly unknown[] ? T[K] : T[K] extends object ? { [F in keyof T[K]]?: T[K][F] | null } : T[K];
};

/** One instance-wide memory settings document, as a card holds it. */
export interface MemorySettingsDocument<T> {
  /** What is in force, with every default filled in. Set it to show a change before it is saved. */
  readonly config: WritableSignal<T>;
  readonly loading: Signal<boolean>;
  /**
   * Whether `config` is what the server answered. Until then it is the defaults,
   * and a card offers no control over it: a failed read would show them as chosen.
   */
  readonly ready: Signal<boolean>;
  /** The stored value is damaged, and `config` is what the server could salvage of it. */
  readonly damaged: Signal<boolean>;
  readonly saving: Signal<boolean>;
  /** Why it could not be read or saved, or why an entry was refused. */
  readonly error: WritableSignal<string | null>;
  /** POST one patch; resolves whether it was saved. */
  save: (patch: MemorySettingsPatch<T>) => Promise<boolean>;
  /** Save a damaged value as it is shown: with no field sent, the server stores what it salvaged. */
  saveAsShown: () => Promise<boolean>;
}

/** What the GET answers. */
interface Loaded<T> {
  settings?: Partial<T>;
  damaged?: boolean;
}

/**
 * One memory settings document (`/api/v1/memories?action=<name>-config`), read
 * through the query cache and saved a patch at a time: the server merges each
 * over what it has (bug 244), so a control sends only what it changed. Call it
 * in an injection context.
 *
 * `noun` is what the toasts and errors call it: "recall settings".
 */
export function injectMemorySettingsDocument<T extends object>(options: {
  queryKey: QueryKey;
  url: string;
  defaults: T;
  noun: string;
}): MemorySettingsDocument<T> {
  const { queryKey, url, defaults, noun } = options;
  const queryClient = inject(QueryClient);
  const toasts = inject(ToastService);

  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- url is left out of the key: the caller's key names the document, and url is its one fixed address
  const query = injectQuery(() => ({
    queryKey,
    queryFn: ({ signal: abort }: { signal: AbortSignal }) =>
      apiFetch<Loaded<T>>(url, { signal: abort }),
  }));

  const config = linkedSignal<Loaded<T> | undefined, T>({
    source: () => query.data(),
    computation: (loaded, previous) =>
      loaded?.settings ? { ...defaults, ...loaded.settings } : (previous?.value ?? defaults),
  });
  // A read that succeeds after a failed one takes the failure's text away.
  const error = linkedSignal<Error | null, string | null>({
    source: () => query.error(),
    computation: (failure) => (failure ? readErrorText(failure, `Failed to load ${noun}`) : null),
  });
  const saving = signal(false);

  const save = async (patch: MemorySettingsPatch<T>): Promise<boolean> => {
    saving.set(true);
    error.set(null);
    try {
      const { settings } = await apiFetch<{ settings: T }>(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      config.set({ ...defaults, ...settings });
      void queryClient.invalidateQueries({ queryKey });
      toasts.success(`${noun.charAt(0).toUpperCase()}${noun.slice(1)} saved`);
      return true;
    } catch (failure) {
      const message = writeErrorText(failure, `Failed to save ${noun}`);
      error.set(message);
      toasts.error(message);
      return false;
    } finally {
      saving.set(false);
    }
  };

  return {
    config,
    loading: query.isLoading,
    ready: computed(() => query.data()?.settings !== undefined),
    damaged: computed(() => query.data()?.damaged === true),
    saving: saving.asReadonly(),
    error,
    save,
    saveAsShown: () => save({}),
  };
}
