import { inject } from '@angular/core';

import { fetchJson } from '@/lib/fetch-helpers';
import type { ProfileAssociation } from '@/lib/ui/api-keys';

import { injectInvalidateProfileLists } from '../../data/profiles';
import { ToastService } from '../../ui/toast.service';

/** A profile the server just linked to an API key. */
export type AnnouncedAssociation = Pick<ProfileAssociation, 'profileName' | 'keyLabel'>;

/**
 * The one way an auto-association reaches the operator: a toast per profile
 * linked, and a refresh of the three profile lists, because the server rewrote
 * those rows' `apiKeyId` and a card that read them before still shows the key
 * as missing. Used after key creation, key import and the cards' sweep on
 * opening. The port of `useAnnounceAssociations` (`hooks/useAutoAssociate.ts`).
 */
export function injectAnnounceAssociations(): (associations: readonly AnnouncedAssociation[] | undefined) => void {
  const toasts = inject(ToastService);
  const invalidate = injectInvalidateProfileLists();
  return (associations) => {
    if (!associations || associations.length === 0) return;
    for (const linked of associations) toasts.success(`${linked.profileName} linked to API key "${linked.keyLabel}"`, 4000);
    void invalidate('connectionProfiles', 'imageProfiles', 'embeddingProfiles');
  };
}

/**
 * Ask the server to link profiles that lack a key to the keys it holds, and
 * announce what it linked: the port of `useAutoAssociate`. A failure says
 * nothing; the sweep is a convenience.
 */
export function injectAutoAssociate(): () => Promise<void> {
  const announce = injectAnnounceAssociations();
  return async () => {
    try {
      const response = await fetchJson<{ associations?: AnnouncedAssociation[] }>('/api/v1/api-keys?action=auto-associate', {
        method: 'POST',
      });
      if (response.ok) announce(response.data?.associations);
    } catch {
      // Nobody asked for the sweep, so nobody is told it failed.
    }
  };
}
