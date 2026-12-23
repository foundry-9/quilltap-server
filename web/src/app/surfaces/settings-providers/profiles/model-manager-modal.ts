import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { QueryClient, injectMutation, injectQuery } from '@tanstack/angular-query';
import type { ManagedModel } from '@quilltap/plugin-sdk';

import type { ModelManagementAction } from '@/lib/llm/model-management-actions';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import {
  BUSY_POLL_MS,
  BUSY_STATUSES,
  IDLE_POLL_MS,
  SETTLE_MS,
  STATUS_BADGES,
  STATUS_LABELS,
  downloadPercent,
  modelDetails,
  type ServerStateResponse,
} from '@/lib/ui/profiles/model-manager';
import { formatBytes } from '@/lib/utils/format-bytes';

import { DialogService } from '../../../ui/dialog.service';
import { Modal, ModalFooter } from '../../../ui/modal';
import { Spinner } from '../../../ui/spinner';

const NO_MODELS: ManagedModel[] = [];
const JSON_HEADERS = { 'Content-Type': 'application/json' };

let nextManagerId = 0;

/**
 * What a provider's own server keeps in its cache, and the levers to change
 * it: send for a model, load it, unload it, delete it. The port of
 * `ModelManagerModal`
 * (`components/settings/connection-profiles/ModelManagerModal.tsx`).
 *
 * Only a provider whose plugin manages models offers this (llama.cpp in
 * router mode; the provider listing's `managesModels`). Everything goes
 * through `POST /api/v1/models?action=…`, addressed by the provider, base URL
 * and stored key of the profile the modal was opened from.
 *
 * A download runs on the server, not here: the request returns as soon as the
 * server accepts it, and the list is re-read while anything is arriving or
 * loading so the meter keeps moving. Mount it per opening.
 */
