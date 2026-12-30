import { ChangeDetectionStrategy, Component, TemplateRef, computed, input, signal, viewChildren } from '@angular/core';

import { STANDARD_PRONOUNS } from '@/lib/characters/pronoun-presets';
import {
  WARDROBE_SLOT_META,
  isComposite,
  type PronounGuidanceChange,
  type WardrobeItem,
  type WardrobeItemType,
} from '@/lib/schemas/wardrobe.types';
import { formatPronounGuidance, normalizePronounGuidance } from '@/lib/wardrobe/pronoun-guidance';
import { wardrobeOriginLabel, type ListedWardrobeItem } from '@/lib/wardrobe/wardrobe-container';
import { formatWearLine, wearOf, type WearAnnotated } from '@/lib/wardrobe/wear-display';

import { ItemActionMenu, type MenuEntryLike } from '../item-browser/item-action-menu';
import { ItemThumbnail } from '../item-browser/item-thumbnail';
import { SlotBadge } from './slot-ui';

/** A listed item, plus the wear-ledger annotation the collection reads attach. */
export type WardrobeRowItem = ListedWardrobeItem & WearAnnotated;

/** What a row's gestures do. An optional one left out leaves its menu entry out. */
export interface WardrobeRowActions {
  toggleDefault: (item: WardrobeRowItem) => void;
  /** Star or unstar the item; left out, the star is shown but cannot be turned. */
  toggleStarred?: (item: WardrobeRowItem) => void;
  edit: (item: WardrobeRowItem) => void;
  duplicate: (item: WardrobeRowItem) => void;
  /** Move or copy to another wardrobe. */
  transfer: (item: WardrobeRowItem, mode: 'move' | 'copy') => void;
  remove: (item: WardrobeRowItem) => void;
  /** File the item (or a copy) in another folder of its own wardrobe. */
  toFolder?: (item: WardrobeRowItem, mode: 'move' | 'copy') => void;
  toggleArchived?: (item: WardrobeRowItem) => void;
  /** Draw a picture with the designated wardrobe profile. */
  generateImage?: (item: WardrobeRowItem) => void;
  changePronounGuidance?: (item: WardrobeRowItem, change: PronounGuidanceChange) => void;
  /** Open the item's current picture full screen. */
  openImage?: (item: WardrobeRowItem) => void;
}

/** Wear controls on a row: only when a character is being dressed. */
export interface WardrobeRowWear {
  /** The wear button's label: "Wear" or "Try on". */
  equipLabel: string;
  /** Whether "+" layers onto a live outfit or adds to a composition (its tooltip). */
  addAction: 'layer' | 'add';
  equip: (item: WardrobeItem) => void;
  addToSlot: (item: WardrobeItem, slot: WardrobeItemType) => void;
}

const NO_IDS: ReadonlySet<string> = new Set();

/**
 * One line in the wardrobe list.
 *
 * The picture, the star (a button on a row this view may manage, a mark on a
 * borrowed one), the title (two lines at most), its slots, and three controls:
 * the wear button, a "+" that adds it to one slot (a menu when it covers
 * several), and the ⋮ menu. A row borrowed from another wardrobe names where
 * it hangs and keeps only the two cross-wardrobe actions. In select mode a
 * manageable row has a checkbox and its other controls go quiet; a search hit
 * says which folder it is in. An outfit's row opens to show its pieces, each a
 * row of its own without the wear controls.
 */
