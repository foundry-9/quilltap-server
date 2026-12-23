import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';

import { providerAcceptsApiKey } from '@/lib/llm/api-key-support';
import { attachmentMimeTypes, describeNonImageAttachments } from '@/lib/llm/attachment-support';
import { refusesAssistantPrefill } from '@/lib/llm/multi-character-prefill';
import { evaluateThinkingTurn } from '@/lib/llm/thinking-turn';
import { makeUniqueProfileName } from '@/lib/profiles/names';
import {
  connectionProfileBody,
  openingConnectionDraft,
  providerRequirements,
  seedNewProfile,
  withParameter,
  type ApiKey,
  type ConnectionProfile,
  type ProviderConfig,
} from '@/lib/ui/profiles/connection-form';
import { providerRow, takesBaseUrl, withProviderChosen } from '@/lib/ui/profiles/provider-facts';
import { takenNamesFor } from '@/lib/ui/profiles/taken-names';

import { ProviderOptionsPanel, type ProviderOptionChange } from '../../../ui/provider-options-panel';
import { TagEditor } from '../../aurora/tags/tag-editor';
import { ConnectionProfileFields } from './connection-profile-fields';
import { connectionProbes } from './connection-probes';
import { ConnectionTestingPanel } from './connection-testing-panel';
import { ConnectionTransportField } from './connection-transport-field';
import { CourierProfileFields } from './courier-profile-fields';
import { ModelManagerModal } from './model-manager-modal';
import { profileDraft } from './profile-draft';
import { ProfileEditorShell, type SharedFieldChange } from './profile-editor-shell';
import type { ShellModelField } from './profile-model-field';
import { injectSaveProfile } from './save-profile';

/**
 * The connection profile editor: the shell over a connection draft, with its
 * probes, its own fields and the plugin's options. The port of
 * `ConnectionProfileEditor` (`components/profiles/ConnectionProfileEditor.tsx`).
 * Mounted by the editor host per opening, so every opening starts clean (#294).
 */
@Component({
  selector: 'qt-connection-profile-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ConnectionProfileFields,
    ConnectionTestingPanel,
    ConnectionTransportField,
    CourierProfileFields,
    ModelManagerModal,
    ProfileEditorShell,
    ProviderOptionsPanel,
    TagEditor,
  ],
  host: { class: 'contents' },
  template: `
    <qt-profile-editor-shell
      kind="connection"
      [editing]="editing()"
      [draft]="form.value()"
      [dirty]="form.dirty()"
      [providers]="providers()"
      [providersLoadError]="providersLoadError()"
      [apiKeys]="apiKeys()"
      [takenNames]="takenNames()"
      [providerBacked]="!courier()"
      [model]="model()"
      [canSave]="form.value().modelName.trim().length > 0"
      [saving]="saver.saving()"
      [saveError]="saver.error()"
      (sharedChanged)="setShared($event)"
      (providerChanged)="changeProvider($event)"
      (modelChanged)="changeModel($event)"
      (providersRetried)="providersRetried.emit()"
      (submitted)="save()"
      (closed)="closed.emit()"
    >
      <qt-connection-transport-field
        qtProfileLead
        [transport]="form.value().transport"
        (transportChanged)="form.setField('transport', $event)"
      />
      <p qtProfileProviderNote class="qt-text-xs mt-1">Non-image attachments: {{ attachments() }}</p>

      @if (!courier()) {
        <qt-connection-testing-panel
          qtProfileTesting
          [probes]="probes"
          [draft]="form.value()"
          [requirements]="requirements()"
          [managesModels]="managesModels()"
          (manageModels)="managing.set(true)"
        />
      }

      @if (courier()) {
        <qt-courier-profile-fields [draft]="form.value()" [setField]="form.setField" />
      } @else {
        <qt-connection-profile-fields
          [profileId]="profile()?.id"
          [draft]="form.value()"
          [setField]="form.setField"
          [requirements]="requirements()"
          [modelInfo]="modelInfo()"
          [modelRefusesPrefill]="refusesPrefill()"
          [runsThinkingTurn]="thinks()"
          [understudies]="understudies()"
          [keylessUnderstudy]="keylessUnderstudy()"
        />
      }

      <!-- Provider-specific options: schema-driven, supplied by the active plugin. -->
      @if (optionsSchema(); as schema) {
        <qt-provider-options-panel
          [schema]="schema"
          [parameters]="form.value().parameters"
          [fetchedModels]="probes.models().ids"
          [modelName]="form.value().modelName"
          (parameterSet)="setParameter($event)"
        />
      }

      @if (storedId(); as id) {
        <div qtProfileTrailing class="pt-4"><qt-tag-editor entityType="profile" [entityId]="id" /></div>
      }

      <!-- Mounted per opening, so a refused request's alert and a half-typed
           name do not greet the next opening (perhaps against another server). -->
      @if (managing() && managesModels() && !courier()) {
        <qt-model-manager-modal
          qtProfileOverlay
          [provider]="form.value().provider"
          [providerName]="row()?.displayName ?? ''"
          [baseUrl]="form.value().baseUrl"
          [apiKeyId]="form.value().apiKeyId || null"
          [currentModel]="form.value().modelName"
          (modelUsed)="adoptModel($event)"
          (closed)="managing.set(false)"
        />
      }
    </qt-profile-editor-shell>
  `,
})
export class ConnectionProfileEditor {
  /** The profile to edit; null for a new one. */
  readonly profile = input.required<ConnectionProfile | null>();
  /**
   * Provider to preselect on a new profile (a provider card's Add menu),
   * applied as if picked from the select; the Courier's card opens a Courier
   * profile. Ignored when editing.
   */
  readonly initialProvider = input<string>();
  readonly providers = input.required<ProviderConfig[]>();
  readonly providersLoadError = input<string | null>(null);
  readonly apiKeys = input.required<ApiKey[]>();
  /** Every connection profile: the names already taken, and the understudies. */
  readonly profiles = input.required<ConnectionProfile[]>();

