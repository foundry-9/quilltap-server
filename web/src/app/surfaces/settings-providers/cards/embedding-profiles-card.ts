import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';

import { notifyQueueChange } from '@/lib/background-jobs/queue-status';
import { fetchJson } from '@/lib/fetch-helpers';
import { apiErrorMessage } from '@/lib/query/fetcher';
import { settingsCardHref } from '@/lib/settings/hrefs';
import { BUILTIN_PROVIDER, type EmbeddingProfile } from '@/lib/ui/profiles/embedding-form';
import { compareTitles } from '@/lib/utils/title-sort';

import { injectEmbeddingProfiles, injectInvalidateProfileLists, injectProviders } from '../../../data/profiles';
import { asyncOperation, type AsyncOperation } from '../../../ui/async-operation';
import { EmptyState } from '../../../ui/empty-state';
import { ErrorAlert } from '../../../ui/error-alert';
import { LoadingState } from '../../../ui/loading-state';
import { SectionHeader } from '../../../ui/section-header';
import { injectAutoAssociate } from '../auto-associate';
import { ProfileEditorHost } from '../profiles/profile-editor-host';
import { EmbeddingProfileCard, type EmbeddingWork } from './embedding-profile-card';

/** A provider as `GET /api/v1/providers` lists it, as far as the key badge reads one. */
interface ProviderKeyRow {
  name: string;
  configRequirements?: { requiresApiKey?: boolean };
}

const NO_PROFILES: EmbeddingProfile[] = [];
const NO_PROVIDERS: Set<string> = new Set();

/** The names of the providers whose plugin requires an API key. */
function keyedProviders(rows: ProviderKeyRow[]): Set<string> {
  return new Set(rows.filter((row) => row.configRequirements?.requiresApiKey === true).map((row) => row.name));
}

