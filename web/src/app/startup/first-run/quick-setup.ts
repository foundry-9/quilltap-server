import {
  ChangeDetectionStrategy,
  Component,
  type ElementRef,
  computed,
  effect,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';

import type { FirstRunStepNumber } from '@/lib/ui/first-run/first-run-step';
import { planKeyValidation } from '@/lib/ui/first-run/key-validation';
import {
  BUILTIN_EMBEDDING_VALUE,
  defaultEmbeddingValue,
  embeddingOptionsFor,
  firstActiveKeyByProvider,
  quickSetupProviders,
  type EmbeddingOption,
} from '@/lib/ui/first-run/quick-setup-plan';
import { existingProfilesFrom, saveStackConfiguration } from '@/lib/ui/first-run/save-configuration';
import type { ProviderInfo } from '@/lib/ui/first-run/types';
import { ARCHETYPES, DEFAULT_ARCHETYPE_ID, createUserProfile, hasUserCharacter } from '@/lib/ui/first-run/user-profile';
import {
  createApiKey,
  fetchEmbeddingModels,
  fetchModels,
  fetchProviders,
  importApiKeyFile,
  listApiKeys,
  loadExistingConfig,
  startBuiltinEmbeddingJobs,
  testConnection,
  updateApiKeyValue,
} from '@/lib/ui/first-run/wizard-api';

import { Icon } from '../../ui/icon';
import { ModelSelector } from '../../ui/model-selector';
import { FirstRunStep } from '../first-run-step';
import { ProviderTile } from './provider-tile';

/** A key this page stored, and the text that was checked to store it. */
interface CheckedKey {
  apiKeyId: string;
  key: string;
  /** The key was already stored (same provider and value) and this page reused it (#646). */
  reused: boolean;
}

const errorText = (err: unknown, fallback: string) => (err instanceof Error && err.message ? err.message : fallback);

/** Each instance's own ids for its labels (React's `useId`). */
let instances = 0;

/**
 * Quick Setup, the express alternative to the first-run tour: the port of
 * `components/setup-wizard/QuickSetup.tsx`. One page takes a name, one or
 * more API keys (typed, or imported from a Quilltap key file) and a chat
 * model; Finish then creates the operator's profile, the default chat profile
 * and the memory-search profile, starts the embedding jobs and emits
 * `completed`. Everything it leaves out (a Manual background model, pictures,
 * a provider that needs an address) belongs to the full tour.
 *
 * Every request and every decision is `lib/ui/first-run/`, shared with React.
 */
@Component({
  selector: 'qt-quick-setup',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FirstRunStep, Icon, ModelSelector, ProviderTile],
  template: `
    @if (loadError(); as failure) {
      <div class="qt-auth-page flex items-center justify-center min-h-screen p-4">
        <div class="qt-card max-w-lg w-full p-6 space-y-4" role="alert">
          <h1 class="qt-heading-2">The Express Is Delayed</h1>
          <p class="qt-alert qt-alert-error text-sm">{{ failure }}</p>
          <button type="button" class="qt-button qt-button-primary w-full py-2" (click)="load()">Retry</button>
        </div>
      </div>
    } @else if (providers() === null || needsName() === null) {
      <div class="qt-auth-page flex items-center justify-center min-h-screen">
        <div class="qt-spinner" role="status">
          <span class="sr-only">Loading</span>
        </div>
      </div>
    } @else {
      <div class="qt-auth-page flex items-center justify-center min-h-screen p-4">
        <div class="qt-card max-w-2xl w-full p-6 space-y-8">
          <div>
            @if (firstRunStep(); as step) {
              <qt-first-run-step [step]="step" />
            }
            <h1 class="qt-heading-2">The Express Route</h1>
            <p class="qt-text-muted mt-1">
              For those with a train to catch: a name, a key and a model, and the house sees to the rest. Everything
              arranged here may be rearranged at leisure in The Foundry.
            </p>
          </div>

          @if (needsName()) {
            <section class="space-y-2">
              <label [attr.for]="id + '-name'" class="qt-text-label block">What should we call you?</label>
              <input
                #nameField
                [attr.id]="id + '-name'"
                type="text"
                class="qt-input w-full p-2"
                placeholder="Enter your name"
                [value]="name()"
                [disabled]="saving()"
                (input)="name.set(nameField.value)"
              />
              <p class="qt-text-xs qt-text-muted">
                Your characters will know you by it. Avatar and particulars can follow later, in Aurora.
              </p>
            </section>
          }

          <section class="space-y-4">
            <div>
              <h2 class="font-semibold text-lg">Your Credentials</h2>
              <p class="qt-text-small qt-text-muted mt-1">
                One API key from a provider that can chat is all the house requires. Bring a key file from another
                Quilltap, type your keys in, or both.
              </p>
            </div>

            <div class="qt-card p-4 space-y-3">
              <p [attr.id]="id + '-import-heading'" class="qt-text-label">Import a Quilltap key file</p>
              <div class="flex flex-wrap items-end gap-3">
                <div class="flex-1 min-w-[12rem]">
                  <label [attr.for]="id + '-import-file'" class="qt-text-xs qt-text-muted block mb-1">Key file</label>
                  <input
                    #fileField
                    [attr.id]="id + '-import-file'"
                    type="file"
                    accept=".json,application/json"
                    class="qt-input w-full p-2"
                    [disabled]="busy()"
                    (change)="selectFile(fileField)"
                  />
                </div>
                <div class="flex-1 min-w-[12rem]">
                  <label [attr.for]="id + '-import-passphrase'" class="qt-text-xs qt-text-muted block mb-1">
                    The file's passphrase
                  </label>
                  <input
                    #passphraseField
                    [attr.id]="id + '-import-passphrase'"
                    type="password"
                    class="qt-input w-full p-2"
                    [value]="importPassphrase()"
                    [disabled]="busy() || !importFile()"
                    (input)="importPassphrase.set(passphraseField.value)"
                  />
                </div>
                <button
                  type="button"
                  class="qt-button qt-button-secondary"
                  [disabled]="busy() || !importFile() || !importPassphrase()"
                  (click)="importKeys()"
                >
                  {{ importing() ? 'Importing...' : 'Import Keys' }}
                </button>
              </div>
              @if (importNote(); as note) {
                <p role="status" class="qt-alert qt-alert-info text-sm">{{ note }}</p>
              }
              @if (importError(); as failure) {
                <p role="alert" class="qt-alert qt-alert-error text-sm">{{ failure }}</p>
              }
            </div>

            <div class="space-y-3">
              <p class="qt-text-label">Or enter your keys</p>
              @for (provider of keyProviders(); track provider.id) {
                <div>
                  <div class="flex items-center gap-3">
                    <qt-provider-tile [provider]="provider.id" />
                    <label [attr.for]="id + '-key-' + provider.id" class="w-32 flex-shrink-0 font-medium">
                      {{ provider.displayName }}
                    </label>
                    <input
                      #keyField
                      [attr.id]="id + '-key-' + provider.id"
                      type="password"
                      class="qt-input flex-1 min-w-0 p-2"
                      autocomplete="off"
                      [value]="keyInputs()[provider.id] ?? ''"
                      [placeholder]="
                        storedKeys()[provider.id] ? 'A key is on file' : provider.configRequirements.apiKeyLabel || 'API key'
                      "
                      [disabled]="busy()"
                      (input)="typeKey(provider.id, keyField.value)"
                    />
                    <span class="w-5 flex-shrink-0">
                      @if (storedKeys()[provider.id] && !isUnchecked(provider.id) && !keyErrors()[provider.id]) {
                        <qt-icon name="check" class="w-5 h-5 qt-text-success" title="Key on file" />
                      }
                    </span>
                  </div>
                  @if (keyErrors()[provider.id]; as failure) {
                    <p role="alert" class="qt-text-xs qt-text-destructive mt-1 ml-11">{{ failure }}</p>
                  }
                </div>
              }
              <div class="flex items-center gap-3">
                <button
                  type="button"
                  class="qt-button qt-button-secondary"
                  [disabled]="busy() || uncheckedProviders().length === 0"
                  (click)="checkKeys()"
                >
                  @if (checking()) {
                    <span class="flex items-center gap-2">
                      <span class="qt-spinner-sm"></span>
                      Checking...
                    </span>
                  } @else {
                    Check Keys
                  }
                </button>
                <span class="qt-text-xs qt-text-muted">
                  Each key is tried against its provider, and kept only if it is accepted.
                </span>
              </div>
              <p class="qt-text-xs qt-text-muted">
                A provider that wants an address rather than a key — Ollama, llama.cpp, an OpenAI-compatible server — is
                a matter for
                <a [attr.href]="needsName() ? '/setup/profile' : '/setup/providers'" class="underline">the full tour</a>.
              </p>
            </div>
          </section>

          <section class="space-y-3">
            <div>
              <h2 class="font-semibold text-lg">Your Conversationalist</h2>
              <p class="qt-text-small qt-text-muted mt-1">
                The model your characters shall speak through. Background chores go to the same provider's most
                economical model, without your having to ask.
              </p>
            </div>
            @if (chatProviders().length === 0) {
              <p class="qt-text-small qt-text-muted">
                {{
                  hasAnyKey()
                    ? 'None of the keys on file belongs to a provider that can chat. One more key, if you please.'
                    : 'The models make their entrance once a key is on file.'
                }}
              </p>
            } @else {
              @if (chatProviders().length > 1) {
                <div>
                  <label [attr.for]="id + '-chat-provider'" class="qt-text-label block mb-1">Provider</label>
                  <select
                    #providerField
                    [attr.id]="id + '-chat-provider'"
                    class="qt-select"
                    [disabled]="busy()"
                    (change)="pickChatProvider(providerField.value)"
                  >
                    @for (provider of chatProviders(); track provider.id) {
                      <option [value]="provider.id" [selected]="provider.id === activeChatProviderId()">
                        {{ provider.displayName }}
                      </option>
                    }
                  </select>
                </div>
              }
              @if (modelsBusy()) {
                <div class="flex items-center gap-2 py-2" role="status">
                  <span class="qt-spinner qt-spinner-sm"></span>
                  <span class="qt-text-muted qt-text-small">Fetching models...</span>
                </div>
              } @else if (modelError(); as failure) {
                <div class="space-y-2">
                  <div role="alert" class="qt-alert qt-alert-error">{{ failure }}</div>
                  <button type="button" class="qt-button qt-button-secondary qt-text-small" (click)="retryModels()">
                    Retry
                  </button>
                </div>
              } @else {
                <qt-model-selector
                  [models]="chatModels()"
                  [value]="activeChatModel()"
                  placeholder="Select or search a model"
                  [label]="(chatProvider()?.displayName ?? '') + ' chat model'"
                  [disabled]="busy() || chatModels().length === 0"
                  (changed)="chatModel.set($event)"
                />
              }
            }
          </section>

          @if (chatProviders().length > 0) {
            <section class="space-y-2">
              <label [attr.for]="id + '-embedding'" class="font-semibold text-lg block">The Memory Engine</label>
              <p class="qt-text-small qt-text-muted">
                What files your characters' memories so the right one may be found again. The filing begins the moment
                you finish, and carries on behind the scenes.
              </p>
              <select
                #embeddingField
                [attr.id]="id + '-embedding'"
                class="qt-select"
                [disabled]="busy()"
                (change)="embeddingChoice.set(embeddingField.value)"
              >
                @for (option of allEmbeddingOptions(); track option.value) {
                  <option [value]="option.value" [selected]="option.value === embeddingValue()">{{ option.label }}</option>
                }
                <option [value]="builtinValue" [selected]="embeddingValue() === builtinValue">
                  Built-in (TF-IDF) — free, matches by shared words
                </option>
              </select>
            </section>
          }

          @if (saveError(); as failure) {
            <p role="alert" class="qt-alert qt-alert-error text-sm">{{ failure }}</p>
          }

          <div class="space-y-2">
            <button
              type="button"
              class="qt-button qt-button-primary w-full py-2"
              [disabled]="!canFinish()"
              (click)="finish()"
            >
              {{ saving() ? 'Making the arrangements...' : 'Finish and Enter Quilltap' }}
            </button>
            @if (uncheckedProviders().length > 0 && !checking()) {
              <p class="qt-text-xs qt-text-muted text-center">
                A key has been typed but not yet checked. Check Keys first, or clear the field.
              </p>
            }
          </div>
        </div>
      </div>
    }
  `,
})
export class QuickSetup {
  /** First run's step line ("Step 3 of 3"); the `/setup/quick` page passes it. */
  readonly firstRunStep = input<FirstRunStepNumber>();
  /** Emitted once everything is saved and the embedding jobs are under way. */
  readonly completed = output<void>();

