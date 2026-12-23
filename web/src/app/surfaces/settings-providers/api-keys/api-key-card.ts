import { ChangeDetectionStrategy, Component, booleanAttribute, computed, input } from '@angular/core';

import type { ApiKeyListRow } from '@/lib/api/contract/responses/api-keys';

import { SettingsCard, SettingsCardHeaderExtra, type SettingsCardAction } from '../../../ui/settings-card';
import { PersonaBadge } from '../../settings/persona-badge';
import type { ApiKeyActions } from './api-key-actions';

/**
 * One API key as the settings lists show it: label, provider and preview, a
 * Test button, delete-with-confirm, last-used date and the latest test result.
 * Shared by the API Keys card and the per-provider cards, so the two rows can
 * never drift apart. The port of `ApiKeyCard`
 * (`components/settings/api-keys/ApiKeyCard.tsx`).
 *
 * `badged` draws Saquel's persona badge in the header, as the per-provider
 * view does.
 */
@Component({
  selector: 'qt-api-key-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PersonaBadge, SettingsCard, SettingsCardHeaderExtra],
  host: { class: 'contents' },
  template: `
    <qt-settings-card
      [title]="apiKey().label"
      [subtitle]="apiKey().provider + ' • ' + apiKey().keyPreview"
      [actions]="cardActions()"
      [deleteConfig]="{
        confirming: actions().deleteConfirmId() === apiKey().id,
        message: 'Delete this API key?',
        confirmLabel: 'Delete key',
        deleting: actions().deleting(),
      }"
      (deleteConfirmingChange)="actions().deleteConfirmId.set($event ? apiKey().id : null)"
      (deleteConfirmed)="actions().deleteConfirmed()"
    >
      @if (badged()) {
        <qt-persona-badge qtSettingsCardHeaderExtra persona="saquel" />
      }
      @if (lastUsed(); as date) {
        <p class="qt-text-xs">Last used: {{ date }}</p>
      }
      @if (testResult(); as line) {
        <p class="text-sm mt-2" [class]="line.startsWith('✓') ? 'qt-text-success' : 'qt-text-destructive/80'">{{ line }}</p>
      }
    </qt-settings-card>
  `,
})
export class ApiKeyCard {
  /** An API key as `GET /api/v1/api-keys` lists it: never the secret. */
  readonly apiKey = input.required<ApiKeyListRow>();
  readonly actions = input.required<ApiKeyActions>();
  readonly badged = input(false, { transform: booleanAttribute });

  protected readonly testResult = computed(() => this.actions().testResults()[this.apiKey().id]);
  protected readonly lastUsed = computed(() => {
    const at = this.apiKey().lastUsed;
    return at ? new Date(at).toLocaleDateString() : null;
  });
  protected readonly cardActions = computed<SettingsCardAction[]>(() => [
    {
      label: 'Test',
      run: () => void this.actions().test(this.apiKey().id),
      variant: 'secondary',
      loading: this.actions().testingKeyId() === this.apiKey().id,
      loadingLabel: 'Testing...',
    },
  ]);
}
