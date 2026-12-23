import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';

import { fetchJson } from '@/lib/fetch-helpers';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import type { AutoConfigureResult } from '@/lib/services/auto-configure.types';
import type { ApiKey, ConnectionProfile, ProviderConfig } from '@/lib/ui/profiles/connection-form';
import { compareTitles } from '@/lib/utils/title-sort';

import { injectChatSettings } from '../../../data/chat-settings';
import {
  injectApiKeys,
  injectConnectionProfiles,
  injectInvalidateProfileLists,
  injectProviders,
} from '../../../data/profiles';
import { EmptyState } from '../../../ui/empty-state';
import { ErrorAlert } from '../../../ui/error-alert';
import { LoadingState } from '../../../ui/loading-state';
import { SectionHeader } from '../../../ui/section-header';
import { ToastService } from '../../../ui/toast.service';
import { injectAutoAssociate } from '../auto-associate';
import { ProfileEditorHost } from '../profiles/profile-editor-host';
import { ConnectionProfileCard } from './connection-profile-card';
import { SortableHandle, SortableItem, SortableList } from './sortable-list';

const NO_PROFILES: ConnectionProfile[] = [];
const JSON_POST = { method: 'POST', headers: { 'Content-Type': 'application/json' } } as const;

/**
 * The Connection Profiles card ("By kind"): the list in its own order, dragged
 * by a handle, and its operations. The port of `ConnectionProfilesTab`,
 * `ProfileList` and `useConnectionProfiles`
 * (`components/settings/connection-profiles/`). A profile opens in the shared
 * profile editor.
 *
 * Reads are the shared lists, so a profile created, deleted or reordered here
 * shows in every picker on the page and in the By provider view at once.
 */
@Component({
  selector: 'qt-connection-profiles-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ConnectionProfileCard,
    EmptyState,
    ErrorAlert,
    LoadingState,
    ProfileEditorHost,
    SectionHeader,
    SortableHandle,
    SortableItem,
    SortableList,
  ],
  host: { class: 'contents' },
  template: `
    @if (query.isPending()) {
      <qt-loading-state message="Loading connection profiles..." />
    } @else {
      <div>
        @if (loadFailure(); as message) {
          <qt-error-alert [message]="message" rootClass="mb-4" retryable (retried)="refresh()" />
        }

        @if (noKeys()) {
          <div class="qt-alert-warning mb-6">
            <p class="font-medium">No API keys found</p>
            <p class="qt-text-small">
              Add an API key on the Providers card, in the Connections group, before creating a connection profile.
            </p>
          </div>
        }

        <div class="mb-8">
          <qt-section-header
            title="Connection Profiles"
            [count]="profiles().length"
            level="h2"
            actionLabel="+ Add Profile"
            (acted)="editor.openNew('connection')"
          />

          @if (profiles().length > 1) {
            <div class="flex justify-end mb-3 -mt-2">
              <button type="button" class="qt-button-secondary qt-button-sm" (click)="resetOrder()">Reset Sort Order</button>
            </div>
          }

          @if (profiles().length === 0) {
            <qt-empty-state
              title="No connection profiles yet"
              description="Create one to start chatting."
              actionLabel="Create Profile"
              (acted)="editor.openNew('connection')"
            />
          } @else {
            <qt-sortable-list (reordered)="saveOrder($event)">
              <div class="space-y-3">
                @for (profile of profiles(); track profile.id) {
                  <div class="relative" [qtSortableItem]="profile.id">
                    <div class="absolute left-0 top-3 -ml-1 z-10">
                      <button
                        type="button"
                        qtSortableHandle
                        class="cursor-grab active:cursor-grabbing p-1 rounded hover:qt-bg-surface-hover qt-text-secondary hover:qt-text transition-colors touch-none"
                        aria-label="Drag to reorder"
                      >
                        <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
                          <circle cx="5" cy="3" r="1.5" />
                          <circle cx="11" cy="3" r="1.5" />
                          <circle cx="5" cy="8" r="1.5" />
                          <circle cx="11" cy="8" r="1.5" />
                          <circle cx="5" cy="13" r="1.5" />
                          <circle cx="11" cy="13" r="1.5" />
                        </svg>
                      </button>
                    </div>
                    <div class="pl-6">
                      <qt-connection-profile-card
                        [profile]="profile"
                        [provider]="providerOf(profile.provider)"
                        [cheapDefault]="profile.id === cheapDefaultId()"
                        [confirmingDelete]="confirmingId() === profile.id"
                        [deleting]="deleting()"
                        [autoConfiguring]="configuringId() === profile.id"
                        (edited)="editor.openEdit('connection', profile)"
                        (autoConfigured)="autoConfigure(profile.id)"
                        (confirmingDeleteChange)="confirmingId.set($event ? profile.id : null)"
                        (deleted)="remove(profile.id)"
                      />
                    </div>
                  </div>
                }
              </div>
            </qt-sortable-list>
          }
        </div>
      </div>
    }
    <qt-profile-editor-host #editor />
  `,
})
export class ConnectionProfilesCard {
  private readonly toasts = inject(ToastService);
  private readonly invalidate = injectInvalidateProfileLists();