  protected readonly id = `qt-quick-setup-${instances++}`;
  protected readonly builtinValue = BUILTIN_EMBEDDING_VALUE;

  private readonly nameField = viewChild<ElementRef<HTMLInputElement>>('nameField');
  private readonly fileField = viewChild<ElementRef<HTMLInputElement>>('fileField');

  // What the instance holds
  protected readonly providers = signal<ProviderInfo[] | null>(null);
  protected readonly loadError = signal<string | null>(null);
  /** Null until known; a name is asked for only when no profile exists yet. */
  protected readonly needsName = signal<boolean | null>(null);
  /** The stored key each provider's profiles will use. */
  protected readonly storedKeys = signal<Record<string, string>>({});

  // Name
  protected readonly name = signal('');

  // Typed keys
  protected readonly keyInputs = signal<Record<string, string>>({});
  private readonly checkedKeys = signal<Record<string, CheckedKey>>({});
  protected readonly keyErrors = signal<Record<string, string>>({});
  protected readonly checking = signal(false);

  // Imported keys
  protected readonly importFile = signal<{ name: string; data: unknown } | null>(null);
  protected readonly importPassphrase = signal('');
  protected readonly importing = signal(false);
  protected readonly importNote = signal<string | null>(null);
  protected readonly importError = signal<string | null>(null);

