import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, input, output, signal } from '@angular/core';

import { formatSlotLabels, type WardrobeItem } from '@/lib/schemas/wardrobe.types';
import { selectComposedOutfits } from '@/lib/wardrobe/composed-outfits';
import { wardrobeOriginLabel, type ListedWardrobeItem } from '@/lib/wardrobe/wardrobe-container';

import { Autofocus } from '../../ui/autofocus';
import { clickOutside } from '../../ui/click-outside';
import { Icon } from '../../ui/icon';
import { ItemThumbnail } from '../item-browser/item-thumbnail';
import { StarMark } from '../item-browser/star-mark';

/**
 * The "Wear an outfit…" pull-down above the slot rows: every composed outfit in
 * the pool, and only here, so a three-slot outfit is not in three slot menus.
 * Draws nothing when there are no outfits.
 */
@Component({
  selector: 'qt-outfit-quick-pick',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Autofocus, Icon, ItemThumbnail, StarMark],
  host: { '[class]': "outfits().length > 0 ? 'block relative mb-2' : 'hidden'" },
  template: `
    @if (outfits().length > 0) {
      <button
        type="button"
        (click)="open.set(!open())"
        aria-haspopup="listbox"
        [attr.aria-expanded]="open()"
        class="qt-button-secondary qt-button-sm flex w-full items-center justify-between gap-2"
        title="Put on a whole outfit at once"
      >
        <span>Wear an outfit…</span>
        <qt-icon name="chevron-down" class="w-4 h-4 transition-transform" [class.rotate-180]="open()" />
      </button>

      @if (open()) {
        <div
          role="listbox"
          class="absolute left-0 right-0 top-full z-30 mt-1 rounded border qt-border-default qt-bg-popover qt-shadow-md max-h-64 overflow-y-auto"
        >
          <div class="p-2">
            <input
              type="search"
              aria-label="Search outfits"
              qtAutofocus
              [value]="search()"
              (input)="search.set($any($event.target).value)"
              placeholder="Search outfits…"
              class="qt-input qt-input-sm w-full"
            />
          </div>
          @if (candidates().length === 0) {
            <div class="px-3 py-2 qt-text-xs qt-text-secondary">No matching outfits.</div>
          } @else {
            <ul class="divide-y qt-border-default">
              @for (candidate of candidates(); track candidate.outfit.id) {
                <li>
                  <button
                    type="button"
                    role="option"
                    aria-selected="false"
                    (click)="pick(candidate.outfit)"
                    class="flex w-full items-start justify-between gap-3 px-3 py-2 text-left hover:qt-bg-muted"
                  >
                    <qt-item-thumbnail [fileId]="candidate.outfit.imageFileId" [size]="28" />
                    <qt-star-mark [starred]="candidate.outfit.starred" />
                    <span class="min-w-0 flex-1 break-words text-sm qt-text">{{ candidate.outfit.title }}</span>
                    <span class="shrink-0 max-w-[45%] text-right qt-text-xs qt-text-secondary">{{ candidate.detail }}</span>
                  </button>
                </li>
              }
            </ul>
          }
        </div>
      }
    }
  `,
})
export class OutfitQuickPick {
  /** The character's wearable pool (garments and outfits). */
  readonly items = input.required<readonly ListedWardrobeItem[]>();
  /** Wear the chosen outfit. */
  readonly worn = output<WardrobeItem>();

  protected readonly open = signal(false);
  protected readonly search = signal('');
  protected readonly outfits = computed(() => selectComposedOutfits([...this.items()]));
  protected readonly candidates = computed(() => {
    const term = this.search().trim().toLowerCase();
    return this.outfits()
      .filter((outfit) => !term || outfit.title.toLowerCase().includes(term))
      .map((outfit) => {
        const origin = wardrobeOriginLabel(outfit.origin);
        const detail = `${formatSlotLabels(outfit.types)}${outfit.replace ? ' · replaces' : ''}${origin ? ` · ${origin}` : ''}`;
        return { outfit, detail };
      });
  });

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    // Escape is swallowed in the capture phase, so the enclosing dialog stays open.
    clickOutside({
      element: () => host,
      onClickOutside: () => this.open.set(false),
      enabled: this.open,
      onEscape: () => () => this.close(),
      escapeCapture: true,
    });
  }

  protected pick(outfit: WardrobeItem): void {
    this.worn.emit(outfit);
    this.close();
  }

  private close(): void {
    this.open.set(false);
    this.search.set('');
  }
}
