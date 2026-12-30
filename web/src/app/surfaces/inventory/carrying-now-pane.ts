import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import { starredFirst } from '@/lib/mount-index/item-rules';
import type { CarriedEntry } from '@/lib/inventory/browse';
import { inventoryDisplayName } from '@/lib/inventory/display';
import type { ResolvedInventoryItem } from '@/lib/schemas/inventory.types';

import { Modal, ModalFooter } from '../../ui/modal';
import { InventoryGlyph, InventoryPicture } from './inventory-glyph';
import { StarMark } from '../item-browser/star-mark';

/**
 * *Carrying now*: what one cast member carries in this chat, beside the
 * Inventory browser when the dialog is opened from a chat. Each object with its
 * glyph and an Unequip button, the kits within reach with their all / some /
 * none state (Equip / Unequip the whole kit), *Take up…* (a picker over
 * everything the character can reach, pictures shown) and *Reset to defaults*.
 */
@Component({
  selector: 'qt-carrying-now-pane',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [InventoryGlyph, InventoryPicture, Modal, ModalFooter, StarMark],
  host: { class: 'contents' },
  template: `
    <section class="flex flex-col min-h-0 gap-2" data-testid="inventory-carrying-now">
      <div class="flex items-center justify-between gap-2">
        <h3 class="text-sm qt-text">Carrying now · {{ characterName() }} in this chat</h3>
        <div class="flex items-center gap-1">
          <button type="button" class="qt-button-secondary qt-button-sm" (click)="pickingChanged.emit(true)" [disabled]="busy()">Take up…</button>
          <button type="button" class="qt-button-ghost qt-button-sm" (click)="resetChosen.emit()" [disabled]="busy()">Reset to defaults</button>
        </div>
      </div>
      @if (carried().equipped.length === 0) {
        <p class="qt-text-xs qt-text-secondary px-1">Empty-handed. Equip something from the list, or take it up here.</p>
      } @else {
        <ul class="space-y-1" aria-label="Carried objects">
          @for (item of carried().equipped; track item.id) {
            <li class="qt-card py-1.5 px-2 flex items-center gap-2">
              <qt-inventory-glyph [item]="item" size="sm" />
              <span class="flex-1 min-w-0 text-sm truncate">{{ nameOf(item) }}</span>
              @if (!item.description) {
                <span class="qt-text-xs qt-text-secondary" title="No description: the model is told nothing about it">silent</span>
              }
              <button type="button" class="qt-button-ghost qt-button-sm" [disabled]="busy()" (click)="unequipChosen.emit([item.id])">Unequip</button>
            </li>
          }
        </ul>
      }
      @if (kits().length > 0) {
        <div class="space-y-1">
          <h4 class="qt-text-xs qt-text-secondary px-1">Kits</h4>
          <ul class="space-y-1" aria-label="Kits">
            @for (row of kits(); track row.kit.id) {
              <li class="qt-card py-1.5 px-2 flex items-center gap-2">
                <qt-inventory-glyph [item]="row.kit" size="sm" />
                <span class="flex-1 min-w-0 text-sm truncate">{{ nameOf(row.kit) }}</span>
                <span class="qt-badge qt-badge-info">{{ row.state }}</span>
                @if (row.state !== 'all') {
                  <button type="button" class="qt-button-secondary qt-button-sm" [disabled]="busy()" (click)="equipChosen.emit([row.kit.id])">Equip</button>
                }
                @if (row.state !== 'none') {
                  <button type="button" class="qt-button-ghost qt-button-sm" [disabled]="busy()" (click)="unequipChosen.emit([row.kit.id])">Unequip</button>
                }
              </li>
            }
          </ul>
        </div>
      }
      @if (picking()) {
        <qt-modal
          [title]="'Take up — ' + characterName()"
          maxWidth="lg"
          [showCloseButton]="true"
          (closed)="pickingChanged.emit(false)"
        >
          @if (choices().length === 0) {
            <p class="text-sm qt-text-secondary">Nothing within reach that is not already carried.</p>
          } @else {
            <ul role="listbox" aria-label="Objects within reach" class="space-y-1 max-h-[55cqh] overflow-y-auto">
              @for (item of choices(); track item.id) {
                <li>
                  <button
                    type="button"
                    role="option"
                    aria-selected="false"
                    class="w-full flex items-center gap-2 px-2 py-1 rounded text-left hover:qt-bg-muted"
                    (click)="takeUp(item)"
                  >
                    <qt-inventory-picture [item]="item" />
                    <qt-star-mark [starred]="item.starred" />
                    <span class="flex-1 min-w-0">
                      <span class="block text-sm qt-text truncate">{{ nameOf(item) }}</span>
                      @if (item.description) {
                        <span class="block qt-text-xs qt-text-secondary truncate">{{ item.description }}</span>
                      }
                    </span>
                  </button>
                </li>
              }
            </ul>
          }
          <ng-container qtModalFooter>
            <div class="flex items-center justify-end w-full">
              <button type="button" class="qt-button-secondary qt-button-sm" (click)="pickingChanged.emit(false)">Cancel</button>
            </div>
          </ng-container>
        </qt-modal>
      }
    </section>
  `,
})
export class CarryingNowPane {
  readonly characterName = input.required<string>();
  readonly carried = input.required<CarriedEntry>();
  /** Everything the character can reach (for kits' names and the picker). */
  readonly pool = input.required<readonly ResolvedInventoryItem[]>();
  readonly busy = input.required<boolean>();
  /** The *Take up…* picker is open. The dialog holds it, so its own Escape and click-outside stand down while it is. */
  readonly picking = input.required<boolean>();

  readonly equipChosen = output<string[]>();
  readonly unequipChosen = output<string[]>();
  readonly resetChosen = output<void>();
  readonly pickingChanged = output<boolean>();

  protected readonly nameOf = inventoryDisplayName;
  protected readonly kits = computed(() => {
    const byId = new Map(this.pool().map((item) => [item.id, item]));
    return Object.entries(this.carried().kits).flatMap(([id, state]) => {
      const kit = byId.get(id);
      return kit ? [{ kit, state }] : [];
    });
  });
  protected readonly choices = computed(() => {
    const carried = new Set(this.carried().equipped.map((item) => item.id));
    return starredFirst(
      this.pool().filter((item) => !item.isArchetype && !item.archivedAt && item.kind !== 'kit' && !carried.has(item.id)),
    );
  });

  protected takeUp(item: ResolvedInventoryItem): void {
    this.pickingChanged.emit(false);
    this.equipChosen.emit([item.id]);
  }
}