@Component({
  selector: 'qt-wardrobe-item-row',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ItemActionMenu, ItemThumbnail, SlotBadge],
  // A block, not `contents`: the list spaces its direct children.
  host: { class: 'block' },
  template: `
    @let garment = item();
    @let select = selection();
    <div class="qt-card-interactive py-2 px-3" [style.margin-left.px]="depth() > 0 ? depth() * 12 : null">
      <div class="flex items-start gap-2">
        @if (select) {
          @if (manageable()) {
            <input
              type="checkbox"
              class="qt-checkbox mt-1"
              [checked]="select.selected"
              (change)="select.toggle(garment)"
              [attr.aria-label]="'Select ' + garment.title"
            />
          } @else {
            <span class="inline-block w-4" aria-hidden="true"></span>
          }
        }
        @if (composite()) {
          <button
            type="button"
            class="qt-text-secondary hover:qt-text mt-0.5"
            [attr.aria-label]="expanded() ? 'Collapse components' : 'Expand components'"
            (click)="expanded.set(!expanded())"
          >{{ expanded() ? '▼' : '▶' }}</button>
        } @else {
          <span class="inline-block w-3" aria-hidden="true"></span>
        }

        @if (manageable() && actions().toggleStarred; as toggleStarred) {
          <button
            type="button"
            class="leading-none mt-0.5 w-4 text-center transition-transform hover:scale-110"
            [class]="garment.starred ? 'qt-text-favorite' : 'qt-text-secondary'"
            [disabled]="!!select"
            [attr.title]="garment.starred ? 'Remove the star' : 'Star it: starred items lead the list'"
            [attr.aria-label]="'Star ' + garment.title"
            [attr.aria-pressed]="!!garment.starred"
            data-testid="wardrobe-star"
            (click)="toggleStarred(garment)"
          ><span aria-hidden="true">{{ garment.starred ? '★' : '☆' }}</span></button>
        } @else if (garment.starred) {
          <span class="qt-text-favorite leading-none mt-0.5 w-4 text-center" title="Starred" data-testid="wardrobe-star"><span aria-hidden="true">★</span><span class="sr-only">Starred</span></span>
        } @else {
          <span class="inline-block w-4" aria-hidden="true"></span>
        }

        <qt-item-thumbnail
          [fileId]="garment.imageFileId"
          [size]="40"
          [openable]="!!actions().openImage"
          [openLabel]="'View the picture of ' + garment.title"
          (opened)="actions().openImage?.(garment)"
        />

        <div class="flex-1 min-w-0">
          <div class="flex items-center gap-2 flex-wrap">
            <span
              class="text-sm qt-text"
              style="display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; word-break: break-word; max-width: 100%; min-width: 0"
              [attr.title]="garment.title"
            >{{ garment.title }}</span>
            @if (composite()) {
              <span class="qt-text-xs qt-text-secondary">· bundle</span>
            }
            @if (garment.isDefault) {
              <span class="qt-text-xs qt-text-secondary">· default</span>
            }
            @if (garment.archivedAt) {
              <span class="qt-badge qt-badge-secondary">archived</span>
            }
            @for (slot of garment.types; track slot) {
              <qt-slot-badge [slot]="slot" />
            }
            @if (borrowed()) {
              <span class="qt-badge qt-badge-wardrobe-shared" [attr.title]="'Borrowed from ' + borrowed()">{{ borrowed() }}</span>
            }
          </div>
          @if (folderCrumb()) {
            <div class="qt-text-xs qt-text-secondary mt-0.5" data-testid="wardrobe-folder-crumb">{{ folderCrumb() }}</div>
          }
          <div class="qt-text-xs qt-text-secondary mt-0.5" data-testid="wardrobe-wear-line">{{ wearLine() }}</div>
          @if (garment.appropriateness) {
            <div class="qt-text-xs qt-text-secondary truncate mt-0.5">{{ garment.appropriateness }}</div>
          }
          @if (guidanceLine()) {
            <div class="qt-text-xs qt-text-secondary truncate mt-0.5" data-testid="wardrobe-pronoun-guidance">{{ guidanceLine() }}</div>
          }
        </div>

        <div class="flex items-center gap-1 flex-shrink-0">
          @if (wear(); as dress) {
            <button
              type="button"
              (click)="dress.equip(garment)"
              [disabled]="!!select"
              class="qt-button-ghost qt-button-sm"
              title="Puts it on across every slot it covers — layers or replaces per the item's setting"
            >{{ dress.equipLabel }}</button>
            @if (garment.types.length === 1) {
              <button
                type="button"
                (click)="dress.addToSlot(garment, garment.types[0])"
                [disabled]="!!select"
                class="qt-button-ghost qt-button-sm"
                [attr.title]="addTooltip()"
                [attr.aria-label]="addTooltip()"
              >+</button>
            } @else {
              @for (slot of garment.types; track slot) {
                <ng-template #slotLabel>
                  <span class="flex items-center justify-between gap-2">
                    <span>{{ slotNames[slot].label }}</span>
                    <qt-slot-badge [slot]="slot" />
                  </span>
                </ng-template>
              }
              <!-- Fixed to the viewport, so the dialog's scrolling list cannot clip it. -->
              <qt-item-action-menu
                [label]="addTooltip()"
                [trigger]="{ content: '+', ariaLabel: addTooltip() }"
                [disabled]="!!select"
                [room]="240"
                minWidthClass="min-w-[10rem]"
                [entries]="slotEntries()"
              />
            }
          }
          <qt-item-action-menu [disabled]="!!select" [entries]="entries()" />
        </div>
      </div>

      @if (composite() && expanded()) {
        <div class="mt-2 border-l-2 qt-border-default pl-2 space-y-1">
          @for (piece of components(); track piece.id) {
            <qt-wardrobe-item-row
              [item]="piece"
              [allItems]="allItems()"
              [canManage]="canManage()"
              [actions]="pieceActions()"
              [generatingImageIds]="generatingImageIds()"
              [depth]="depth() + 1"
            />
          } @empty {
            <div class="qt-text-xs qt-text-secondary px-2 py-1">Components missing from this wardrobe.</div>
          }
        </div>
      }
    </div>
  `,
})
export class WardrobeItemRow {
  readonly item = input.required<WardrobeRowItem>();
  /** Everything an outfit's components may be found among. */
  readonly allItems = input.required<readonly WardrobeRowItem[]>();
  /** The item lives in the wardrobe being browsed: it may be edited there. */
  readonly canManage = input.required<(item: WardrobeItem) => boolean>();
  readonly actions = input.required<WardrobeRowActions>();
  /** Present only when a character is being dressed. */
  readonly wear = input<WardrobeRowWear>();
  readonly updatingDefault = input(false);
  /** Items whose picture is being drawn; every row of such an item is busy. */
  readonly generatingImageIds = input<ReadonlySet<string>>(NO_IDS);
  /** Present in select mode. */
  readonly selection = input<{ selected: boolean; toggle: (item: WardrobeRowItem) => void }>();
  /** A search hit's folder (`Formal › Evening`). */
  readonly folderCrumb = input<string | null>(null);
  /** Nesting depth of an outfit's piece. */
  readonly depth = input(0);

