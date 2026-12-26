import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';

import { notifyQueueChange } from '@/lib/background-jobs/queue-status';
import { sameModel } from '@/lib/llm/model-entry';
import type { ApiKeyRow } from '@/lib/query/entity-lists';
import { apiErrorMessage } from '@/lib/query/fetcher';
import {
  BUILTIN_MODEL,
  BUILTIN_PROVIDER,
  REEMBEDDING_BEGUN,
  describeModel,
  openingEmbeddingDraft,
  type EmbeddingModel,
  type EmbeddingProfile,
} from '@/lib/ui/profiles/embedding-form';
import {
  keyRequirement,
  outboundBaseUrl,
  providerRow,
  takesBaseUrl,
  withProviderChosen,
  type ProfileProviderRow,
} from '@/lib/ui/profiles/provider-facts';
import { takenNamesFor } from '@/lib/ui/profiles/taken-names';

import { ToastService } from '../../../ui/toast.service';
import { injectFetchProviderModels, injectProviderModels } from '../provider-models';
import { EmbeddingProfileFields } from './embedding-profile-fields';
import { profileDraft } from './profile-draft';
import { ProfileEditorShell, type SharedFieldChange } from './profile-editor-shell';
import type { ShellModelField } from './profile-model-field';
import type { ShellTest } from './profile-test-row';
import { injectSaveProfile } from './save-profile';

const NO_MODELS: EmbeddingModel[] = [];

/**
 * The embedding profile editor: the shell over an embedding draft.
 *
 * The model field lists the plugin's declared models for the chosen provider,
 * and a provider with its own server (Ollama, llama.cpp) can be asked for the
 * models it has installed. A save that makes this the default has already
 * queued the re-embedding on the server; the editor says so and refreshes the
 * queue badges, and never queues a second one (#258).
 */
@Component({
  selector: 'qt-embedding-profile-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EmbeddingProfileFields, ProfileEditorShell],
  host: { class: 'contents' },
  template: `
    <qt-profile-editor-shell
      kind="embedding"
      [editing]="editing()"
      [draft]="form.value()"
      [dirty]="form.dirty()"
      [providers]="providers()"
      [providersLoadError]="providersLoadError()"
      [apiKeys]="apiKeys()"
      [takenNames]="takenNames()"
      [model]="model()"
      [test]="test()"
      [canSave]="modelReady()"
      [saving]="saver.saving()"
      [saveError]="saver.error()"
      (sharedChanged)="setShared($event)"
      (providerChanged)="changeProvider($event)"
      (modelChanged)="chooseModel($event)"
      (providersRetried)="providersRetried.emit()"
      (submitted)="save()"
      (closed)="closed.emit()"
    >
      @if (row()?.description; as description) {
        <p qtProfileProviderNote class="mt-1 qt-text-xs qt-text-warning">{{ description }}</p>
      }
      @if (!builtin()) {
        <qt-embedding-profile-fields
          [dimensions]="form.value().dimensions"
          (dimensionsChanged)="form.setField('dimensions', $event)"
        />
      }
    </qt-profile-editor-shell>
  `,
})
export class EmbeddingProfileEditor {
  /** The profile to edit; null for a new one. */
  readonly profile = input.required<EmbeddingProfile | null>();
  /** Provider to preselect on a new profile, honoured only when it provides embeddings. */
  readonly initialProvider = input<string>();
  readonly providers = input.required<ProfileProviderRow[]>();
  readonly providersLoadError = input<string | null>(null);
  readonly apiKeys = input.required<ApiKeyRow[]>();
  /** Every embedding profile: the names already taken. */
  readonly profiles = input.required<EmbeddingProfile[]>();

  readonly providersRetried = output<void>();
  readonly saved = output<void>();
  readonly closed = output<void>();

  private readonly toasts = inject(ToastService);
  protected readonly form = profileDraft(() =>
    openingEmbeddingDraft(this.profile(), this.initialProvider(), this.providers(), this.apiKeys()),
  );
  protected readonly saver = injectSaveProfile<{ id: string; reembeddingTriggered?: boolean }>('embedding');
  protected readonly editing = computed(() => !!this.profile()?.id);
  protected readonly takenNames = computed(() => takenNamesFor(this.profiles(), this.profile()?.id));

  /** The list the provider sent, and whose it is, so it is never offered for another. */
  private readonly fetched = signal<{ provider: string; models: EmbeddingModel[] } | null>(null);
  private readonly fetching = signal(false);
  private readonly fetchError = signal<string | null>(null);

  protected readonly row = computed(() => providerRow(this.providers(), this.form.value().provider));
  protected readonly builtin = computed(() => this.form.value().provider === BUILTIN_PROVIDER);
  /** Ollama-style providers with an address can be asked what they have installed. */
  private readonly canFetch = computed(() => takesBaseUrl(this.row()));
  private readonly baseUrl = computed(() => {
    const { provider, baseUrl } = this.form.value();
    return outboundBaseUrl(provider, baseUrl, this.providers());
  });

  // The plugin's declared models for the chosen provider (the built-in
  // embedder has none to choose from).
  private readonly declared = injectProviderModels('embedding', () => {
    const { provider } = this.form.value();
    return provider && !this.builtin() ? { provider, source: 'builtin' } : null;
  });
  private readonly fetchModels = injectFetchProviderModels('embedding');
  private readonly declaredModels = computed(() => (this.declared.data()?.modelsWithInfo ?? NO_MODELS) as EmbeddingModel[]);