  // Chat model
  private readonly chatProviderId = signal('');
  protected readonly chatModel = signal('');
  private readonly models = signal<Record<string, string[]>>({});
  private readonly modelsLoading = signal<Record<string, boolean>>({});
  private readonly modelErrors = signal<Record<string, string>>({});

  // Memory search
  private readonly embeddingOptions = signal<Record<string, EmbeddingOption[]>>({});
  protected readonly embeddingChoice = signal<string | null>(null);

  // Finish
  protected readonly saving = signal(false);
  protected readonly saveError = signal<string | null>(null);

  protected readonly keyProviders = computed(() => quickSetupProviders(this.providers() ?? []));
  protected readonly chatProviders = computed(() =>
    this.keyProviders().filter((p) => p.capabilities.chat && this.storedKeys()[p.id]),
  );
  /** The chat provider in force: the one picked, while it still has a key. */
  protected readonly chatProvider = computed(
    () => this.chatProviders().find((p) => p.id === this.chatProviderId()) ?? this.chatProviders()[0],
  );
  protected readonly activeChatProviderId = computed(() => this.chatProvider()?.id ?? '');
  private readonly activeChatKeyId = computed(() => {
    const providerId = this.activeChatProviderId();
    return providerId ? this.storedKeys()[providerId] : undefined;
  });