@Component({
  selector: 'qt-model-manager-modal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, ModalFooter, Spinner],
  host: { class: 'contents' },
  template: `
    <!-- A half-typed model name is not guarded: React's dialog closes over it. -->
    <qt-modal
      [title]="providerName() + ': Models in Residence'"
      subtitle="What this server keeps on its shelves, and what it has in hand at present."
      maxWidth="2xl"
      [dirty]="false"
      (closed)="closed.emit()"
    >
      <div class="space-y-4">
        @if (server.isLoading()) {
          <div class="flex items-center gap-2 qt-text-small"><qt-spinner /> Asking the server what it has…</div>
        }

        @if (readFailure(); as message) {
          <div role="alert" class="qt-alert-error">{{ message }}</div>
        }

        @if (state(); as known) {
          @if (!known.manageable) {
            <div class="qt-alert-info">{{ known.reason }}</div>
          } @else {
            <div>
              <label class="qt-label mb-1" [attr.for]="id">Send for a model</label>
              <div class="flex gap-2">
                <input
                  #name
                  type="text"
                  class="qt-input flex-1"
                  placeholder="ggml-org/gemma-3-4b-it-GGUF:Q4_K_M"
                  autocomplete="off"
                  spellcheck="false"
                  [id]="id"
                  [value]="wanted()"
                  (input)="wanted.set(name.value)"
                  (keydown.enter)="download()"
                />
                <button
                  type="button"
                  class="qt-button-primary"
                  [disabled]="!wanted().trim() || action.isPending()"
                  (click)="download()"
                >
                  Fetch It
                </button>
              </div>
              <p class="qt-hint mt-1">
                A Hugging Face name, in the form user/model — add :quant to choose a size. The server does the fetching, and a large model may be some gigabytes in the arriving.
              </p>
            </div>

            @if (actionError(); as message) {
              <div role="alert" class="qt-alert-error">{{ message }}</div>
            }

            @if (rows().length === 0) {
              <p class="qt-text-small qt-text-secondary">
                The shelves are bare. Send for a model above and it shall appear here.
              </p>
            } @else {
              <ul class="space-y-2" aria-label="Models on the server">
                @for (row of rows(); track row.model.id) {
                  @let model = row.model;
                  <li class="qt-card p-3">
                    <div class="flex items-start justify-between gap-3">
                      <div class="min-w-0">
                        <div class="flex items-center gap-2 flex-wrap">
                          <span class="qt-text-small font-medium break-all">{{ model.id }}</span>
                          <span [class]="badges[model.status]">{{ labels[model.status] }}</span>
                          @if (currentModel() === model.id) {
                            <span class="qt-badge-primary">This profile</span>
                          }
                        </div>
                        @if (row.details) {
                          <p class="qt-text-xs qt-text-secondary mt-1">{{ row.details }}</p>
                        }
                      </div>
                      <div class="flex items-center gap-2 shrink-0">
                        @if (busyModel() === model.id) {
                          <qt-spinner />
                        }
                        @if (row.step; as step) {
                          <button
                            type="button"
                            class="qt-button-secondary qt-button-sm"
                            [disabled]="action.isPending()"
                            (click)="run(step.action, model.id)"
                          >
                            {{ step.label }}
                          </button>
                        }
                        @if (model.status !== 'downloading' && model.status !== 'incomplete' && currentModel() !== model.id) {
                          <button type="button" class="qt-button-ghost qt-button-sm" (click)="modelUsed.emit(model.id)">
                            Use in Profile
                          </button>
                        }
                        @if (model.canRemove && model.status !== 'downloading' && model.status !== 'loading') {
                          <button
                            type="button"
                            class="qt-button-secondary qt-button-sm hover:qt-text-destructive"
                            [disabled]="action.isPending()"
                            (click)="remove(model)"
                          >
                            Delete
                          </button>
                        }
                      </div>
                    </div>
                    @if (model.status === 'downloading') {
                      <div class="mt-2">
                        <div
                          class="qt-progress qt-progress-sm"
                          role="progressbar"
                          aria-valuemin="0"
                          aria-valuemax="100"
                          [attr.aria-label]="'Download of ' + model.id"
                          [attr.aria-valuenow]="row.percent"
                        >
                          <div
                            class="qt-progress-fill"
                            [class.qt-progress-indeterminate]="row.percent === null"
                            [style.width.%]="row.percent"
                          ></div>
                        </div>
                        <p class="qt-text-xs qt-text-secondary mt-1">{{ row.progress }}</p>
                      </div>
                    }
                  </li>
                }
              </ul>
            }

            <p class="qt-text-xs qt-text-secondary">
              {{ loadedCount() }} in memory{{ known.maxLoaded ? ' of the ' + known.maxLoaded + ' this server will hold at once' : '' }}.
              {{
                known.autoload !== false
                  ? 'A model on the shelf is loaded of its own accord the first time a profile calls for it.'
                  : 'This server loads nothing unbidden: load a model here before a profile calls for it.'
              }}
            </p>
          }
        }
      </div>

      <ng-container qtModalFooter>
        <button type="button" class="qt-button-secondary" (click)="closed.emit()">Close</button>
      </ng-container>
    </qt-modal>
  `,
})
export class ModelManagerModal {
  readonly provider = input.required<string>();
  /** The provider's display name, for the title. */
  readonly providerName = input.required<string>();
  readonly baseUrl = input.required<string>();
  readonly apiKeyId = input<string | null>(null);
  /** The model the profile names now, so its row can say so. */
  readonly currentModel = input<string>();

  /** Put a model's name into the profile the modal was opened from. */
  readonly modelUsed = output<string>();
  readonly closed = output<void>();

  private readonly queryClient = inject(QueryClient);
  private readonly dialogs = inject(DialogService);

  protected readonly id = `qt-model-manager-${++nextManagerId}-wanted`;
  protected readonly labels = STATUS_LABELS;
  protected readonly badges = STATUS_BADGES;
  protected readonly wanted = signal('');
  protected readonly actionError = signal<string | null>(null);
  private settlingUntil = 0;

