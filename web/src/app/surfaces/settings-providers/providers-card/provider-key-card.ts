import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import type { ApiKeyListRow } from '@/lib/api/contract/responses/api-keys';

import type { ProviderEditors } from '../../settings/providers/providers-parts';
import { ApiKeyCard } from '../api-keys/api-key-card';
import { ProviderEditorsPart } from './provider-editors';

/**
 * One key under its provider, with its Test and Delete (or, when it is off,
 * its switch) and Saquel's badge: the
 * Providers card's `apiKeyCard` part. The actions belong to the editors, so
 * one test result and one delete question are open at a time in the view.
 */
@Component({
  selector: 'qt-provider-key-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ApiKeyCard],
  host: { class: 'contents' },
  template: `
    @if (actions(); as shared) {
      <qt-api-key-card [apiKey]="apiKey()" [actions]="shared" badged />
    }
  `,
})
export class ProviderKeyCard {
  readonly apiKey = input.required<ApiKeyListRow>();
  readonly editors = input<ProviderEditors | null>(null);

  protected readonly actions = computed(() => {
    const editors = this.editors();
    return editors instanceof ProviderEditorsPart ? editors.keyActions : null;
  });
}