  /** The ids of the providers with a key that offer embeddings, joined: what the options are fetched for. */
  private readonly embeddingProviderIds = computed(() =>
    this.keyProviders()
      .filter((p) => p.capabilities.embeddings && this.storedKeys()[p.id])
      .map((p) => p.id)
      .join(','),
  );

  protected readonly allEmbeddingOptions = computed(() =>
    this.keyProviders().flatMap((p) => this.embeddingOptions()[p.id] ?? []),
  );
  /**
   * Until the operator chooses, the page's own pick; a choice whose provider
   * lost its key falls back to it too.
   */
  protected readonly embeddingValue = computed(() => {
    const choice = this.embeddingChoice();
    const options = this.allEmbeddingOptions();
    return choice !== null && (choice === BUILTIN_EMBEDDING_VALUE || options.some((o) => o.value === choice))
      ? choice
      : defaultEmbeddingValue(options);
  });

  /** Providers whose field holds a key that has not been checked as typed. */
  protected readonly uncheckedProviders = computed(() =>
    this.keyProviders().filter((p) => {
      const typed = (this.keyInputs()[p.id] ?? '').trim();
      return typed !== '' && this.checkedKeys()[p.id]?.key !== typed;
    }),
  );

  private readonly trimmedName = computed(() => this.name().trim());
  protected readonly chatModels = computed(() => this.models()[this.activeChatProviderId()] ?? []);
  /** A model picked for one provider is not a choice for another. */
  protected readonly activeChatModel = computed(() => (this.chatModels().includes(this.chatModel()) ? this.chatModel() : ''));
  protected readonly canFinish = computed(
    () =>
      !this.saving() &&
      !this.checking() &&
      this.needsName() !== null &&
      (!this.needsName() || this.trimmedName() !== '') &&
      this.uncheckedProviders().length === 0 &&
      !!this.activeChatProviderId() &&
      !!this.activeChatModel(),
  );