  protected readonly slotNames = WARDROBE_SLOT_META;
  protected readonly expanded = signal(false);
  private readonly slotLabels = viewChildren('slotLabel', { read: TemplateRef });

  protected readonly composite = computed(() => isComposite(this.item()));
  protected readonly manageable = computed(() => this.canManage()(this.item()));
  // "May this view edit it" and "where did it come from" are separate
  // questions; the chip answers the second, and only for borrowed rows.
  protected readonly borrowed = computed(() => (this.manageable() ? null : wardrobeOriginLabel(this.item().origin)));
  protected readonly wearLine = computed(() => formatWearLine(wearOf(this.item())));
  protected readonly guidanceLine = computed(() => {
    const guidance = this.item().pronounGuidance;
    return guidance?.length ? `For ${formatPronounGuidance(guidance)}` : null;
  });
  protected readonly components = computed(() => {
    if (!this.composite()) return [];
    const byId = new Map(this.allItems().map((item) => [item.id, item]));
    return this.item()
      .componentItemIds.map((id) => byId.get(id))
      .filter((piece): piece is WardrobeRowItem => piece !== undefined);
  });
  /** A piece shown under its outfit is not archived, filed or starred from there. */
  protected readonly pieceActions = computed<WardrobeRowActions>(() => ({
    ...this.actions(),
    toggleStarred: undefined,
    toggleArchived: undefined,
    toFolder: undefined,
  }));

