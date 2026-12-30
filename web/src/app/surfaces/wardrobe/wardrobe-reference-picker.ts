import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  contentChild,
  inject,
  input,
  linkedSignal,
  output,
  signal,
} from '@angular/core';

import { compareStarredFirst } from '@/lib/mount-index/item-rules';
import type { WardrobeVantage } from '@/lib/pascal/wardrobe-vantage.types';
import { WARDROBE_SLOT_META, WARDROBE_SLOT_TYPES, isComposite, type WardrobeItemType } from '@/lib/schemas/wardrobe.types';
import type { TierItem } from '@/lib/ui/wardrobe/tier-item.types';
import { compareTitles } from '@/lib/utils/title-sort';
import { selectComposedOutfits, selectGarments } from '@/lib/wardrobe/composed-outfits';
import { wardrobeOriginLabel, wardrobeReachLabel } from '@/lib/wardrobe/wardrobe-container';
import { formatWearLine, wearOf } from '@/lib/wardrobe/wear-display';

import { Autofocus } from '../../ui/autofocus';
import { Icon } from '../../ui/icon';
import { Modal, ModalFooter } from '../../ui/modal';
import { ReferencePickerHeader } from '../inventory/inventory-reference-picker';
import { ItemThumbnail } from '../item-browser/item-thumbnail';
import { SlotBadge } from './slot-ui';
import { injectWardrobeVantageItems } from './wardrobe-data';
import { WardrobeDialog } from './wardrobe-dialog';
import { StarMark } from '../item-browser/star-mark';

/** How a picked item is written down: by its title or its exact id. */
export type WardrobeReferenceForm = 'title' | 'id';

/** The one line that explains what choosing an id over a title means. */
export const REFERENCE_FORM_HINT =
  'An id names this exact garment and no other; a title names whichever garment of that name is nearest when the tool runs.';

/**
 * Choose a garment or outfit to NAME, not to wear, for Pascal's Workbench:
 * browse what a vantage can reach, see where each item lives, who can reach it
 * from there, its slots and its picture, and click one to pick it.
 *
 * The picker knows nothing about drafts: it hands back the item and whether
 * the author wants it referenced by title or by id. The vantage select is
 * content marked `qtReferencePickerHeader`. Mount it with `@if` while it is
 * wanted, so its filters start fresh.
 */