  protected readonly busy = computed(() => this.saving() || this.checking() || this.importing());
  protected readonly hasAnyKey = computed(() => Object.keys(this.storedKeys()).length > 0);
  protected readonly modelsBusy = computed(() => !!this.modelsLoading()[this.activeChatProviderId()]);
  protected readonly modelError = computed(() => this.modelErrors()[this.activeChatProviderId()]);

  constructor() {
    void this.load();

    // Chat models: fetched for the provider in force.
    effect(() => {
      const providerId = this.activeChatProviderId();
      const apiKeyId = this.activeChatKeyId();
      if (!providerId || !apiKeyId) return;
      untracked(() => void this.loadModels(providerId, apiKeyId));
    });

    // Memory-search options: every embedding model of a provider with a key.
    effect((onCleanup) => {
      const ids = this.embeddingProviderIds().split(',');
      let cancelled = false;
      onCleanup(() => {
        cancelled = true;
      });
      const wanted = untracked(() => this.keyProviders()).filter((p) => ids.includes(p.id));
      void Promise.all(
        wanted.map(async (provider) => {
          try {
            return [provider.id, embeddingOptionsFor(provider, await fetchEmbeddingModels(provider.id))] as const;
          } catch {
            // A provider the embedding list does not know offers nothing here
            return [provider.id, [] as EmbeddingOption[]] as const;
          }
        }),
      ).then((entries) => {
        if (!cancelled) this.embeddingOptions.set(Object.fromEntries(entries));
      });
    });

    // React's `autoFocus` on the name field, once it is first drawn.
    let focused = false;
    effect(() => {
      const field = this.nameField();
      if (field && !focused) {
        focused = true;
        field.nativeElement.focus();
      }
    });
  }

  // ------------------------------------------------------------------
  // Load
  // ------------------------------------------------------------------