  readonly providersRetried = output<void>();
  readonly saved = output<void>();
  readonly closed = output<void>();

  protected readonly form = profileDraft(() =>
    openingConnectionDraft(this.profile(), this.initialProvider(), this.providers(), this.apiKeys()),
  );
  protected readonly saver = injectSaveProfile('connection');
  protected readonly editing = computed(() => !!this.profile()?.id);
  protected readonly storedId = computed(() => this.profile()?.id || null);
  protected readonly takenNames = computed(() => takenNamesFor(this.profiles(), this.profile()?.id));
  protected readonly managing = signal(false);

  protected readonly row = computed(() => providerRow(this.providers(), this.form.value().provider));
  protected readonly requirements = computed(() => providerRequirements(this.providers(), this.form.value().provider));
  protected readonly courier = computed(() => this.form.value().transport === 'courier');
  protected readonly managesModels = computed(() => !!this.row()?.managesModels);
  protected readonly attachments = computed(() =>
    describeNonImageAttachments(attachmentMimeTypes(this.row()?.attachmentSupport)),
  );
  protected readonly optionsSchema = computed(() => (this.courier() ? null : (this.row()?.optionsSchema ?? null)));

  /**
   * A stored profile's models are fetched as its editor opens. A stored row
   * can carry an address or a key its provider does not take (every profile
   * saved before Bugs 73 and 76 were fixed, and any import), so those are left
   * out; the next save clears the row. A provider the list does not know
   * keeps what is stored: absence is not evidence.
   */
  private readonly editTarget = computed(() => {
    const profile = this.profile();
    if (!profile?.id) return null;
    const row = providerRow(this.providers(), profile.provider);
    const takesAddress = !row || takesBaseUrl(row);
    const takesKey = !row || providerAcceptsApiKey(row.configRequirements);
    return {
      provider: profile.provider,
      apiKeyId: (takesKey && profile.apiKeyId) || undefined,
      baseUrl: (takesAddress && profile.baseUrl) || undefined,
    };
  });
  protected readonly probes = connectionProbes(this.form, this.providers, this.apiKeys, this.editTarget);

