import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import { providerRequiresApiKey } from '@/lib/llm/api-key-support';
import { attachmentMimeTypes, describeProfileAttachmentSupport } from '@/lib/llm/attachment-support';
import { getModelCapability } from '@/lib/llm/model-capability';
import { getModelClass } from '@/lib/llm/model-classes';
import { readProfileUsage, tallyTokens } from '@/lib/llm/profile-usage';
import type { ConnectionProfile, ProviderConfig } from '@/lib/ui/profiles/connection-form';
import { LEDGER_LABELS, usageBreakdown } from '@/lib/ui/profiles/usage-copy';
import { formatTokenCount } from '@/lib/utils/format-tokens';

import { MissingApiKeyBadge } from '../../../ui/missing-api-key-badge';
import { SettingsCard, type SettingsCardAction, type SettingsCardBadge } from '../../../ui/settings-card';
import { TagBadge } from '../../../ui/tag-badge';

const LEDGERS = ['chat', 'automatic'] as const;

/**
 * One connection profile in the By kind list: what it is, what it has been
 * used for, and Edit, Auto-Configure and Delete. The port of
 * `ProfileCardContent`
 * (`components/settings/connection-profiles/ProfileCard.tsx`); the drag handle
 * beside it is the list's.
 */
@Component({
  selector: 'qt-connection-profile-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MissingApiKeyBadge, SettingsCard, TagBadge],
  host: { class: 'contents' },
  template: `
    @let row = profile();
    <qt-settings-card
      [title]="row.name"
      [subtitle]="row.provider + ' • ' + row.modelName"
      [badges]="badges()"
      [actions]="actions()"
      [deleteConfig]="{
        confirming: confirmingDelete(),
        message: 'Delete this profile?',
        confirmLabel: 'Delete profile',
        deleting: deleting(),
      }"
      (deleteConfirmingChange)="confirmingDeleteChange.emit($event)"
      (deleteConfirmed)="deleted.emit()"
    >
      @if (missingKey()) {
        <div class="mt-1"><qt-missing-api-key-badge /></div>
      }

      <p class="qt-text-xs mt-1">{{ attachments() }}</p>

      @if (usage().length > 0) {
        <div class="text-sm qt-text-brand mt-1 font-medium">
          @for (ledger of usage(); track ledger.label) {
            <div [attr.title]="ledger.breakdown">
              <span>{{ ledger.label }}: </span>
              <span>{{ ledger.calls }}</span>
              <span class="qt-text-secondary"> • </span>
              <span>{{ ledger.tokens }} tokens</span>
            </div>
          }
        </div>
      }

      @if (row.apiKey; as key) {
        <p class="qt-text-small">API Key: {{ key.label }}</p>
      }
      @if (row.baseUrl) {
        <p class="qt-text-small">Base URL: {{ row.baseUrl }}</p>
      }

      <div class="qt-text-xs mt-2">{{ parameters() }}</div>

      @if (row.tags?.length) {
        <div class="mt-3 flex flex-wrap gap-2">
          @for (tagged of row.tags; track tagged.tagId) {
            <qt-tag-badge [tag]="tagged.tag" size="sm" />
          }
        </div>
      }
    </qt-settings-card>
  `,
})
export class ConnectionProfileCard {
  readonly profile = input.required<ConnectionProfile>();
  /** The provider's catalogue row; none while it loads, or when its plugin is gone. */
  readonly provider = input.required<ProviderConfig | undefined>();
  readonly cheapDefault = input.required<boolean>();
  readonly confirmingDelete = input.required<boolean>();
  readonly deleting = input.required<boolean>();
  readonly autoConfiguring = input.required<boolean>();

  readonly edited = output<void>();
  readonly autoConfigured = output<void>();
  readonly confirmingDeleteChange = output<boolean>();
  readonly deleted = output<void>();

  /** An unknown provider is taken to need a key (safer). */
  protected readonly missingKey = computed(
    () => providerRequiresApiKey(this.provider()?.configRequirements) && !this.profile().apiKey,
  );
  protected readonly attachments = computed(() =>
    describeProfileAttachmentSupport(this.profile().supportsImageUpload, attachmentMimeTypes(this.provider()?.attachmentSupport)),
  );

  protected readonly badges = computed<SettingsCardBadge[]>(() => {
    const profile = this.profile();
    const badges: SettingsCardBadge[] = [];
    if (profile.isDefault) badges.push({ text: 'Default', variant: 'default' });
    if (this.cheapDefault()) badges.push({ text: 'Default Cheap', variant: 'cheapDefault' });
    else if (profile.isCheap) badges.push({ text: 'Cheap', variant: 'cheap' });
    if (profile.isDangerousCompatible) badges.push({ text: 'Uncensored', variant: 'destructive' });
    if (profile.allowToolUse === false) badges.push({ text: 'No Tools', variant: 'destructive' });
    const modelClass = profile.modelClass ? getModelClass(profile.modelClass) : null;
    if (modelClass) badges.push({ text: `${modelClass.name} (Tier ${modelClass.tier})`, variant: 'default' });
    const capability = getModelCapability(profile.capability);
    if (capability) badges.push({ text: capability.label, variant: 'default' });
    return badges;
  });

  protected readonly actions = computed<SettingsCardAction[]>(() => [
    { label: 'Edit', run: () => this.edited.emit(), variant: 'primary' },
    {
      label: 'Auto-Configure',
      run: () => this.autoConfigured.emit(),
      variant: 'secondary',
      loading: this.autoConfiguring(),
      loadingLabel: 'Configuring...',
    },
  ]);

  /**
   * The profile's two usage ledgers, one line each, a ledger with no calls
   * left out. Chat is a conversation's own answers; automatic is the errands
   * Quilltap runs on its own (memory, titles, summaries, the classifier…).
   */
  protected readonly usage = computed(() => {
    const usage = readProfileUsage(this.profile());
    return LEDGERS.filter((ledger) => usage[ledger].calls > 0).map((ledger) => {
      const tally = usage[ledger];
      return {
        label: LEDGER_LABELS[ledger],
        breakdown: usageBreakdown(tally),
        calls: `${tally.calls.toLocaleString()} call${tally.calls === 1 ? '' : 's'}`,
        tokens: formatTokenCount(tallyTokens(tally)),
      };
    });
  });

  protected readonly parameters = computed(() => {
    const stored = this.profile().parameters;
    const ceiling = `Max Tokens: ${stored?.['max_tokens'] ?? 'provider default'}`;
    // An unknown provider is taken to accept temperature and top_p.
    if (!(this.provider()?.capabilities?.samplingParameters ?? true)) return ceiling;
    return `Temperature: ${stored?.['temperature'] ?? 'provider default'} • ${ceiling} • Top P: ${stored?.['top_p'] ?? 'provider default'}`;
  });
}
