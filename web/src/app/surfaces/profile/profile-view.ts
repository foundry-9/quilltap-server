import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { QueryClient, injectQuery } from '@tanstack/angular-query';

import { getErrorMessage } from '@/lib/error-utils';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import type { UserProfile } from '@/lib/ui/profile';

import { PageTitle } from '../../ui/page-title';
import { DataDirectorySection } from './data-directory-section';
import { ProfileEditSection } from './profile-edit-section';
import { ProfileInfoSection } from './profile-info-section';

/** The read answers `{ profile }`; a bare profile is taken too, as React takes it. */
type ProfileAnswer = { profile: UserProfile } | UserProfile;

/**
 * The Profile tab: the operator's name, email and picture, the account's own
 * facts, and where the data is kept. The port of `app/profile/ProfileView.tsx`.
 */
@Component({
  selector: 'qt-profile-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataDirectorySection, PageTitle, ProfileEditSection, ProfileInfoSection],
  host: { class: 'contents' },
  template: `
    <div class="qt-page-container">
      @if (query.isLoading()) {
        <div class="qt-loading-state py-12">
          <div class="qt-text-muted">Loading profile...</div>
        </div>
      } @else {
        @if (shown(); as profile) {
          <div class="mb-8">
            <a href="/" class="mb-4 inline-flex items-center qt-label qt-text-brand transition hover:qt-text-brand/80">← Back to Home</a>
            <qt-page-title kind="profile" headingClass="qt-heading-1" />
            <p class="qt-text-muted mt-2">Manage your profile settings</p>
          </div>

          <div class="space-y-6">
            <qt-profile-edit-section [profile]="profile" (profileUpdated)="keep($event)" />
            <qt-profile-info-section [profile]="profile" />
            <qt-data-directory-section />
          </div>
        } @else {
          <div class="qt-alert-error">{{ failure() }}</div>
          <a href="/" class="qt-button qt-button-secondary mt-4 inline-block">Return to Home</a>
        }
      }
    </div>
  `,
})
export class ProfileView {
  private readonly queryClient = inject(QueryClient);

  protected readonly query = injectQuery(() => ({
    queryKey: queryKeys.userProfile.detail,
    queryFn: ({ signal }: { signal: AbortSignal }) => apiFetch<ProfileAnswer>('/api/v1/user/profile', { signal }),
  }));

  /** The profile, or null when there is none to show: a failed read shows its failure, even over an earlier answer. */
  protected readonly shown = computed<UserProfile | null>(() => {
    const data = this.query.data();
    if (this.query.error() || !data) return null;
    return 'profile' in data ? data.profile : data;
  });
  protected readonly failure = computed(() => getErrorMessage(this.query.error(), 'Failed to load profile'));

  /**
   * Put a saved profile into the cache so the page shows it at once (#299),
   * keeping whichever envelope shape the read returned.
   */
  protected keep(updated: UserProfile): void {
    this.queryClient.setQueryData(queryKeys.userProfile.detail, (previous: unknown) =>
      previous && typeof previous === 'object' && 'profile' in previous ? { ...previous, profile: updated } : updated,
    );
    void this.queryClient.invalidateQueries({ queryKey: queryKeys.userProfile.detail });
  }
}
