import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output } from '@angular/core';
import { QueryClient } from '@tanstack/angular-query';

import type { ApiKeyRow, ImageProfileRow } from '@/lib/query/entity-lists';
import { queryKeys } from '@/lib/query/keys';
import { builtInModels, openingImageDraft, type ImageProviderRow } from '@/lib/ui/profiles/image-form';
import { keyRequirement, outboundBaseUrl, providerRow, withProviderChosen } from '@/lib/ui/profiles/provider-facts';
import { takenNamesFor } from '@/lib/ui/profiles/taken-names';

import { injectProviderModels } from '../provider-models';
import { ImageProfileFields } from './image-profile-fields';
import { profileDraft } from './profile-draft';
import { ProfileEditorShell, type SharedFieldChange } from './profile-editor-shell';
import type { ShellModelField } from './profile-model-field';
import type { ShellTest } from './profile-test-row';
import { injectSaveProfile } from './save-profile';

/**
 * The image profile editor: the shell over an image draft. The port of
 * `ImageProfileEditor` (`components/profiles/ImageProfileEditor.tsx`).
 *
 * The model field lists what the provider answers (with the key, or with none
 * for a provider that needs none), falling back to the plugin's built-in
 * models.
 */
@Component({
  selector: 'qt-image-profile-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ImageProfileFields, ProfileEditorShell],
  host: { class: 'contents' },
  template: `
    <qt-profile-editor-shell
      kind="image"
      [editing]="editing()"
      [draft]="form.value()"
      [dirty]="form.dirty()"
      [providers]="providers()"
      [providersLoadError]="providersLoadError()"
      [apiKeys]="apiKeys()"
      [takenNames]="takenNames()"
      enforceKey
      [model]="model()"
      [test]="test()"
      [canSave]="canSave()"
      [saving]="saver.saving()"
      [saveError]="saver.error()"
      (sharedChanged)="setShared($event)"
      (providerChanged)="changeProvider($event)"
      (modelChanged)="form.setField('modelName', $event)"
      (providersRetried)="providersRetried.emit()"
      (submitted)="save()"
      (closed)="closed.emit()"
    >
      <qt-image-profile-fields
        [provider]="provider()"
        [modelName]="form.value().modelName"
        [parameters]="form.value().parameters"
        [dangerousCompatible]="form.value().isDangerousCompatible"
        [availableModels]="availableModels()"
        (parametersChanged)="form.setField('parameters', $event)"
        (dangerousCompatibleChanged)="form.setField('isDangerousCompatible', $event)"
      />
    </qt-profile-editor-shell>
  `,
})
export class ImageProfileEditor {
  /** The profile to edit; null for a new one. */
  readonly profile = input.required<ImageProfileRow | null>();
  /** Provider to preselect on a new profile (a provider card's Add menu). */
  readonly initialProvider = input<string>();
  readonly providers = input.required<ImageProviderRow[]>();
  readonly providersLoadError = input<string | null>(null);
  readonly apiKeys = input.required<ApiKeyRow[]>();
  /** Every image profile: the names already taken. */
  readonly profiles = input.required<ImageProfileRow[]>();

  readonly providersRetried = output<void>();
  readonly saved = output<void>();
  readonly closed = output<void>();

  protected readonly form = profileDraft(() =>
    openingImageDraft(this.profile(), this.initialProvider(), this.providers(), this.apiKeys()),
  );
  protected readonly saver = injectSaveProfile('image');
  protected readonly editing = computed(() => !!this.profile()?.id);
  protected readonly takenNames = computed(() => takenNamesFor(this.profiles(), this.profile()?.id));

  private readonly row = computed(() => providerRow(this.providers(), this.form.value().provider));
  /** The provider's present name: a legacy one is resolved. */
  protected readonly provider = computed(() => this.row()?.name ?? this.form.value().provider);
  private readonly baseUrl = computed(() => {
    const { provider, baseUrl } = this.form.value();
    return outboundBaseUrl(provider, baseUrl, this.providers());
  });