  /**
   * Fetched models first (they are installed), then the declared ones not
   * among them; `x` and `x:latest` are one model, offered once.
   *
   * It is offered under the name the form or the saved profile has for it, so
   * the chosen model shows as chosen, and saving a profile does not rename its
   * model: the server would take that for a new one and embed everything again.
   */
  private readonly models = computed(() => {
    const { provider, modelName } = this.form.value();
    const profile = this.profile();
    const fetched = this.fetched();
    const namesInUse = [modelName, profile?.provider === provider ? profile.modelName : ''].filter(Boolean);

    const offered: EmbeddingModel[] = [];
    for (const model of [...(fetched?.provider === provider ? fetched.models : []), ...this.declaredModels()]) {
      if (offered.some((other) => sameModel(other.id, model.id))) continue;
      const id = namesInUse.find((name) => sameModel(name, model.id)) ?? model.id;
      // A model with no name of its own is named by its id.
      offered.push({ ...model, id, name: model.name === model.id ? id : model.name });
    }
    return offered;
  });

  protected readonly modelReady = computed(() => this.builtin() || this.form.value().modelName.trim().length > 0);
  private readonly keyReady = computed(() => !!this.form.value().apiKeyId || keyRequirement(this.row()) !== 'required');
  private readonly dimensions = computed(() => {
    const typed = this.form.value().dimensions;
    return typed ? parseInt(typed, 10) : null;
  });

  protected readonly model = computed<ShellModelField | null>(() => {
    if (this.builtin()) return null;
    const models = this.models();
    const chosen = this.form.value().modelName;
    return {
      models: models.map((one) => one.id),
      placeholder: this.canFetch() ? 'nomic-embed-text' : 'text-embedding-3-small',
      description: describeModel(models.find((one) => one.id === chosen)),
      fetch: this.canFetch()
        ? {
            label: 'Fetch Installed Models',
            busyLabel: 'Fetching...',
            busy: this.fetching(),
            disabled: this.fetching(),
            run: () => void this.fetchInstalled(),
          }
        : undefined,
      error: this.fetchError(),
    };
  });

  protected readonly test = computed<ShellTest>(() => {
    const { provider, apiKeyId, modelName } = this.form.value();
    return {
      input: {
        provider,
        apiKeyId: apiKeyId || undefined,
        baseUrl: this.baseUrl() || undefined,
        modelName: this.builtin() ? undefined : modelName || undefined,
        dimensions: this.dimensions(),
      },
      disabled: !this.modelReady() || !this.keyReady(),
      title: !this.keyReady()
        ? 'Select an API key first'
        : !this.modelReady()
          ? 'Choose a model first'
          : 'Embed a line of text to see whether the provider answers',
    };
  });

  protected setShared(change: SharedFieldChange): void {
    this.form.update((draft) => ({ ...draft, [change.field]: change.value }));
  }

  protected chooseModel(modelName: string): void {
    // The vector size follows the model when the list knows it.
    const known =
      this.declaredModels().find((one) => sameModel(one.id, modelName)) ??
      this.fetched()?.models.find((one) => sameModel(one.id, modelName));
    this.form.update((draft) => ({
      ...draft,
      modelName,
      ...(known?.dimensions ? { dimensions: known.dimensions.toString() } : {}),
    }));
  }

  /**
   * A provider change starts the model afresh: no key but its only one, no
   * model, no vector size, and no list fetched from the last provider.
   */
  protected changeProvider(provider: string): void {
    this.form.update((draft) =>
      withProviderChosen({ ...draft, apiKeyId: '', modelName: '', dimensions: '' }, provider, {
        rows: this.providers(),
        keys: this.apiKeys(),
      }),
    );
    this.fetched.set(null);
    this.fetchError.set(null);
  }

  private async fetchInstalled(): Promise<void> {
    this.fetching.set(true);
    this.fetchError.set(null);
    const { provider, apiKeyId } = this.form.value();
    try {
      // The models the provider has installed, asked of the provider alone.
      const result = await this.fetchModels({
        provider,
        apiKeyId: apiKeyId || undefined,
        baseUrl: this.baseUrl() || undefined,
        source: 'provider',
      });
      this.fetched.set({ provider, models: result.modelsWithInfo as EmbeddingModel[] });
    } catch (error) {
      this.fetchError.set(apiErrorMessage(error, 'Models could not be fetched'));
    } finally {
      this.fetching.set(false);
    }
  }

  protected async save(): Promise<void> {
    const draft = this.form.value();
    const profile = this.profile();
    // Whether this save newly makes the profile the default
    const newlyDefault = !profile?.isDefault && draft.isDefault;
    const result = await this.saver.save(profile?.id ?? null, {
      name: draft.name,
      provider: draft.provider,
      // `null`, never `undefined`: JSON drops an undefined key, and an absent
      // key on an edit means "leave it", so a cleared field is sent as null.
      apiKeyId: draft.apiKeyId || null,
      baseUrl: this.baseUrl() || null,
      modelName: this.builtin() ? BUILTIN_MODEL : draft.modelName,
      dimensions: this.dimensions(),
      isDefault: draft.isDefault,
    });
    if (!result) return;
    this.saved.emit();
    if (newlyDefault || result.data?.reembeddingTriggered) {
      notifyQueueChange();
      this.toasts.info(REEMBEDDING_BEGUN);
    }
    this.closed.emit();
  }
}
