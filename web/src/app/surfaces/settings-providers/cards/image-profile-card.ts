import { ChangeDetectionStrategy, Component, TemplateRef, computed, input, output, viewChild } from '@angular/core';

import type { ImageProfileRow } from '@/lib/query/entity-lists';

import { MissingApiKeyBadge } from '../../../ui/missing-api-key-badge';
import { ProviderBadge } from '../../../ui/provider-icon';
import { SettingsCard, type SettingsCardAction, type SettingsCardBadge, type SettingsCardMetadata } from '../../../ui/settings-card';

/**
 * One image profile in the By kind list: the card `ImageProfilesTab` draws per
 * profile (`components/settings/image-profiles-tab.tsx`).
 */
@Component({
  selector: 'qt-image-profile-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MissingApiKeyBadge, ProviderBadge, SettingsCard],
  host: { class: 'contents' },
  template: `
    <ng-template #modelName><span class="font-mono text-sm qt-text">{{ profile().modelName }}</span></ng-template>
    <qt-settings-card
      [title]="profile().name"
      [badges]="badges()"
      [metadata]="metadata()"
      [actions]="actions"
      [deleteConfig]="{
        confirming: confirmingDelete(),
        message: 'Delete this profile?',
        confirmLabel: 'Delete profile',
        deleting: deleting(),
      }"
      (deleteConfirmingChange)="confirmingDeleteChange.emit($event)"
      (deleteConfirmed)="deleted.emit()"
    >
      <div class="flex items-center gap-2 mt-1 mb-2">
        <qt-provider-badge [provider]="profile().provider" />
        @if (missingKey()) {
          <qt-missing-api-key-badge />
        }
      </div>

      @if (parameters().length > 0) {
        <div class="mt-3 pt-3 border-t qt-border-default">
          <p class="qt-text-xs uppercase mb-2">Parameters</p>
          <div class="space-y-1">
            @for (parameter of parameters(); track parameter.key) {
              <div class="qt-text-xs">
                <span class="font-mono">{{ parameter.key }}:</span>&ngsp;<span class="qt-text">{{ parameter.value }}</span>
              </div>
            }
          </div>
        </div>
      }
    </qt-settings-card>
  `,
})
export class ImageProfileCard {
  readonly profile = input.required<ImageProfileRow>();
  readonly missingKey = input.required<boolean>();
  readonly confirmingDelete = input.required<boolean>();
  readonly deleting = input.required<boolean>();

  readonly edited = output<void>();
  readonly confirmingDeleteChange = output<boolean>();
  readonly deleted = output<void>();

  private readonly modelName = viewChild.required<TemplateRef<unknown>>('modelName');

  protected readonly actions: SettingsCardAction[] = [{ label: 'Edit', run: () => this.edited.emit(), variant: 'secondary' }];
  protected readonly badges = computed(() => {
    const badges: SettingsCardBadge[] = [];
    if (this.profile().isDefault) badges.push({ text: 'Default', variant: 'success' });
    if (this.profile().isDangerousCompatible) badges.push({ text: 'Uncensored', variant: 'destructive' });
    return badges;
  });
  protected readonly metadata = computed(() => {
    const metadata: SettingsCardMetadata[] = [{ label: 'Model', value: this.modelName() }];
    const key = this.profile().apiKey;
    if (key) metadata.push({ label: 'API Key', value: key.label });
    return metadata;
  });
  protected readonly parameters = computed(() =>
    Object.entries(this.profile().parameters).map(([key, value]) => ({
      key,
      value: typeof value === 'string' ? value : JSON.stringify(value),
    })),
  );
}