  // The provider's image models (or its plugin's built-in list), whenever the
  // provider, key or address changes; Fetch Models asks again. A list the
  // request could not get falls back to the plugin's built-in models.
  private readonly models = injectProviderModels('image', () => ({
    provider: this.provider(),
    apiKeyId: this.form.value().apiKeyId || undefined,
    baseUrl: this.baseUrl() || undefined,
  }));
  private readonly fallbackModels = computed(() => builtInModels(this.providers(), this.form.value().provider));
  protected readonly availableModels = computed<string[]>(() => {
    const answer = this.models.data();
    if (answer) return answer.models ?? this.fallbackModels();
    return this.models.isError() ? this.fallbackModels() : [];
  });
  private readonly keyReady = computed(() => !!this.form.value().apiKeyId || keyRequirement(this.row()) !== 'required');
  protected readonly canSave = computed(() => !!this.form.value().provider && this.form.value().modelName.trim().length > 0);

  /** Where the list came from, in words; nothing while it is being fetched. */
  private readonly status = computed(() => {
    if (this.models.isFetching()) return null;
    const answer = this.models.data();
    if (answer?.source === 'provider') {
      const count = this.availableModels().length;
      return { text: `✓ ${count} image ${count === 1 ? 'model' : 'models'} fetched from the provider`, fetched: true };
    }
    if (!answer && !this.models.isError()) return null;
    const refused = answer?.fetchError || null;
    return {
      text: refused
        ? `Couldn't fetch from the provider (${refused}) — showing the plugin's built-in list.`
        : this.keyReady()
          ? "Showing the plugin's built-in model list."
          : "Showing the plugin's built-in model list — select an API key and Fetch Models to query the provider.",
      fetched: false,
    };
  });

  protected readonly model = computed<ShellModelField>(() => {
    // The provider's answer, else the built-in list, and always the saved
    // model, even when the list omits it.
    const listed = this.availableModels().length > 0 ? this.availableModels() : this.fallbackModels();
    const { modelName } = this.form.value();
    const fetching = this.models.isFetching();
    return {
      models: modelName && !listed.includes(modelName) ? [modelName, ...listed] : listed,
      placeholder: 'e.g., dall-e-3',
      loading: fetching,
      fetch: {
        label: 'Fetch Models',
        busyLabel: 'Fetching...',
        busy: fetching,
        disabled: !this.keyReady() || fetching,
        title: this.keyReady() ? 'Query the provider for its image models' : 'Select an API key first',
        run: () => void this.models.refetch(),
      },
      status: this.status(),
    };
  });

  protected readonly test = computed<ShellTest>(() => ({
    input: {
      provider: this.provider(),
      apiKeyId: this.form.value().apiKeyId || undefined,
      baseUrl: this.baseUrl() || undefined,
    },
    disabled: !this.keyReady(),
    title: this.keyReady() ? 'Ask the provider whether it answers' : 'Select an API key first',
  }));

  constructor() {
    const queryClient = inject(QueryClient);
    const live = computed(() => {
      const answer = this.models.data();
      return answer?.source === 'provider' ? answer : null;
    });
    effect(() => {
      if (!live()) return;
      // A plugin may build its options schema from a catalog it can only load
      // with an API key, so the first schema fetch on a cold cache gets the
      // generic answer; ask again now that catalog exists.
      void queryClient.invalidateQueries({ queryKey: queryKeys.imageProfiles.all });
    });
  }

  protected setShared(change: SharedFieldChange): void {
    this.form.update((draft) => ({ ...draft, [change.field]: change.value }));
  }

  /**
   * A provider change starts the profile afresh on that provider: its first
   * built-in model, no key but its only one, no options.
   */
  protected changeProvider(provider: string): void {
    this.form.update((draft) =>
      withProviderChosen(
        { ...draft, modelName: builtInModels(this.providers(), provider)[0] || '', apiKeyId: '', parameters: {} },
        provider,
        { rows: this.providers(), keys: this.apiKeys() },
      ),
    );
  }

  protected async save(): Promise<void> {
    const result = await this.saver.save(this.profile()?.id ?? null, { ...this.form.value(), baseUrl: this.baseUrl() });
    if (!result) return;
    this.saved.emit();
    this.closed.emit();
  }
}