  protected readonly addTooltip = computed(() => {
    const { types } = this.item();
    const layer = this.wear()?.addAction !== 'add';
    if (types.length === 1) return `${layer ? 'Layer onto' : 'Add to'} ${WARDROBE_SLOT_META[types[0]].label.toLowerCase()}`;
    return layer ? 'Layer onto a slot' : 'Add to a slot';
  });
  protected readonly slotEntries = computed<MenuEntryLike[]>(() => {
    const item = this.item();
    const labels = this.slotLabels();
    return item.types.map((slot, index) => ({
      key: `slot-${slot}`,
      label: labels[index] ?? WARDROBE_SLOT_META[slot].label,
      onSelect: () => this.wear()?.addToSlot(item, slot),
    }));
  });

  protected readonly entries = computed<MenuEntryLike[]>(() => {
    const item = this.item();
    const actions = this.actions();
    const own = this.manageable();
    const drawing = this.generatingImageIds().has(item.id);
    const { generateImage, changePronounGuidance, toggleArchived, toFolder } = actions;
    return [
      own && { key: 'edit', label: 'Edit', onSelect: () => actions.edit(item) },
      own &&
        generateImage && {
          key: 'generate-image',
          label: drawing ? 'Generating image…' : 'Generate image',
          disabled: drawing,
          onSelect: () => generateImage(item),
        },
      own && {
        key: 'default',
        label: item.isDefault ? 'Unmark as default' : 'Mark as default outfit item',
        disabled: this.updatingDefault(),
        onSelect: () => actions.toggleDefault(item),
      },
      own &&
        changePronounGuidance && {
          key: 'pronoun-guidance',
          label: 'Pronoun guidance',
          children: guidanceEntries(item, (change) => changePronounGuidance(item, change)),
        },
      own && { key: 'duplicate', label: 'Duplicate', onSelect: () => actions.duplicate(item) },
      own &&
        toggleArchived && {
          key: 'archive',
          label: item.archivedAt ? 'Restore from archive' : 'Archive',
          onSelect: () => toggleArchived(item),
        },
      own && toFolder && { key: 'move-to-folder', label: 'Move to folder…', onSelect: () => toFolder(item, 'move') },
      own && toFolder && { key: 'copy-to-folder', label: 'Copy to folder…', onSelect: () => toFolder(item, 'copy') },
      { key: 'transfer-move', label: 'Move to another wardrobe…', onSelect: () => actions.transfer(item, 'move') },
      { key: 'transfer-copy', label: 'Copy to another wardrobe…', onSelect: () => actions.transfer(item, 'copy') },
      own && { key: 'delete', label: 'Delete', destructive: true, onSelect: () => actions.remove(item) },
    ];
  });
}

/** The Pronoun guidance submenu: Everyone, then a tick for each standard set. */
function guidanceEntries(item: WardrobeRowItem, change: (change: PronounGuidanceChange) => void): MenuEntryLike[] {
  const guidance = normalizePronounGuidance(item.pronounGuidance ?? []);
  const everyone = guidance.length === 0;
  return [
    {
      key: 'pronouns-everyone',
      label: 'Everyone',
      checked: everyone,
      disabled: everyone,
      onSelect: () => change({ op: 'clear' }),
    },
    ...STANDARD_PRONOUNS.map(({ label, value: { subject } }) => {
      const checked = guidance.includes(subject);
      return {
        key: `pronouns-${subject}`,
        label,
        checked,
        onSelect: () => change({ op: checked ? 'remove' : 'add', subject }),
      };
    }),
  ];
}