@Component({
  selector: 'qt-wardrobe-reference-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Autofocus, Icon, ItemThumbnail, Modal, ModalFooter, NgTemplateOutlet, SlotBadge, StarMark],
  host: { class: 'contents' },
  template: `
    <ng-template #row let-line>
      <li [class]="line.highlighted ? 'qt-bg-muted rounded' : ''">
        <div class="flex items-start gap-2 px-2 py-2">
          <button
            type="button"
            (click)="pick(line.item)"
            class="flex flex-1 min-w-0 items-start gap-3 text-left rounded hover:opacity-80"
            [attr.aria-label]="'Pick ' + line.item.title"
            [attr.aria-current]="line.highlighted ? 'true' : null"
            data-testid="wardrobe-reference-option"
          >
            <qt-item-thumbnail [fileId]="line.item.imageFileId" [size]="40" />
            <span class="min-w-0 flex-1 space-y-1">
              <span class="block break-words text-sm qt-text">
                <qt-star-mark [starred]="line.item.starred" />
                {{ line.item.title }}@if (line.composite) {<span class="qt-text-secondary"> · outfit</span>}@if (line.item.isDefault) {<span class="qt-text-secondary"> · default</span>}
              </span>
              <span class="flex flex-wrap items-center gap-1">
                @for (slot of line.item.types; track slot) {
                  <qt-slot-badge [slot]="slot" />
                }
                <span class="qt-badge qt-badge-wardrobe-shared">{{ line.origin }}</span>
                @if (line.item.archivedAt) {
                  <span class="qt-badge qt-badge-secondary">archived</span>
                }
              </span>
              <span class="block qt-text-xs qt-text-secondary">{{ line.detail }}</span>
            </span>
          </button>
          @if (line.composite) {
            <button
              type="button"
              class="qt-button qt-button-ghost qt-button-sm"
              (click)="toggle(line.item.id)"
              [attr.aria-expanded]="line.open"
              [attr.aria-label]="(line.open ? 'Hide what ' : 'Show what ') + line.item.title + ' is made of'"
            ><qt-icon [name]="line.open ? 'chevron-down' : 'chevron-right'" class="w-4 h-4" /></button>
          }
        </div>
        @if (line.composite && line.open) {
          <ul class="pl-14 pb-2 space-y-0.5 qt-text-xs qt-text-secondary" [attr.aria-label]="line.item.title + ' components'">
            @for (piece of line.pieces; track piece.id) {
              <li>@if (piece.text) {{{ piece.text }}} @else {<em>a piece no longer in reach</em>}</li>
            }
          </ul>
        }
      </li>
    </ng-template>

    <qt-modal title="Choose a garment or outfit" maxWidth="2xl" [dirty]="false" [showCloseButton]="true" (closed)="closed.emit()">
      <div class="space-y-3">
        @if (header()) {
          <div><ng-content select="[qtReferencePickerHeader]" /></div>
        }

        @if (vantage().kind !== 'none') {
          @if (reach.fetched() && reach.items().length === 0) {
            <div class="space-y-2 text-sm">
              <p class="qt-text-secondary">Nothing hangs here yet. Items are added from the Wardrobe.</p>
              <button type="button" class="qt-button qt-button-secondary qt-button-sm" (click)="openWardrobe()">Open the Wardrobe</button>
            </div>
          } @else {
            <div class="flex items-center gap-3 flex-wrap text-sm">
              <input
                type="search"
                [value]="search()"
                (input)="search.set($any($event.target).value)"
                placeholder="Search by title…"
                class="qt-input qt-input-sm flex-1 min-w-48"
                aria-label="Search the wardrobe"
                qtAutofocus
              />
              <label class="flex items-center gap-1">
                <input
                  type="checkbox"
                  class="qt-checkbox"
                  [checked]="showArchived()"
                  (change)="showArchived.set($any($event.target).checked)"
                />
                Show archived
              </label>
              @if (slot(); as only) {
                <label class="flex items-center gap-1">
                  <input
                    type="checkbox"
                    class="qt-checkbox"
                    [checked]="coversSlotOnly()"
                    (change)="coversSlotOnly.set($any($event.target).checked)"
                  />
                  Covers {{ slotNames[only].label }} only
                </label>
              }
            </div>

            @if (reach.loading() && !reach.fetched()) {
              <p class="text-sm qt-text-secondary">Opening the wardrobe…</p>
            }
            @if (reach.fetched() && outfits().length === 0 && garments().length === 0) {
              <p class="text-sm qt-text-secondary">Nothing here answers to that.</p>
            }

            @if (outfits().length > 0) {
              <section aria-label="Outfits" class="space-y-1">
                <h3 class="qt-card-title text-sm">Outfits</h3>
                <ul class="divide-y qt-border-default">
                  @for (line of outfits(); track line.item.id) {
                    <ng-container [ngTemplateOutlet]="row" [ngTemplateOutletContext]="{ $implicit: line }" />
                  }
                </ul>
              </section>
            }
            @if (garments().length > 0) {
              <section aria-label="Garments" class="space-y-2">
                <h3 class="qt-card-title text-sm">Garments</h3>
                @for (group of garments(); track group.slot) {
                  <div class="space-y-1">
                    <h4 class="qt-text-xs qt-text-secondary uppercase tracking-wide">{{ slotNames[group.slot].groupLabel }}</h4>
                    <ul class="divide-y qt-border-default">
                      @for (line of group.lines; track line.item.id) {
                        <ng-container [ngTemplateOutlet]="row" [ngTemplateOutletContext]="{ $implicit: line }" />
                      }
                    </ul>
                  </div>
                }
              </section>
            }
          }
        }
      </div>

      <ng-container qtModalFooter>
        <div class="flex items-center justify-between gap-3 flex-wrap w-full">
          <div class="space-y-1">
            <div class="flex items-center gap-3 text-sm" role="radiogroup" aria-label="Reference by">
              <span>Reference by:</span>
              @for (form of forms; track form) {
                <label class="flex items-center gap-1">
                  <input
                    type="radio"
                    name="wardrobe-reference-form"
                    [checked]="reference() === form"
                    (change)="referenceChanged.emit(form)"
                  />
                  {{ form }}
                </label>
              }
            </div>
            @if (reference() === 'id') {
              <p class="qt-hint">{{ hint }}</p>
            }
          </div>
          <button type="button" class="qt-button qt-button-secondary" (click)="closed.emit()">Cancel</button>
        </div>
      </ng-container>
    </qt-modal>
  `,
})
export class WardrobeReferencePicker {
  /** Whose wardrobe to browse. */
  readonly vantage = input.required<WardrobeVantage>();
  /** The character's name, for "Imogen only" and "Imogen's own". */
  readonly characterName = input<string | null>(null);
  /** `take_off` starts with archived items shown: they may come off. */
  readonly action = input<'wear' | 'take_off'>();
  /** The slot the gesture names, if any: offers a "Covers … only" filter. */
  readonly slot = input<WardrobeItemType | null>(null);
  /** The item the reference names now, highlighted. */
  readonly highlightId = input<string | null>(null);
  readonly reference = input.required<WardrobeReferenceForm>();