  /** The profile's server, as every request here names it. */
  private readonly address = computed(() => ({
    provider: this.provider(),
    baseUrl: this.baseUrl(),
    apiKeyId: this.apiKeyId() || null,
  }));
  private readonly stateKey = computed(() => {
    const { provider, baseUrl, apiKeyId } = this.address();
    return queryKeys.providers.modelServer(provider, baseUrl, apiKeyId);
  });

  protected readonly server = injectQuery(() => {
    const { provider, baseUrl, apiKeyId } = this.address();
    return {
      queryKey: queryKeys.providers.modelServer(provider, baseUrl, apiKeyId),
      enabled: !!baseUrl,
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        apiFetch<ServerStateResponse>('/api/v1/models?action=server-state', {
          method: 'POST',
          headers: JSON_HEADERS,
          body: JSON.stringify({ provider, baseUrl, apiKeyId }),
          signal,
        }),
      refetchInterval: (query: { state: { data?: ServerStateResponse } }) =>
        Date.now() < this.settlingUntil || query.state.data?.models.some((model) => BUSY_STATUSES.includes(model.status))
          ? BUSY_POLL_MS
          : IDLE_POLL_MS,
      retry: false,
    };
  });

  protected readonly action = injectMutation(() => ({
    mutationFn: ({ action, model }: { action: ModelManagementAction; model: string }) =>
      apiFetch(`/api/v1/models?action=${action}`, {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({ ...this.address(), model }),
      }),
    onMutate: () => this.actionError.set(null),
    onError: (error: Error) => this.actionError.set(apiErrorMessage(error, 'The server declined the request.')),
    onSettled: () => {
      this.settlingUntil = Date.now() + SETTLE_MS;
      return this.queryClient.invalidateQueries({ queryKey: this.stateKey() });
    },
  }));

  protected readonly state = computed(() => this.server.data() ?? null);
  protected readonly readFailure = computed(() =>
    this.server.isError() ? apiErrorMessage(this.server.error(), 'The server could not be consulted.') : null,
  );
  private readonly models = computed(() => this.state()?.models ?? NO_MODELS);
  protected readonly loadedCount = computed(() => this.models().filter((model) => model.status === 'loaded').length);
  protected readonly busyModel = computed(() => (this.action.isPending() ? this.action.variables()?.model : undefined));
  protected readonly rows = computed(() =>
    this.models().map((model) => {
      const percent = downloadPercent(model);
      return {
        model,
        percent,
        details: modelDetails(model),
        step: this.stepFor(model),
        progress: model.download
          ? `${formatBytes(model.download.doneBytes)} of ${formatBytes(model.download.totalBytes)} (${percent}%)`
          : 'Awaiting word of its progress…',
      };
    }),
  );

  protected run(action: ModelManagementAction, model: string): void {
    this.action.mutate({ action, model });
  }

  protected download(): void {
    const model = this.wanted().trim();
    if (!model || this.action.isPending()) return;
    this.action.mutate({ action: 'download', model }, { onSuccess: () => this.wanted.set('') });
  }

  protected async remove(model: ManagedModel): Promise<void> {
    const confirmed = await this.dialogs.confirm({
      body: `Strike ${model.id} from the server's shelves? Should you want it again, it must be sent for afresh.`,
      confirmLabel: 'Remove model',
      tone: 'danger',
    });
    if (confirmed) this.run('remove', model.id);
  }

  /** The one step a model's status offers. */
  private stepFor(model: ManagedModel): { action: ModelManagementAction; label: string } | null {
    switch (model.status) {
      case 'unloaded':
        return { action: 'load', label: 'Load' };
      case 'loaded':
      case 'sleeping':
        return { action: 'unload', label: 'Unload' };
      case 'downloading':
        return { action: 'unload', label: 'Pause' };
      case 'incomplete':
        return { action: 'download', label: 'Resume' };
      default:
        return null;
    }
  }
}
