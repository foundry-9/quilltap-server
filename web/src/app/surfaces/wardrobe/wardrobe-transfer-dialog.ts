import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { injectMutation } from '@tanstack/angular-query';

import { getErrorMessage } from '@/lib/error-utils';
import { fetchJson } from '@/lib/fetch-helpers';
import { isComposite, type WardrobeItem } from '@/lib/schemas/wardrobe.types';
import { defaultComponentMode, type ComponentMode } from '@/lib/ui/wardrobe/component-mode';
import {
  GENERAL_CONTAINER,
  GENERAL_WARDROBE_NAME,
  decodeWardrobeContainer,
  encodeWardrobeContainer,
  type WardrobeContainer,
} from '@/lib/wardrobe/wardrobe-container';

import { Modal, ModalFooter } from '../../ui/modal';
import { ToastService } from '../../ui/toast.service';
import { injectContainerCatalogue } from '../item-browser/container-catalogue';
import { ContainerSelect } from '../item-browser/container-select';
import { ItemTransferFooter } from '../item-browser/item-transfer-dialog';
import { WardrobeComponentModeFieldset } from './component-mode-fieldset';

const GENERAL_KEY = encodeWardrobeContainer(GENERAL_CONTAINER);

/** A container as the transfer route takes one: a scope, and an id where it has one. */
const named = ({ scope, id }: WardrobeContainer) => ({ scope, ...(id ? { id } : {}) });

/**
 * Move or copy one wardrobe item to another wardrobe: the port of
 * `WardrobeTransferDialog` (`components/wardrobe/WardrobeTransferDialog.tsx`).
 * A move keeps the item's id; a copy is a new item. An outfit asks what
 * becomes of its components, all or nothing. The item's own wardrobe is left
 * out of the destinations, and General is the first choice.
 */
@Component({
  selector: 'qt-wardrobe-transfer-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ContainerSelect, ItemTransferFooter, Modal, ModalFooter, WardrobeComponentModeFieldset],
  host: { class: 'contents' },
  template: `
    <qt-modal
      [title]="mode() === 'move' ? 'Move wardrobe item' : 'Copy wardrobe item'"
      maxWidth="lg"
      [dirty]="false"
      [closeOnClickOutside]="!working()"
      [closeOnEscape]="!working()"
      (closed)="closed.emit()"
    >
      <div class="space-y-3">
        <p class="text-sm">{{ mode() === 'move' ? 'Move' : 'Copy' }} <span class="font-medium">"{{ item().title }}"</span> to:</p>

        @if (catalogue().loading) {
          <p class="text-sm qt-text-secondary">Loading destinations…</p>
        } @else {
          <div>
            <label for="wardrobe-transfer-destination" class="text-sm qt-text-secondary">Destination</label>
            <qt-container-select
              selectId="wardrobe-transfer-destination"
              selectClass="qt-select w-full mt-1"
              [value]="destination()"
              [catalogue]="catalogue()"
              [generalName]="generalName"
              placeholder="Choose a wardrobe"
              [exclude]="excluded()"
              [disabled]="working()"
              (chosen)="chosen.set($event)"
            />
          </div>
        }

        @if (composite()) {
          <qt-wardrobe-component-mode-fieldset
            [mode]="mode()"
            [value]="components()"
            [legend]="legend()"
            destination="wardrobe"
            name="wardrobe-transfer-components"
            [disabled]="working()"
            (changed)="components.set($event)"
          />
        }

        <p class="qt-text-xs qt-text-secondary">
          Copy creates a new item ID in the destination. Move keeps the item ID and removes it from its current location.
        </p>
      </div>
      <ng-container qtModalFooter>
        <qt-item-transfer-footer
          [mode]="mode()"
          [working]="working()"
          [submitLabel]="mode() === 'move' ? 'Move item' : 'Copy item'"
          [submitDisabled]="catalogue().loading || !selection()"
          (cancelled)="closed.emit()"
          (submitted)="submit()"
        />
      </ng-container>
    </qt-modal>
  `,
})
export class WardrobeTransferDialog {
  readonly mode = input.required<'move' | 'copy'>();
  readonly item = input.required<WardrobeItem>();
  /** A character's view: the server looks through what they can reach for the item. */
  readonly sourceCharacterId = input<string | null>(null);
  readonly sourceProjectId = input<string | null>(null);
  /** The item's home, when it is known: the server takes it straight from there. */
  readonly source = input<WardrobeContainer | null>(null);
  /** The wardrobe the item is known to live in, hidden from the destinations. */
  readonly excludeDestination = input<WardrobeContainer | null>(null);

  readonly closed = output<void>();
  readonly transferred = output<void>();

  private readonly toasts = inject(ToastService);
  protected readonly catalogue = injectContainerCatalogue();
  protected readonly generalName = GENERAL_WARDROBE_NAME;

  protected readonly excluded = computed(() => {
    const home = this.excludeDestination();
    return home ? [encodeWardrobeContainer(home)] : [];
  });
  protected readonly chosen = signal<string | null>(null);
  // General is the natural first choice, unless the item already lives there.
  protected readonly destination = computed(
    () => this.chosen() ?? (this.excluded().includes(GENERAL_KEY) ? '' : GENERAL_KEY),
  );
  protected readonly selection = computed(() => decodeWardrobeContainer(this.destination()));

  protected readonly composite = computed(() => isComposite(this.item()));
  protected readonly components = linkedSignal<ComponentMode>(() => defaultComponentMode(this.mode()));
  protected readonly legend = computed(() => {
    const count = this.item().componentItemIds.length;
    return `This outfit bundles ${count} ${count === 1 ? 'component' : 'components'}`;
  });

  private readonly transfer = injectMutation(() => ({
    mutationFn: async (destination: WardrobeContainer) => {
      const mode = this.mode();
      const characterId = this.sourceCharacterId();
      const source = this.source();
      const body = {
        itemId: this.item().id,
        ...(characterId ? { sourceCharacterId: characterId } : {}),
        sourceProjectId: this.sourceProjectId(),
        ...(source ? { source: named(source) } : {}),
        ...(this.composite() ? { components: this.components() } : {}),
        destination: named(destination),
      };
      const result = await fetchJson(`/api/v1/wardrobe?action=${mode === 'move' ? 'move-to-tier' : 'copy-to-tier'}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!result.ok) throw new Error(result.error || `Failed to ${mode} wardrobe item`);
    },
    onSuccess: () => {
      this.toasts.success(this.mode() === 'move' ? `Moved "${this.item().title}"` : `Copied "${this.item().title}"`);
      this.transferred.emit();
    },
    onError: (error: Error) => this.toasts.error(getErrorMessage(error)),
  }));
  protected readonly working = this.transfer.isPending;

  protected submit(): void {
    const destination = this.selection();
    if (destination) this.transfer.mutate(destination);
  }
}
