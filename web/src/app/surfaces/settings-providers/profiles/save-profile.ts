import type { Signal } from '@angular/core';
import { computed } from '@angular/core';
import { injectMutation } from '@tanstack/angular-query';

import { fetchJson } from '@/lib/fetch-helpers';
import { PROFILE_KIND_INFO, type ProfileKind } from '@/lib/profiles/kinds';

const FALLBACK_SAVE_ERROR = 'Failed to save profile';

export interface ProfileSave<T> {
  /** Create (`id` null) or update a profile. Resolves with the response's body, or null when it was refused. */
  save: (id: string | null, body: object) => Promise<{ data: T } | null>;
  readonly saving: Signal<boolean>;
  /** The refusal of the last save, worded for a person; null when none. */
  readonly error: Signal<string | null>;
}

/**
 * The one save for every profile kind: `POST <apiPath>` for a new profile,
 * `PUT <apiPath>/<id>` for an existing one, with the path from the kind's
 * entry in `PROFILE_KIND_INFO`. The refusal shown is the server's sentence:
 * the 409 for a taken name, the 400 for a key saved for another provider, the
 * 404 for a key that does not exist. The port of `useSaveProfile`
 * (`components/profiles/use-save-profile.ts`).
 *
 * Refreshing the lists afterwards is the editor host's. Call it in an
 * injection context.
 */
export function injectSaveProfile<T = unknown>(kind: ProfileKind): ProfileSave<T> {
  const mutation = injectMutation<T, Error, { id: string | null; body: object }>(() => ({
    mutationFn: async ({ id, body }) => {
      const { apiPath } = PROFILE_KIND_INFO[kind];
      const result = await fetchJson<T>(id ? `${apiPath}/${id}` : apiPath, {
        method: id ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!result.ok) throw new Error(result.error || FALLBACK_SAVE_ERROR);
      return result.data as T;
    },
    retry: false,
  }));

  return {
    save: async (id, body) => {
      try {
        return { data: await mutation.mutateAsync({ id, body }) };
      } catch {
        // The refusal is the mutation's `error`, shown by the editor.
        return null;
      }
    },
    saving: mutation.isPending,
    error: computed(() => {
      const error = mutation.error();
      return error ? error.message || FALLBACK_SAVE_ERROR : null;
    }),
  };
}