  protected readonly modelInfo = computed(() => {
    const { modelName } = this.form.value();
    return modelName ? (this.probes.models().withInfo.find((model) => model.id === modelName) ?? null) : null;
  });

  // Schema fields marked `affects: 'modelInput'` switch the model field to
  // free text; the panel writes the parameter, so reading it keeps them in step.
  protected readonly model = computed<ShellModelField>(() => {
    const typed = this.form.value().parameters?.['useCustomModel'] === true;
    const { ids, withInfo } = this.probes.models();
    return {
      models: ids,
      modelsWithInfo: withInfo,
      freeText: typed,
      suggestions: typed ? ids : undefined,
      placeholder: typed ? 'e.g., openai/gpt-4-turbo' : 'e.g., gpt-4',
      showFetchedCount: true,
    };
  });

  /**
   * Whether this profile will run a thinking turn: the evaluator the server
   * runs, fed the plugin's declared rule and the selected model's static facts
   * (bug 85).
   */
  protected readonly thinks = computed(() =>
    evaluateThinkingTurn({
      rule: this.row()?.thinkingTurnRule ?? null,
      parameters: this.form.value().parameters,
      model: this.modelInfo(),
    }),
  );
  protected readonly refusesPrefill = computed(() =>
    refusesAssistantPrefill(this.form.value().provider, this.form.value().modelName),
  );

  /**
   * Eligible understudies: anyone but this profile and the Courier profiles. A
   * cycle (A names B, B names A) is deliberately allowed: chains never
   * recurse, so B's own understudy is not followed.
   */
  protected readonly understudies = computed(() =>
    this.profiles().filter((one) => one.id !== this.profile()?.id && one.transport !== 'courier'),
  );
  /** A soft warning, never a block: keys can arrive later, and a provider that takes none is ready as it stands. */
  protected readonly keylessUnderstudy = computed(() => {
    const id = this.form.value().fallbackProfileId;
    const chosen = id ? this.profiles().find((one) => one.id === id) : undefined;
    if (!chosen || chosen.apiKeyId) return null;
    return providerAcceptsApiKey(providerRow(this.providers(), chosen.provider)?.configRequirements) ? chosen.name : null;
  });

  protected setShared(change: SharedFieldChange): void {
    this.form.update((draft) => ({ ...draft, [change.field]: change.value }));
  }

  protected setParameter({ key, value }: ProviderOptionChange): void {
    this.form.update((draft) => withParameter(draft, key, value));
  }

  /**
   * A provider change keeps the key and the address the draft holds (they stay
   * inert while the provider cannot use them, Bugs 73 and 76), fills the
   * provider's default address, and seeds a new profile's tool and vision
   * switches from the plugin.
   */
  protected changeProvider(provider: string): void {
    this.form.update((draft) =>
      withProviderChosen(this.editing() ? draft : seedNewProfile(draft, provider, this.providers()), provider, {
        rows: this.providers(),
        keys: this.apiKeys(),
      }),
    );
  }

  /**
   * A new profile with no name is named after its provider and model; a second
   * profile on the same pair is suffixed until the name is free.
   */
  protected changeModel(modelName: string): void {
    this.form.update((draft) => ({
      ...draft,
      modelName,
      ...(!this.editing() && !draft.name.trim() && modelName.trim()
        ? { name: makeUniqueProfileName(`${draft.provider}/${modelName}`, this.takenNames()) }
        : {}),
    }));
  }

  /** Name a model from the manager in the profile. */
  protected adoptModel(modelId: string): void {
    // The Model field is a picker over the fetched list once there is one, and
    // a picker cannot show a value it does not hold. A model just downloaded
    // is not in a list fetched earlier, so add it.
    this.probes.models.update((held) =>
      held.ids.length > 0 && !held.ids.includes(modelId) ? { ...held, ids: [...held.ids, modelId] } : held,
    );
    this.changeModel(modelId);
    this.managing.set(false);
  }

  protected async save(): Promise<void> {
    const body = connectionProfileBody(this.form.value(), this.providers(), this.apiKeys());
    if (!(await this.saver.save(this.profile()?.id || null, body))) return;
    this.saved.emit();
    this.closed.emit();
  }
}