  protected readonly query = injectConnectionProfiles<ConnectionProfile>({ refetchOnMount: 'always' });
  private readonly keys = injectApiKeys<ApiKey>();
  private readonly providers = injectProviders<ProviderConfig>();
  private readonly cheapDefault = injectChatSettings((settings) => settings.cheapLLMSettings?.defaultCheapProfileId ?? null);

  protected readonly confirmingId = signal<string | null>(null);
  protected readonly deleting = signal(false);
  protected readonly configuringId = signal<string | null>(null);

  protected readonly cheapDefaultId = computed(() => this.cheapDefault.data() ?? null);
  protected readonly noKeys = computed(() => (this.keys.data() ?? []).length === 0);
  protected readonly loadFailure = computed(() => {
    const error = this.query.error();
    return error ? apiErrorMessage(error, 'Failed to fetch profiles') : null;
  });
  /** By the operator's order; the API sorts them so, and this holds it. */
  protected readonly profiles = computed(() =>
    [...(this.query.data() ?? NO_PROFILES)].sort(
      (a, b) => (a.sortIndex ?? 0) - (b.sortIndex ?? 0) || compareTitles(a.name, b.name),
    ),
  );

  constructor() {
    // Link what can be linked as the card opens; nothing waits on it.
    void injectAutoAssociate()();
  }

  protected providerOf(name: string): ProviderConfig | undefined {
    return this.providers.data()?.find((provider) => provider.name === name);
  }

  protected refresh(): Promise<unknown> {
    return this.invalidate('connectionProfiles');
  }

  protected async remove(id: string): Promise<void> {
    this.deleting.set(true);
    await this.write(`/api/v1/connection-profiles/${id}`, { method: 'DELETE' }, 'Failed to delete profile');
    this.deleting.set(false);
    this.confirmingId.set(null);
  }

  protected saveOrder(ids: string[]): Promise<void> {
    const order = ids.map((id, sortIndex) => ({ id, sortIndex }));
    return this.write(
      '/api/v1/connection-profiles?action=reorder',
      { ...JSON_POST, body: JSON.stringify({ order }) },
      'Failed to reorder profiles',
    );
  }

  protected resetOrder(): Promise<void> {
    return this.write(
      '/api/v1/connection-profiles?action=reset-sort',
      { ...JSON_POST, body: JSON.stringify({}) },
      'Failed to reset sort order',
    );
  }

  protected async autoConfigure(id: string): Promise<void> {
    this.configuringId.set(id);
    const result = await fetchJson<{ autoConfigureResult?: AutoConfigureResult }>(
      `/api/v1/connection-profiles/${id}?action=auto-configure`,
      { method: 'POST' },
    );
    if (result.ok) {
      this.toasts.success(
        result.data?.autoConfigureResult?.pseudoToolMode === 'simple-json'
          ? 'Profile auto-configured; this route has no native tool calling, so tools now use Simple JSON'
          : 'Profile auto-configured successfully',
      );
      void this.refresh();
    } else {
      this.toasts.error(result.error || 'Auto-configure failed');
    }
    this.configuringId.set(null);
  }

  /** A write whose success refreshes the shared list; a failure is said in a toast. */
  private async write(url: string, init: RequestInit, failure: string): Promise<void> {
    try {
      await apiFetch(url, init);
      await this.refresh();
    } catch (error) {
      const message = apiErrorMessage(error, failure);
      console.error('[ConnectionProfiles] write failed', { url, message });
      this.toasts.error(message);
    }
  }
}
