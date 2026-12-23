import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';

import {
  MAX_WARDROBE_EFFECT_ITEMS,
  MAX_WARDROBE_ITEM_REF_LENGTH,
  type WardrobeEffectAction,
  type WardrobeEffectMode,
} from '@/lib/pascal/custom-tool.types';
import type { DraftWardrobeGesture } from '@/lib/pascal/tool-draft';
import {
  WARDROBE_SLOT_META,
  WARDROBE_SLOT_TYPES,
  formatSlotLabels,
  isComposite,
  type WardrobeItemType,
} from '@/lib/schemas/wardrobe.types';
import { WARDROBE_ACTIONS, WARDROBE_MODES, slotIsCoupled, withRefAt } from '@/lib/ui/custom-tools/effects';
import { wardrobeVantageName } from '@/lib/ui/custom-tools/vantage';
import type { TierItem } from '@/lib/ui/wardrobe/tier-item.types';
import { wardrobeOriginLabel, wardrobeReachLabel } from '@/lib/wardrobe/wardrobe-container';
import { archivedWearMessage } from '@/lib/wardrobe/wearable';
import { isTemplatedWearableRef, resolveWearableRef } from '@/lib/wardrobe/wearable-ref';

import { takenChoice } from '../../ui/taken-choice';
import { ItemThumbnail } from '../item-browser/item-thumbnail';
import { SlotBadge } from '../wardrobe/slot-ui';
import type { ContainerWardrobe } from '../wardrobe/wardrobe-data';
import { REFERENCE_FORM_HINT } from '../wardrobe/wardrobe-reference-picker';
import { ReferenceRows, type ReferenceChip } from './reference-rows';
import { WorkbenchDraft } from './workbench-draft';

/** A change of outfit: what is done, to which pieces, and the mode and slot where the action wants them. The port of `WardrobeFields` in `SideEffectsSection`. */
@Component({
  selector: 'qt-wardrobe-effect-fields',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ItemThumbnail, NgTemplateOutlet, ReferenceRows, SlotBadge],
  host: { class: 'block space-y-2 text-sm' },
  template: `
    @let held = gesture();
    <div class="flex items-center gap-2 flex-wrap">
      <label class="flex items-center gap-2">
        Action
        <select #action class="qt-select qt-select-sm" aria-label="Wardrobe action" (change)="setAction(action)">
          @for (one of actions; track one.value) {
            <option [value]="one.value" [selected]="one.value === held.action">{{ one.label }}</option>
          }
        </select>
      </label>
      @if (held.action === 'wear') {
        <label class="flex items-center gap-2">
          Mode
          <select #mode class="qt-select qt-select-sm" aria-label="Wear mode" (change)="setMode(mode)">
            @for (one of modes; track one.value) {
              <option [value]="one.value" [selected]="one.value === held.mode" [attr.title]="one.title">{{ one.label }}</option>
            }
          </select>
        </label>
      }
      @if (held.action === 'clear_slot' || coupled()) {
        <label class="flex items-center gap-2">
          Slot
          <select #slot class="qt-select qt-select-sm" aria-label="Wardrobe slot" (change)="setSlot(slot)">
            <option value="" [selected]="!held.slot">{{ held.action === 'take_off' ? 'every slot it covers' : 'choose a slot' }}</option>
            @for (one of slots(); track one.value) {
              <option [value]="one.value" [selected]="one.value === held.slot">{{ one.label }}</option>
            }
          </select>
        </label>
      }
    </div>

    @for (words of mismatches(); track $index) {
      <p class="text-xs qt-text-secondary" data-testid="wardrobe-slot-advisory">{{ words }}</p>
    }

    @if (held.action !== 'clear_slot') {
      <qt-reference-rows
        [refs]="held.items"
        [resolve]="resolve()"
        [isTemplated]="isTemplated"
        [canFlagUnresolved]="bench.vantage().kind !== 'none' && pool().fetched()"
        [unresolvedText]="unreachable()"
        unresolvedTestId="wardrobe-reference-unresolved"
        [max]="most"
        [maxLength]="longest"
        [hasErrors]="hasErrors()"
        noun="Item"
        firstPlaceholder="Cloak of Night"
        [nextPlaceholder]="templateExample"
        removeTitle="Remove this item"
        chooseTitle="Browse the wardrobe and pick a garment or outfit"
        addLabel="Add item"
        [atMaxTitle]="'At most ' + most + ' items'"
        hintLead="a title or id"
        (changed)="changed.emit({ items: $event })"
        (choose)="choose.emit({ index: $event, highlightId: null })"
      >
        <ng-template #chip let-row>
          @let drawn = chipOf(row);
          <div class="space-y-1">
            <div class="flex items-center gap-2">
              <button
                type="button"
                class="flex flex-1 min-w-48 items-start gap-2 rounded border qt-border-default px-2 py-1 text-left hover:opacity-80"
                [attr.aria-label]="'Item ' + (row.index + 1) + ': ' + row.item.title + ' — choose another'"
                data-testid="wardrobe-reference-chip"
                (click)="choose.emit({ index: row.index, highlightId: row.item.id })"
              >
                <qt-item-thumbnail [fileId]="row.item.imageFileId" [size]="28" />
                <span class="min-w-0 flex-1 space-y-0.5">
                  <span class="block break-words text-sm qt-text">{{ row.item.title }}@if (drawn.outfit) {<span class="qt-text-secondary"> · outfit</span>}</span>
                  <span class="flex flex-wrap items-center gap-1">
                    @for (one of row.item.types; track one) {
                      <qt-slot-badge [slot]="one" />
                    }
                    <span class="qt-badge qt-badge-wardrobe-shared">{{ drawn.origin }}</span>
                    @if (drawn.reach) {
                      <span class="qt-text-xs qt-text-secondary">{{ drawn.reach }}</span>
                    }
                    @if (row.item.archivedAt) {
                      <span class="qt-badge qt-badge-secondary">archived</span>
                    }
                  </span>
                </span>
              </button>
              <button
                type="button"
                class="qt-button qt-button-ghost qt-button-sm"
                [attr.title]="(drawn.byId ? 'Referenced by id' : 'Referenced by title') + ' — click to switch. ' + formHint"
                [attr.aria-label]="drawn.byId ? 'Reference by title instead' : 'Reference by id instead'"
                (click)="setRef(row.index, drawn.byId ? row.item.title : row.item.id)"
              >{{ drawn.byId ? 'by id' : 'by title' }}</button>
              <ng-container [ngTemplateOutlet]="row.trash" />
            </div>
            @if (drawn.warning) {
              <p class="text-xs qt-text-secondary">⚠ {{ drawn.warning }}</p>
            }
          </div>
        </ng-template>
      </qt-reference-rows>
    }
  `,
})
export class WardrobeEffectFields {
  readonly gesture = input.required<DraftWardrobeGesture>();
  readonly hasErrors = input.required<boolean>();
  /** What the vantage can reach, nearest tier first, archived pieces included. */
  readonly pool = input.required<ContainerWardrobe>();
  readonly changed = output<Partial<DraftWardrobeGesture>>();
  /** Opens the picker for a row, with the piece it names lit. */
  readonly choose = output<{ index: number; highlightId: string | null }>();

