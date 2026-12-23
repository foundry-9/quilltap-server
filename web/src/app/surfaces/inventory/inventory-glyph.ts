import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { inventoryAbbreviation } from '@/lib/inventory/display';
import type { ResolvedInventoryItem } from '@/lib/schemas/inventory.types';

import { Glyph, glyphDrawMode } from '../../ui/glyph';
import { Icon } from '../../ui/icon';

type GlyphItem = Pick<ResolvedInventoryItem, 'svg' | 'emoji' | 'kind' | 'name' | 'title'>;

const TEST_ID = {
  mask: 'inventory-glyph-svg',
  image: 'inventory-glyph-svg',
  emoji: 'inventory-glyph-emoji',
} as const;

/**
 * An Inventory object's glyph, which every row, chip and pane shows: its SVG,
 * else its emoji, else a default glyph (or, where asked, an abbreviation of
 * its name). **Never the picture**: that is for choosing, and only
 * `qt-inventory-picture` shows it. The port of `InventoryGlyph`
 * (`components/inventory/inventory-glyph.tsx`).
 */
@Component({
  selector: 'qt-inventory-glyph',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Glyph, Icon],
  host: { class: 'contents' },
  template: `
    @if (testId(); as id) {
      <qt-glyph [svg]="item().svg" [emoji]="item().emoji" [size]="size()" [testId]="id" />
    } @else if (fallback() === 'abbreviation') {
      <span
        class="flex-shrink-0 inline-flex items-center justify-center rounded border qt-border-default qt-bg-muted qt-text-secondary font-semibold text-[10px] leading-none"
        [class]="box()"
        aria-hidden="true"
        data-testid="inventory-glyph-abbreviation"
      >{{ abbreviation() }}</span>
    } @else {
      <span
        class="flex-shrink-0 inline-flex items-center justify-center qt-text-secondary"
        [class]="box()"
        aria-hidden="true"
        data-testid="inventory-glyph-default"
      >
        <qt-icon [name]="item().kind === 'kit' ? 'layers' : 'tag'" [class]="size() === 'sm' ? 'w-3.5 h-3.5' : 'w-5 h-5'" />
      </span>
    }
  `,
})
export class InventoryGlyph {
  readonly item = input.required<GlyphItem>();
  readonly size = input<'sm' | 'md'>('md');
  /** What to draw with neither SVG nor emoji: the default icon, or the name's abbreviation. */
  readonly fallback = input<'icon' | 'abbreviation'>('icon');

  /** The drawn glyph's test id, or null when there is neither SVG nor emoji to draw. */
  protected readonly testId = computed(() => {
    const mode = glyphDrawMode(this.item().svg, this.item().emoji);
    return mode === 'fallback' ? null : TEST_ID[mode];
  });
  protected readonly box = computed(() => (this.size() === 'sm' ? 'w-5 h-5 text-sm' : 'w-8 h-8 text-lg'));
  protected readonly abbreviation = computed(() => inventoryAbbreviation(this.item().title || this.item().name));
}

/** The object's current picture, for choosing, or its glyph when it has none. The port of `InventoryPicture`. */
@Component({
  selector: 'qt-inventory-picture',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [InventoryGlyph],
  host: { class: 'contents' },
  template: `
    @if (thumbnail(); as src) {
      <img
        [src]="src"
        [alt]="'Picture of ' + (item().title || item().name)"
        class="rounded border qt-border-default object-cover flex-shrink-0"
        [style.width.px]="size()"
        [style.height.px]="size()"
        data-testid="inventory-picture"
      />
    } @else {
      <span
        class="inline-flex items-center justify-center rounded border qt-border-default qt-bg-muted flex-shrink-0"
        [style.width.px]="size()"
        [style.height.px]="size()"
      ><qt-inventory-glyph [item]="item()" /></span>
    }
  `,
})
export class InventoryPicture {
  readonly item = input.required<GlyphItem & Pick<ResolvedInventoryItem, 'imageFileId'>>();
  /** Edge length in pixels. */
  readonly size = input(48);

  protected readonly thumbnail = computed(() => {
    const fileId = this.item().imageFileId;
    return fileId ? `/api/v1/files/${fileId}?action=thumbnail` : null;
  });
}
