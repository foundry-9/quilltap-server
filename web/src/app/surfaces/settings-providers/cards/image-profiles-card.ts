import { ChangeDetectionStrategy, Component, computed, signal } from '@angular/core';

import { fetchJson } from '@/lib/fetch-helpers';
import { isProfileUsable } from '@/lib/profiles/usability';
import type { ImageProfileRow } from '@/lib/query/entity-lists';
import { apiErrorMessage } from '@/lib/query/fetcher';
import { findProvider } from '@/lib/ui/find-provider';
import type { ProviderKeyRow } from '@/lib/ui/keyless-providers';
import { compareTitles } from '@/lib/utils/title-sort';

import { injectImageProfiles, injectInvalidateProfileLists, injectProviders } from '../../../data/profiles';
import { asyncOperation } from '../../../ui/async-operation';
import { EmptyState } from '../../../ui/empty-state';
import { ErrorAlert } from '../../../ui/error-alert';
import { LoadingState } from '../../../ui/loading-state';
import { SectionHeader } from '../../../ui/section-header';
import { injectAutoAssociate } from '../auto-associate';
import { ProfileEditorHost } from '../profiles/profile-editor-host';
import { ImageProfileCard } from './image-profile-card';

const NO_PROFILES: ImageProfileRow[] = [];
const NO_PROVIDERS: ProviderKeyRow[] = [];

/**
 * The Image Profiles card ("By kind"): the port of `ImageProfilesTab`
 * (`components/settings/image-profiles-tab.tsx`). A profile opens in the
 * shared profile editor.
 */
@Component({
  selector: 'qt-image-profiles-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EmptyState, ErrorAlert, ImageProfileCard, LoadingState, ProfileEditorHost, SectionHeader],
  host: { class: 'contents' },
  template: `
    @if (query.isPending()) {
      <qt-loading-state message="Loading image profiles..." />
    } @else {
      <div class="space-y-6">
        <div>
          <qt-section-header
            title="Image Generation Profiles"
            [count]="profiles().length"
            level="h2"
            actionLabel="New Profile"
            (acted)="editor.openNew('image')"
          />
          <p class="qt-text-small">Manage profiles for different image generation providers</p>
        </div>

        @if (failure(); as message) {
          <div><qt-error-alert [message]="message" retryable (retried)="refresh()" /></div>
        }

        <div class="qt-card-grid-auto">
          @for (profile of profiles(); track profile.id) {
            <qt-image-profile-card
              [profile]="profile"
              [missingKey]="missingKey(profile)"
              [confirmingDelete]="confirmingId() === profile.id"
              [deleting]="deleter.loading()"
              (edited)="editor.openEdit('image', profile)"
              (confirmingDeleteChange)="confirmingId.set($event ? profile.id : null)"
              (deleted)="remove(profile.id)"
            />
          } @empty {
            <qt-empty-state
              title="No image profiles yet"
              description="Create a profile to start generating images with AI"
              actionLabel="Create First Profile"
              (acted)="editor.openNew('image')"
            />
          }
        </div>
      </div>
    }
    <qt-profile-editor-host #editor />
  `,
})
export class ImageProfilesCard {
  protected readonly query = injectImageProfiles<ImageProfileRow>({ refetchOnMount: 'always' });
  /**
   * Provider facts for the missing-key warning: a profile whose provider needs
   * no key is not missing one. Until they load, every provider needs one.
   */
  private readonly providers = injectProviders<ProviderKeyRow>();
  private readonly invalidate = injectInvalidateProfileLists();

  protected readonly deleter = asyncOperation<true>();
  protected readonly confirmingId = signal<string | null>(null);
  protected readonly profiles = computed(() =>
    [...(this.query.data() ?? NO_PROFILES)].sort((a, b) => compareTitles(a.name, b.name)),
  );
  protected readonly failure = computed(() => {
    const error = this.query.error();
    return error ? apiErrorMessage(error, 'Failed to load profiles') : this.deleter.error();
  });

  constructor() {
    // Link what can be linked as the card opens; nothing waits on it.
    void injectAutoAssociate()();
  }

  protected missingKey(profile: ImageProfileRow): boolean {
    const provider = findProvider(this.providers.data() ?? NO_PROVIDERS, profile.provider);
    return !isProfileUsable({ apiKeyId: profile.apiKey?.id ?? null }, provider);
  }

  protected refresh(): Promise<unknown> {
    return this.invalidate('imageProfiles');
  }

  protected async remove(id: string): Promise<void> {
    const removed = await this.deleter.execute(async () => {
      const response = await fetchJson(`/api/v1/image-profiles/${id}`, { method: 'DELETE' });
      if (!response.ok) throw new Error(response.error || 'Failed to delete profile');
      return true;
    });
    if (!removed) return;
    this.confirmingId.set(null);
    await this.refresh();
  }
}
