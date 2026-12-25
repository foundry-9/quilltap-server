import { computed, effect, inject, untracked, type Signal } from '@angular/core';

import { apiErrorMessage } from '@/lib/query/fetcher';

import { ToastService, toastIdFor } from './toast.service';

/** As much of a query as this asks for. */
export interface ReadQuery {
  data: () => unknown;
  error: () => unknown;
}

/**
 * Why a page has nothing to show, or null while it has. TanStack Query keeps
 * the last good answer when a refresh fails, and sets `error` beside it: a page
 * that asks for the error first takes itself, and whatever is being typed in
 * it, off the screen. Here a failed refresh over an answer is a toast, which
 * goes at the next good read, and only a read with no answer at all is a
 * failure to show in the page's place.
 *
 * Called in an injection context. `what` is the thing by name ("The project"),
 * `fallback` the sentence for a failure the server put no words to.
 */
export function injectLoadFailure(query: ReadQuery, what: string, fallback: string): Signal<string | null> {
  const toasts = inject(ToastService);
  const id = toastIdFor('refresh', what);

  effect(() => {
    const error = query.error();
    untracked(() => {
      if (!error) toasts.dismiss(id);
      else if (query.data() !== undefined) {
        const reason = apiErrorMessage(error, '');
        toasts.warning(`${what} could not be refreshed just now; what you see is the last copy in hand.${reason ? ` (${reason})` : ''}`, { id });
      }
    });
  });

  return computed(() => {
    const error = query.error();
    return error && query.data() === undefined ? apiErrorMessage(error, fallback) : null;
  });
}
