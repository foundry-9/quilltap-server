import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { disguiseOriginLabel } from '@/lib/disguises/container';
import type { DisguiseWithOrigin } from '@/lib/schemas/disguise.types';

import { NamedItemChips, NamedItemRow, type NamedItemRowActions, type NamedItemRowFamily } from '../item-browser/named-item-row';

export type DisguiseRowActions = NamedItemRowActions<DisguiseWithOrigin>;

const DISGUISE_ROW: NamedItemRowFamily = {
  rowTestId: 'disguise-row',
  folderCrumbTestId: 'disguise-folder-crumb',
  openTestId: 'disguise-portrait-open',
  pictureNoun: 'portrait',
  placeholderIcon: 'mask',
  tierNoun: 'shelf',
};

/**
 * One disguise in the Disguises browser: the shared `qt-named-item-row`,
 * bound to a disguise. The detail line is the identity; the portrait's
 * placeholder is the mask; the tier is "another shelf"; and a disguise with
 * no body to draw says so in a chip. The port of `DisguiseRow`
 * (`components/disguises/disguise-row.tsx`).
 */
@Component({
  selector: 'qt-disguise-row',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NamedItemChips, NamedItemRow],
  // A block, not `contents`: the list spaces its direct children.
  host: { class: 'block' },
  template: `
    <qt-named-item-row
      [item]="disguise()"
      [family]="family"
      [manageable]="manageable()"
      [actions]="actions()"
      [selection]="selection()"
      [folderCrumb]="folderCrumb()"
      [detail]="disguise().identity"
      [borrowedLabel]="borrowedLabel()"
    >
      @if (!disguise().humanoid) {
        <span qtNamedItemChips class="qt-badge qt-badge-secondary">no body to draw</span>
      }
    </qt-named-item-row>`,
})
export class DisguiseRow {
  readonly disguise = input.required<DisguiseWithOrigin>();
  /** The disguise lives on the shelf being browsed. */
  readonly manageable = input.required<boolean>();
  readonly actions = input.required<DisguiseRowActions>();
  /** Present in select mode. */
  readonly selection = input<{ selected: boolean; toggle: (disguise: DisguiseWithOrigin) => void }>();
  /** A search hit's folder. */
  readonly folderCrumb = input<string | null>(null);

  protected readonly family = DISGUISE_ROW;
  protected readonly borrowedLabel = computed(() =>
    this.manageable() ? null : disguiseOriginLabel(this.disguise().origin),
  );
}