  private async refreshStoredKeys(): Promise<void> {
    this.storedKeys.set(firstActiveKeyByProvider(await listApiKeys()));
  }

  protected async load(): Promise<void> {
    this.loadError.set(null);
    try {
      const [providerList, hasProfile] = await Promise.all([fetchProviders(), hasUserCharacter()]);
      await this.refreshStoredKeys();
      this.providers.set(providerList);
      this.needsName.set(!hasProfile);
    } catch (err) {
      console.error('[QuickSetup] Failed to load', err);
      this.loadError.set(errorText(err, 'The establishment could not be reached.'));
    }
  }

  private async loadModels(providerId: string, apiKeyId: string): Promise<void> {
    this.modelsLoading.update((prev) => ({ ...prev, [providerId]: true }));
    this.modelErrors.update(({ [providerId]: _cleared, ...rest }) => rest);
    try {
      const fetched = await fetchModels(providerId, apiKeyId);
      this.models.update((prev) => ({ ...prev, [providerId]: fetched }));
    } catch (err) {
      this.modelErrors.update((prev) => ({ ...prev, [providerId]: errorText(err, 'Failed to fetch models') }));
    } finally {
      this.modelsLoading.update((prev) => ({ ...prev, [providerId]: false }));
    }
  }

  protected retryModels(): void {
    const apiKeyId = this.activeChatKeyId();
    if (apiKeyId) void this.loadModels(this.activeChatProviderId(), apiKeyId);
  }

  protected pickChatProvider(providerId: string): void {
    this.chatProviderId.set(providerId);
    this.chatModel.set('');
  }

  // ------------------------------------------------------------------
  // Keys: typed
  // ------------------------------------------------------------------

  protected isUnchecked(providerId: string): boolean {
    return this.uncheckedProviders().some((p) => p.id === providerId);
  }

  protected typeKey(providerId: string, value: string): void {
    this.keyInputs.update((prev) => ({ ...prev, [providerId]: value }));
    this.keyErrors.update(({ [providerId]: _cleared, ...rest }) => rest);
  }

  protected async checkKeys(): Promise<void> {
    this.checking.set(true);
    const errors: Record<string, string> = {};
    // As the fields and the earlier checks stood when the button was pressed.
    const unchecked = this.uncheckedProviders();
    const checkedKeys = this.checkedKeys();
    const keyInputs = this.keyInputs();
    for (const provider of unchecked) {
      const earlier = checkedKeys[provider.id];
      const plan = planKeyValidation({
        requiresKey: true,
        key: keyInputs[provider.id] ?? '',
        apiKeyId: earlier?.apiKeyId ?? null,
        // Only a key this page stored may be replaced; an imported or reused one never is
        storedByWizard: !!earlier && !earlier.reused,
      });
      if (plan.kind !== 'new') continue;
      try {
        // Test first; nothing is stored unless the provider accepts the key.
        const result = await testConnection({ provider: provider.id, apiKey: plan.key });
        if (!result.valid) {
          errors[provider.id] = result.error || 'The provider did not accept this key.';
          continue;
        }
        let apiKeyId = plan.replaceId;
        let reused = false;
        if (apiKeyId) {
          await updateApiKeyValue(apiKeyId, plan.key);
        } else {
          // A key already stored with this value is reused, not stored twice (#646).
          const created = await createApiKey(provider.id, `${provider.displayName} (Quick Setup)`, plan.key);
          apiKeyId = created.id;
          reused = created.reused;
        }
        const stored: CheckedKey = { apiKeyId, key: plan.key, reused };
        this.checkedKeys.update((prev) => ({ ...prev, [provider.id]: stored }));
        this.storedKeys.update((prev) => ({ ...prev, [provider.id]: stored.apiKeyId }));
      } catch (err) {
        errors[provider.id] = errorText(err, 'The key could not be checked.');
      }
    }
    this.keyErrors.set(errors);
    this.checking.set(false);
  }

