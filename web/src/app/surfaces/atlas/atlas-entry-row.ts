import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { atlasOriginLabel } from '@/lib/atlas/container';
import type { AtlasEntryWithOrigin } from '@/lib/schemas/atlas.types';

import { Glyph } from '../../ui/glyph';
import { NamedItemGlyph, NamedItemRow, type NamedItemRowActions, type NamedItemRowFamily } from '../item-browser/named-item-row';

export type AtlasRowActions = NamedItemRowActions<AtlasEntryWithOrigin>;

const ATLAS_ROW: NamedItemRowFamily = {
  rowTestId: 'atlas-entry-row',
  folderCrumbTestId: 'atlas-folder-crumb',
  openTestId: 'atlas-entry-picture-open',
  pictureNoun: 'picture',
  placeholderIcon: 'atlas',
  tierNoun: 'atlas',
};

/**
 * One entry in the Atlas browser: the shared `qt-named-item-row`, bound to an
 * entry. The detail line is the graphic prompt, led by "Always on" for an
 * entry told every turn; the picture leads, and with none the entry's glyph
 * stands in, else the `atlas` icon; the tier is "another atlas". The port of
 * `AtlasEntryRow` (`components/atlas/atlas-entry-row.tsx`).
 */
@Component({
  selector: 'qt-atlas-entry-row',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Glyph, NamedItemGlyph, NamedItemRow],
  // A block, not `contents`: the list spaces its direct children.
  host: { class: 'block' },
  template: `
    <qt-named-item-row
      [item]="entry()"
      [family]="family"
      [manageable]="manageable()"
      [actions]="actions()"
      [selection]="selection()"
      [folderCrumb]="folderCrumb()"
      [detail]="detail()"
      [borrowedLabel]="borrowedLabel()"
    >
      @if (entry().emoji || entry().svg) {
        <qt-glyph qtNamedItemGlyph [svg]="entry().svg" [emoji]="entry().emoji" size="sm" />
      }
    </qt-named-item-row>
  `,
})
export class AtlasEntryRow {
  readonly entry = input.required<AtlasEntryWithOrigin>();
  /** The entry lives in the tier being browsed. */
  readonly manageable = input.required<boolean>();
  readonly actions = input.required<AtlasRowActions>();
  /** Present in select mode. */
  readonly selection = input<{ selected: boolean; toggle: (entry: AtlasEntryWithOrigin) => void }>();
  /** A search hit's folder. */
  readonly folderCrumb = input<string | null>(null);

  protected readonly family = ATLAS_ROW;
  protected readonly detail = computed(() => {
    const { alwaysOn, graphicPrompt } = this.entry();
    return alwaysOn ? `Always on${graphicPrompt ? ` · ${graphicPrompt}` : ''}` : graphicPrompt;
  });
  protected readonly borrowedLabel = computed(() => (this.manageable() ? null : atlasOriginLabel(this.entry().origin)));
}