  readonly closed = output<void>();
  readonly referenceChanged = output<WardrobeReferenceForm>();
  readonly picked = output<{ item: TierItem; reference: WardrobeReferenceForm }>();

  private readonly wardrobe = inject(WardrobeDialog);
  protected readonly header = contentChild(ReferencePickerHeader);
  protected readonly reach = injectWardrobeVantageItems(() => this.vantage());
  protected readonly slotNames = WARDROBE_SLOT_META;
  protected readonly forms: WardrobeReferenceForm[] = ['title', 'id'];
  protected readonly hint = REFERENCE_FORM_HINT;

  protected readonly search = signal('');
  protected readonly showArchived = linkedSignal(() => this.action() === 'take_off');
  protected readonly coversSlotOnly = signal(true);
  private readonly expanded = signal<ReadonlySet<string>>(new Set());

  private readonly visible = computed(() => {
    const term = this.search().trim().toLowerCase();
    const slot = this.coversSlotOnly() ? this.slot() : null;
    return this.reach
      .items()
      .filter(
        (item) =>
          (this.showArchived() || !item.archivedAt) &&
          (!slot || item.types.includes(slot)) &&
          (!term || item.title.toLowerCase().includes(term)),
      );
  });
  protected readonly outfits = computed(() => selectComposedOutfits(this.visible()).map((item) => this.lineOf(item)));
  protected readonly garments = computed(() => {
    const garments = selectGarments(this.visible()).sort(
      (a, b) => compareStarredFirst(a, b) || compareTitles(a.title, b.title),
    );
    return WARDROBE_SLOT_TYPES.map((slot) => ({
      slot,
      // A garment of several slots hangs under its first only, every badge shown.
      lines: garments
        .filter((item) => WARDROBE_SLOT_TYPES.find((candidate) => item.types.includes(candidate)) === slot)
        .map((item) => this.lineOf(item)),
    })).filter((group) => group.lines.length > 0);
  });
  private readonly byId = computed(() => new Map(this.reach.resolutionItems().map((item) => [item.id, item])));

  protected pick(item: TierItem): void {
    this.picked.emit({ item, reference: this.reference() });
    this.closed.emit();
  }

  protected toggle(id: string): void {
    this.expanded.update((expanded) => {
      const next = new Set(expanded);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  protected openWardrobe(): void {
    const vantage = this.vantage();
    this.wardrobe.open(vantage.kind === 'character' ? { characterId: vantage.characterId } : undefined);
    this.closed.emit();
  }

  private lineOf(item: TierItem) {
    const name = this.characterName();
    const reach = wardrobeReachLabel(item.origin, name);
    const composite = isComposite(item);
    return {
      item,
      composite,
      open: this.expanded().has(item.id),
      highlighted: this.highlightId() === item.id,
      origin: wardrobeOriginLabel(item.origin) ?? (name ? `${name}'s own` : 'their own'),
      detail: `${reach ? `Reach: ${reach} · ` : ''}${formatWearLine(wearOf(item))}`,
      pieces: composite
        ? item.componentItemIds.map((id) => {
            const piece = this.byId().get(id);
            const slots = piece?.types.map((slot) => WARDROBE_SLOT_META[slot].label).join(', ');
            return { id, text: piece ? `${piece.title}${slots ? ` — ${slots}` : ''}` : null };
          })
        : [],
    };
  }
}