  // ------------------------------------------------------------------
  // Keys: imported
  // ------------------------------------------------------------------

  protected async selectFile(field: HTMLInputElement): Promise<void> {
    const file = field.files?.[0];
    this.importNote.set(null);
    this.importError.set(null);
    if (!file) {
      this.importFile.set(null);
      return;
    }
    try {
      const data = JSON.parse(await file.text()) as { format?: unknown } | null;
      if (data?.format !== 'quilltap-apikeys') throw new Error('wrong format');
      this.importFile.set({ name: file.name, data });
    } catch {
      this.importFile.set(null);
      this.importError.set('That is not a Quilltap API-key export file.');
    }
  }

  protected async importKeys(): Promise<void> {
    const file = this.importFile();
    const passphrase = this.importPassphrase();
    if (!file || !passphrase) return;
    this.importing.set(true);
    this.importNote.set(null);
    this.importError.set(null);
    try {
      const result = await importApiKeyFile(file.data, passphrase);
      await this.refreshStoredKeys();
      const parts = [`${result.imported} ${result.imported === 1 ? 'key' : 'keys'} brought aboard`];
      if (result.skipped > 0) parts.push(`${result.skipped} already on file`);
      this.importNote.set(`${parts.join(', ')}.`);
      if (result.errors.length > 0) this.importError.set(result.errors.join(' '));
      this.importFile.set(null);
      this.importPassphrase.set('');
      const field = this.fileField()?.nativeElement;
      if (field) field.value = '';
    } catch (err) {
      this.importError.set(errorText(err, 'The key file could not be imported.'));
    } finally {
      this.importing.set(false);
    }
  }

  // ------------------------------------------------------------------
  // Finish
  // ------------------------------------------------------------------

  protected async finish(): Promise<void> {
    if (!this.canFinish()) return;
    this.saving.set(true);
    this.saveError.set(null);
    try {
      if (this.needsName()) {
        const archetype = ARCHETYPES.find((a) => a.id === DEFAULT_ARCHETYPE_ID) ?? ARCHETYPES[0];
        await createUserProfile(this.trimmedName(), archetype);
        // A retry after a later failure must not make a second profile
        this.needsName.set(false);
      }

      // Whatever an earlier, interrupted attempt already created is kept or
      // updated rather than created again under a taken name.
      const existing = await loadExistingConfig();
      const embedding = this.allEmbeddingOptions().find((o) => o.value === this.embeddingValue())?.config ?? null;
      const providers = this.providers();
      const profiles = existingProfilesFrom(existing);

      await saveStackConfiguration({
        providerDisplayName: (providerId) => providers?.find((p) => p.id === providerId)?.displayName || providerId,
        apiKeyIds: this.storedKeys(),
        baseUrls: {},
        chatConfig: { provider: this.activeChatProviderId(), model: this.activeChatModel() },
        cheapConfig: { strategy: 'PROVIDER_CHEAPEST' },
        embeddingConfig: embedding,
        imageConfig: null,
        existingProfiles: profiles.existingProfiles,
        takenProfileNames: profiles.takenProfileNames,
      });

      // A new default embedding profile starts its own jobs when it is saved.
      // Built-in was made the default at first run, so its jobs are started
      // here. Best-effort: the instance works, and embeds later, without it.
      if (!embedding) {
        const builtin = existing.embeddingProfiles.find((p) => p.provider === 'BUILTIN' && p.isDefault);
        if (builtin) {
          await startBuiltinEmbeddingJobs(builtin.id).catch((err: unknown) => {
            console.error('[QuickSetup] Could not start the embedding jobs', err);
          });
        }
      }

      this.completed.emit();
    } catch (err) {
      console.error('[QuickSetup] Failed to finish', err);
      this.saveError.set(errorText(err, 'The arrangements could not be saved.'));
      this.saving.set(false);
    }
  }
}
