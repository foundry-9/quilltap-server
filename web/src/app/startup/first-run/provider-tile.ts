import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { ProviderIcon } from '../../ui/provider-icon';

/**
 * The tile beside a provider's name in first run: the provider's mark
 * (`qt-provider-icon`: the plugin's icon, or its abbreviation) on a neutral
 * badge. The port of `components/setup-wizard/ProviderTile.tsx`. The name is
 * written beside it, so the tile is hidden from assistive technology.
 *
 * `large` is for a provider-selection card; `small` everywhere else.
 */
@Component({
  selector: 'qt-provider-tile',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ProviderIcon],
  host: { class: 'contents' },
  template: `
    <span
      class="qt-badge-secondary p-1 rounded-lg shrink-0"
      [class]="box()"
      [attr.data-provider-tile]="provider()"
      aria-hidden="true"
    >
      <qt-provider-icon [provider]="provider()" [markClass]="icon()" [decorative]="true" />
    </span>
  `,
})
export class ProviderTile {
  /** The provider's id (e.g. `OPENAI`). */
  readonly provider = input.required<string>();
  readonly size = input<'small' | 'large'>('small');

  protected readonly box = computed(() => (this.size() === 'large' ? 'w-10 h-10' : 'w-8 h-8'));
  protected readonly icon = computed(() => (this.size() === 'large' ? 'h-8 w-8' : 'h-6 w-6'));
}
