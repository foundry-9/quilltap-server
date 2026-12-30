import { ChangeDetectionStrategy, Component, ElementRef, computed, input, output, signal, viewChild } from '@angular/core';

import { starredFirst } from '@/lib/mount-index/item-rules';
import { WARDROBE_SLOT_META, formatSlotLabels, isComposite, type WardrobeItemType } from '@/lib/schemas/wardrobe.types';
import { selectGarments } from '@/lib/wardrobe/composed-outfits';
import { wardrobeOriginLabel, type ListedWardrobeItem } from '@/lib/wardrobe/wardrobe-container';

import { Autofocus } from '../../ui/autofocus';
import { clickOutside } from '../../ui/click-outside';
import { ItemThumbnail } from '../item-browser/item-thumbnail';
import { SlotBadge } from './slot-ui';
import { StarMark } from '../item-browser/star-mark';

/**
 * One slot of an outfit being composed: what fills it, as removable chips, and
 * a "+" picker of the garments that cover it. A chip removes the stored id,
 * which may be an outfit's.
 */
@Component({
  selector: 'qt-equipped-slot-row',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Autofocus, ItemThumbnail, SlotBadge, StarMark],
  // A block, not `contents`: the composer spaces its direct children.
  host: { class: 'block qt-card py-2 px-3' },
  template: `
    <div class="flex items-center justify-between mb-1">
      <qt-slot-badge [slot]="slot()" />
      <div class="flex items-center gap-1">
        <button
          type="button"
          (click)="pickerOpen.set(!pickerOpen())"
          class="qt-button-ghost qt-button-sm"
          [attr.title]="'Wear something in ' + label() + ' (fills every slot it covers)'"
        >+</button>
        @if (equippedIds().length > 0) {
          <button
            type="button"
            (click)="cleared.emit()"
            class="qt-button-ghost qt-button-sm qt-text-secondary"
            [attr.title]="'Clear ' + label()"
          >Clear</button>
        }
      </div>
    </div>

    @if (equipped().length === 0) {
      <div class="qt-text-xs qt-text-secondary italic">Empty</div>
    } @else {
      <div class="flex flex-wrap gap-1">
        @for (worn of equipped(); track worn.id) {
          <span class="inline-flex items-center gap-1 rounded-full qt-bg-muted border qt-border-default px-2 py-0.5 qt-text-xs">
            @if (worn.item) {{{ worn.item.title }}} @else {<span class="qt-text-secondary italic">unknown</span>}
            @if (worn.composite) {
              <span class="qt-text-secondary">· bundle</span>
            }
            <button
              type="button"
              [attr.aria-label]="'Remove ' + (worn.item?.title ?? 'item')"
              (click)="removed.emit(worn.id)"
              class="qt-text-secondary hover:qt-text"
            >×</button>
          </span>
        }
      </div>
    }

    @if (pickerOpen()) {
      <div #picker class="mt-2 rounded border qt-border-default qt-bg-muted/40 max-h-64 overflow-y-auto">
        <div class="p-2">
          <input
            type="search"
            qtAutofocus
            [attr.aria-label]="'Search ' + label() + ' items'"
            [value]="search()"
            (input)="search.set($any($event.target).value)"
            [placeholder]="'Search ' + label() + ' items…'"
            class="qt-input qt-input-sm w-full"
          />
        </div>
        @if (candidates().length === 0) {
          <div class="px-3 py-2 qt-text-xs qt-text-secondary">No matching items.</div>
        } @else {
          <ul class="divide-y qt-border-default">
            @for (candidate of candidates(); track candidate.item.id) {
              <li>
                <button
                  type="button"
                  (click)="pick(candidate.item.id)"
                  class="flex w-full items-start justify-between gap-3 px-3 py-2 text-left hover:qt-bg-muted"
                >
                  <qt-item-thumbnail [fileId]="candidate.item.imageFileId" [size]="28" />
                  <qt-star-mark [starred]="candidate.item.starred" />
                  <span class="min-w-0 flex-1 break-words text-sm qt-text">{{ candidate.item.title }}</span>
                  <span class="shrink-0 max-w-[45%] text-right qt-text-xs qt-text-secondary">{{ candidate.detail }}</span>
                </button>
              </li>
            }
          </ul>
        }
      </div>
    }
  `,
})
export class EquippedSlotRow {
  readonly slot = input.required<WardrobeItemType>();
  /** Ids in this slot (an outfit's among them, where one is still worn whole). */
  readonly equippedIds = input.required<readonly string[]>();
  /** Every item the character can reach: chips take their titles from it. */
  readonly allItems = input.required<readonly ListedWardrobeItem[]>();
  /** What the picker offers, when that is fewer; defaults to `allItems`. */
  readonly pickableItems = input<readonly ListedWardrobeItem[]>();

  readonly added = output<string>();
  readonly removed = output<string>();
  readonly cleared = output<void>();

  protected readonly pickerOpen = signal(false);
  protected readonly search = signal('');
  private readonly picker = viewChild<ElementRef<HTMLElement>>('picker');

  protected readonly label = computed(() => WARDROBE_SLOT_META[this.slot()].label.toLowerCase());
  private readonly itemsById = computed(() => new Map(this.allItems().map((item) => [item.id, item])));
  protected readonly equipped = computed(() =>
    this.equippedIds().map((id) => {
      const item = this.itemsById().get(id) ?? null;
      return { id, item, composite: item !== null && isComposite(item) };
    }),
  );
  protected readonly candidates = computed(() => {
    const equipped = new Set(this.equippedIds());
    const slot = this.slot();
    const term = this.search().trim().toLowerCase();
    return starredFirst(selectGarments([...(this.pickableItems() ?? this.allItems())]))
      .filter((item) => item.types.includes(slot) && !equipped.has(item.id))
      .filter((item) => !term || item.title.toLowerCase().includes(term))
      .map((item) => {
        // Two same-named garments from different tiers are exactly the case
        // this list must tell apart, so a borrowed one says where it hangs.
        const origin = wardrobeOriginLabel(item.origin);
        return { item, detail: `${formatSlotLabels(item.types)}${origin ? ` · ${origin}` : ''}` };
      });
  });

  constructor() {
    // Escape is swallowed in the capture phase, so the enclosing dialog stays open.
    clickOutside({
      element: () => this.picker()?.nativeElement,
      onClickOutside: () => this.pickerOpen.set(false),
      enabled: this.pickerOpen,
      onEscape: () => () => this.closePicker(),
      escapeCapture: true,
    });
  }

  protected pick(id: string): void {
    this.added.emit(id);
    this.closePicker();
  }

  private closePicker(): void {
    this.pickerOpen.set(false);
    this.search.set('');
  }
}
