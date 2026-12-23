import { Injectable } from '@angular/core';

import { PROVIDERS_VIEW_STORAGE_KEY, type ProvidersView } from '@/lib/settings/provider-groups';

import { persistentState } from '../../../ui/persistent-state';

/**
 * The arrangement of the Providers card this browser last chose: one signal
 * for the app, so two open copies of the card agree (React's `useStoredView`,
 * `components/settings/cards/providers-card.tsx`). Anything but `kind` in the
 * store is *By provider*.
 */
@Injectable({ providedIn: 'root' })
export class ProvidersViewChoice {
  readonly view = persistentState<ProvidersView>(PROVIDERS_VIEW_STORAGE_KEY, 'provider', {
    parse: (raw) => (raw === 'kind' ? 'kind' : 'provider'),
    serialize: (view) => view,
  });
}