/** A queued-job notice: what was queued, a link to the Tasks Queue, and Dismiss. */
@Component({
  selector: 'qt-queued-notice',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <div class="qt-alert-success">
      <div class="flex items-center justify-between gap-4">
        <p class="qt-label flex-1">{{ message() }}</p>
        <div class="flex items-center gap-2 flex-shrink-0">
          <a [href]="queueHref" class="qt-button-ghost qt-button-sm">View Tasks Queue</a>
          <button type="button" class="qt-button-ghost qt-button-sm" (click)="dismissed.emit()">Dismiss</button>
        </div>
      </div>
    </div>
  `,
})
export class QueuedNotice {
  readonly message = input.required<string>();
  readonly dismissed = output<void>();
  protected readonly queueHref = settingsCardHref('tasks-queue');
}

/**
 * The Embedding Profiles card ("By kind"): the list, and re-embedding what is
 * stored against the default profile. A profile opens in the shared profile
 * editor.
 */
@Component({
  selector: 'qt-embedding-profiles-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EmbeddingProfileCard, EmptyState, ErrorAlert, LoadingState, ProfileEditorHost, QueuedNotice, SectionHeader],
  host: { class: 'contents' },
  template: `
    @if (query.isPending()) {
      <qt-loading-state message="Loading embedding profiles..." />
    } @else {
      <div class="space-y-6">
        <div>
          <qt-section-header
            title="Embedding Profiles"
            level="h2"
            actionLabel="New Profile"
            (acted)="editor.openNew('embedding')"
          />
          <p class="qt-text-small qt-text-secondary">
            Manage text embedding connections for semantic search (OpenAI or Ollama)
          </p>
        </div>

        @if (loadFailure(); as message) {
          <div><qt-error-alert [message]="message" retryable (retried)="refresh()" /></div>
        }

        @if (profiles().length === 0) {
          <qt-empty-state
            title="No embedding profiles yet"
            description="Embedding profiles are used for semantic search in memories"
            actionLabel="Create First Profile"
            (acted)="editor.openNew('embedding')"
          />
        } @else {
          <div class="space-y-4">
            @for (operation of [deleter, work.everything, work.reapply, work.mismatched]; track $index) {
              @if (operation.error(); as message) {
                <div><qt-error-alert [message]="message" retryable (retried)="retry(operation)" /></div>
              }
            }
            @for (kind of noticeOrder; track kind) {
              @if (queued()[kind]; as message) {
                <qt-queued-notice [message]="message" (dismissed)="note(kind, null)" />
              }
            }

            <div class="qt-card-grid-auto">
              @for (profile of profiles(); track profile.id) {
                <qt-embedding-profile-card
                  [profile]="profile"
                  [missingKey]="needsKey(profile.provider) && !profile.apiKey"
                  [confirmingDelete]="confirmingId() === profile.id"
                  [deleting]="deleter.loading()"
                  [reapply]="{ confirming: asked().reapply === profile.id, queuing: work.reapply.loading() }"
                  [mismatched]="{ confirming: asked().mismatched === profile.id, queuing: work.mismatched.loading() }"
                  (edited)="editor.openEdit('embedding', profile)"
                  (confirmingDeleteChange)="confirmingId.set($event ? profile.id : null)"
                  (deleted)="remove(profile.id)"
                  (workAsked)="ask($event, profile.id)"
                  (workConfirmed)="queue($event, profile)"
                />
              }
            </div>
          </div>
        }
      </div>
    }
    <qt-profile-editor-host #editor />
  `,
})
export class EmbeddingProfilesCard {
  protected readonly query = injectEmbeddingProfiles<EmbeddingProfile>({ refetchOnMount: 'always' });
  private readonly keyed = injectProviders<ProviderKeyRow, Set<string>>({ select: keyedProviders });
  private readonly invalidate = injectInvalidateProfileLists();

  protected readonly deleter = asyncOperation<void>();
  protected readonly work: Record<EmbeddingWork, AsyncOperation<void>> = {
    everything: asyncOperation<void>(),
    reapply: asyncOperation<void>(),
    mismatched: asyncOperation<void>(),
  };
  /** What each operation was last asked to do, so Retry can ask it again. */
  private readonly lastAsked = new Map<AsyncOperation<void>, () => Promise<void>>();
  protected readonly noticeOrder: readonly EmbeddingWork[] = ['mismatched', 'reapply', 'everything'];
  protected readonly confirmingId = signal<string | null>(null);
  /** Which profile each two-step action waits to be confirmed on. */
  protected readonly asked = signal<Partial<Record<EmbeddingWork, string | null>>>({});
  /** What each action last queued, until it is dismissed. */
  protected readonly queued = signal<Partial<Record<EmbeddingWork, string | null>>>({});

  protected readonly profiles = computed(() =>
    [...(this.query.data() ?? NO_PROFILES)].sort((a, b) => compareTitles(a.name, b.name)),
  );
  protected readonly loadFailure = computed(() => {
    const error = this.query.error();
    return error ? apiErrorMessage(error, 'Failed to fetch profiles') : null;
  });

  constructor() {
    // Link what can be linked as the card opens; nothing waits on it.
    void injectAutoAssociate()();
  }

  /** Whether a provider needs an API key: its catalogue fact; an unknown provider does not. */
  protected needsKey(provider: string): boolean {
    return (this.keyed.data() ?? NO_PROVIDERS).has(provider);
  }

  protected refresh(): Promise<unknown> {
    return this.invalidate('embeddingProfiles');
  }

  protected ask(work: EmbeddingWork, id: string | null): void {
    this.asked.update((asked) => ({ ...asked, [work]: id }));
  }

  protected note(work: EmbeddingWork, message: string | null): void {
    this.queued.update((queued) => ({ ...queued, [work]: message }));
  }

  /** Do again what failed; its message goes as the new attempt begins. */
  protected async retry(operation: AsyncOperation<void>): Promise<void> {
    if (!operation.loading()) await this.lastAsked.get(operation)?.();
  }

  protected async remove(id: string): Promise<void> {
    this.lastAsked.set(this.deleter, () => this.remove(id));
    await this.deleter.execute(async () => {
      const result = await fetchJson(`/api/v1/embedding-profiles/${id}`, { method: 'DELETE' });
      if (!result.ok) throw new Error(result.error || 'Failed to delete profile');
      await this.refresh();
      this.confirmingId.set(null);
    });
  }

  protected async queue(work: EmbeddingWork, profile: EmbeddingProfile): Promise<void> {
    this.lastAsked.set(this.work[work], () => this.queue(work, profile));
    this.note(work, null);
    await this.work[work].execute(async () => {
      const message = await this.request(work, profile);
      notifyQueueChange();
      this.ask(work, null);
      this.note(work, message);
    });
  }

  /** Queue the work on the server; answers what to say of it. */
  private async request(work: EmbeddingWork, profile: EmbeddingProfile): Promise<string> {
    const { id, provider, truncateToDimensions } = profile;
    if (work === 'everything') {
      const builtin = provider === BUILTIN_PROVIDER;
      const action = builtin ? 'refit' : 'reindex';
      const result = await fetchJson(`/api/v1/embedding-profiles/${id}?action=${action}`, { method: 'POST' });
      if (!result.ok) throw new Error(result.error || `Failed to trigger ${action}`);
      return builtin
        ? 'Vocabulary refit job queued. Help docs, memories, and conversations will be re-embedded. Track progress via the Emb badge.'
        : 'Re-embedding everything — help docs, memories, and conversations. Track progress via the Emb badge.';
    }
    if (work === 'reapply') {
      const result = await fetchJson(`/api/v1/embedding-profiles/${id}?action=reapply`, { method: 'POST' });
      if (!result.ok) throw new Error(result.error || 'Failed to trigger re-apply');
      return (
        `Matryoshka re-apply queued. Stored vectors will be sliced to ${truncateToDimensions}d and renormalized. ` +
        'A backup of each affected database is taken before any rewrite. Track progress via the Emb badge.'
      );
    }
    const result = await fetchJson(`/api/v1/embedding-profiles/${id}?action=reindex`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope: 'mismatched-dim' }),
    });
    if (!result.ok) throw new Error(result.error || 'Failed to trigger partial reindex');
    const target = truncateToDimensions ?? profile.dimensions;
    return `Partial re-embedding queued. Only rows whose stored vector dim differs from ${target}d will be re-embedded against this profile. Track progress via the Emb badge.`;
  }
}
