import { ChangeDetectionStrategy, Component, signal, viewChild } from '@angular/core';

import type { ProviderProfileKind } from '@/lib/settings/provider-groups';

import { ProviderEditors } from '../../settings/providers/providers-parts';
import { injectApiKeyActions } from '../api-keys/api-key-actions';
import { ApiKeyModal } from '../api-keys/api-key-modal';
import type { ProfileRowOfKind } from '../profiles/profile-editor';
import { ProfileEditorHost } from '../profiles/profile-editor-host';

/**
 * The key and profile editors of the Providers card's By provider view, which
 * mounts this once under its provider cards and calls it: the
 * `ProfileEditorHost`, `ApiKeyModal` and `useApiKeyActions` that
 * `ProvidersByProvider` (`components/settings/cards/providers-by-provider.tsx`)
 * holds. The keys' own Test and Delete are `keyActions`, which
 * `qt-provider-key-card` reads.
 */
@Component({
  selector: 'qt-provider-editors',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ApiKeyModal, ProfileEditorHost],
  host: { class: 'contents' },
  template: `
    <qt-profile-editor-host />
    @if (keyModal(); as opened) {
      <qt-api-key-modal [initialProvider]="opened.provider" (closed)="keyModal.set(null)" />
    }
  `,
})
export class ProviderEditorsPart extends ProviderEditors {
  readonly keyActions = injectApiKeyActions();
  readonly keyDeleteError = this.keyActions.deleteError;

  protected readonly keyModal = signal<{ provider?: string } | null>(null);
  private readonly profiles = viewChild.required(ProfileEditorHost);

  addKey(provider?: string): void {
    this.keyModal.set({ provider });
  }

  addProfile(kind: ProviderProfileKind, provider: string): void {
    this.profiles().openNew(kind, { provider });
  }

  editProfile(kind: ProviderProfileKind, profile: { id: string }): void {
    // The view hands back the row its list read, which is the whole profile.
    this.profiles().openEdit(kind, profile as ProfileRowOfKind[typeof kind]);
  }
}