  protected readonly bench = inject(WorkbenchDraft);
  protected readonly actions = WARDROBE_ACTIONS;
  protected readonly modes = WARDROBE_MODES;
  protected readonly most = MAX_WARDROBE_EFFECT_ITEMS;
  protected readonly longest = MAX_WARDROBE_ITEM_REF_LENGTH;
  protected readonly templateExample = '{{params.garment}}';
  protected readonly formHint = REFERENCE_FORM_HINT;
  protected readonly isTemplated = isTemplatedWearableRef;

  private readonly vantageName = computed(() => wardrobeVantageName(this.bench.vantage(), this.bench.destinations()));
  private readonly characterName = computed(() => (this.bench.vantage().kind === 'character' ? this.vantageName() : null));
  protected readonly unreachable = computed(() =>
    this.bench.vantage().kind === 'character'
      ? `not in ${this.vantageName() ?? 'this character'}’s reach`
      : `not in ${this.vantageName() ?? 'this wardrobe'}`,
  );

  /** The one rule the applier uses. */
  protected readonly resolve = computed(() => {
    const items = this.pool().items();
    const browsing = this.bench.vantage().kind !== 'none';
    return (ref: string): TierItem | undefined => (browsing ? resolveWearableRef(items, ref) : undefined);
  });

  /** The slot and the pieces must agree. */
  protected readonly coupled = computed(() => slotIsCoupled(this.gesture()));
  /** The pieces named, once every plain reference has been found: a templated one may yet cover any slot. */
  private readonly found = computed<TierItem[] | null>(() => {
    if (!this.coupled()) return null;
    const plain = this.gesture().items.filter((ref) => ref.trim() !== '' && !isTemplatedWearableRef(ref));
    const items = plain.map(this.resolve()).filter((item) => item !== undefined);
    return plain.length > 0 && items.length === plain.length ? items : null;
  });
  protected readonly slots = computed(() => {
    const found = this.found();
    const covered = new Set(found?.flatMap((item) => item.types));
    return WARDROBE_SLOT_TYPES.map((value) => ({
      value,
      label: `${WARDROBE_SLOT_META[value].label}${found && !covered.has(value) ? ' (not covered)' : ''}`,
    }));
  });
  protected readonly mismatches = computed(() => {
    const { slot } = this.gesture();
    if (!slot) return [];
    return (this.found() ?? [])
      .filter((item) => !item.types.includes(slot))
      .map((item) => `⚠ “${item.title}” covers ${formatSlotLabels(item.types)} — not ${WARDROBE_SLOT_META[slot].label}`);
  });

  /** What a chip says of its piece. */
  protected chipOf({ item, ref }: ReferenceChip<TierItem>) {
    const name = this.characterName();
    return {
      byId: ref.trim() === item.id,
      outfit: isComposite(item),
      origin: wardrobeOriginLabel(item.origin) ?? (name ? `${name}’s own` : 'Their own'),
      reach: wardrobeReachLabel(item.origin, name),
      warning: item.archivedAt && this.gesture().action === 'wear' ? archivedWearMessage(item.title) : null,
    };
  }

  protected setAction(select: HTMLSelectElement): void {
    this.changed.emit({ action: takenChoice(select, this.gesture().action) as WardrobeEffectAction });
  }

  protected setMode(select: HTMLSelectElement): void {
    this.changed.emit({ mode: takenChoice(select, this.gesture().mode) as WardrobeEffectMode });
  }

  protected setSlot(select: HTMLSelectElement): void {
    this.changed.emit({ slot: takenChoice(select, this.gesture().slot) as WardrobeItemType | '' });
  }

  protected setRef(index: number, value: string): void {
    this.changed.emit({ items: withRefAt(this.gesture().items, index, value) });
  }
}
