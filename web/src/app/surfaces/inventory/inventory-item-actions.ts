/**
 * The Inventory browser's row actions and the overlays they open: the editor,
 * the folder picker, the cross-tier transfer and the instantiate picker, plus
 * three warnings:
 *
 *   - **Detach**: "This object will stop following *Magic bow*…";
 *   - **Delete an archetype in use**: the count and the holders, with
 *     *Detach all and delete*, or, when an archived character holds one, the
 *     list of them and no way through;
 *   - **Equip over the cap**: which object and which cap.
 *
 * Every confirmation goes through `requestConfirmation` / `requestAlert`, so
 * the dialog that hosts the browser can keep itself open while one is up.
 */

import { computed, inject, signal } from '@angular/core';

import { containerOfOrigin, type InventoryContainer } from '@/lib/inventory/container';
import { archivedHolderNames, describeInventoryRefusal } from '@/lib/inventory/refusal';
import { InventoryRequestError } from '@/lib/inventory/request';
import { inventoryLabel } from '@/lib/inventory/display';
import type { ResolvedInventoryItem } from '@/lib/schemas/inventory.types';
import type { ConfirmFn } from '@/lib/ui/confirm';

import { ToastService } from '../../ui/toast.service';
import { itemOverlays } from '../item-browser/item-overlays';
import { injectInventoryMutations } from './inventory-data';

export { describeInventoryRefusal } from '@/lib/inventory/refusal';

/** What a create makes. */
export type InventoryCreateMode = 'item' | 'kit' | 'archetype';

export type InventoryEditorState =
  | { kind: 'create'; mode: InventoryCreateMode; folder: string }
  | { kind: 'edit'; item: ResolvedInventoryItem };

export type InstantiateRequest =
  | { archetype: ResolvedInventoryItem; destination?: undefined }
  | { destination: { container: InventoryContainer; folder: string }; archetype?: undefined };

export interface InventoryItemActionsOptions {
  /** The tier being browsed. */
  container: () => InventoryContainer | null;
  requestConfirmation: ConfirmFn;
  requestAlert: (message: string, buttons?: string[]) => Promise<string | undefined>;
}

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;

/** Call it in an injection context. */
export function inventoryItemActions({ container, requestConfirmation, requestAlert }: InventoryItemActionsOptions) {
  const toasts = inject(ToastService);
  const mutations = injectInventoryMutations();
  const instantiateFor = signal<InstantiateRequest | null>(null);
  const overlays = itemOverlays<ResolvedInventoryItem, InventoryEditorState>(computed(() => instantiateFor() !== null));

  /** The tier an object lives in (a borrowed one is addressed at its own tier). */
  const addressOf = (item: ResolvedInventoryItem): InventoryContainer =>
    containerOfOrigin(item.origin, container() ?? { scope: 'general', id: null });

  const detach = async (item: ResolvedInventoryItem): Promise<void> => {
    const confirmed = await requestConfirmation({
      body: `This object will stop following "${item.parentName ?? 'its archetype'}". Its current values are kept; later edits to the archetype will not reach it.`,
      confirmLabel: 'Detach',
    });
    if (!confirmed) return;
    try {
      await mutations.detach(addressOf(item), item.id);
      toasts.success(`"${inventoryLabel(item)}" now stands on its own`);
    } catch (error) {
      toasts.error(describeInventoryRefusal(error, 'The object would not detach'));
    }
  };

  /** The archetype has instances: say who holds them, and offer to detach them all. */
  const removeInUse = async (
    item: ResolvedInventoryItem,
    at: InventoryContainer,
    refusal: InventoryRequestError,
  ): Promise<void> => {
    const label = inventoryLabel(item);
    const count = Number(refusal.details['dependents'] ?? 0);
    const holders = ((refusal.details['holders'] as { ownerName?: string | null }[] | undefined) ?? [])
      .map((holder) => holder.ownerName ?? 'somewhere')
      .join(', ');
    const confirmed = await requestConfirmation({
      body: `${plural(count, 'object')} ${count === 1 ? 'derives' : 'derive'} from "${label}" (held by ${holders}). Detach them all — each keeps its current values and stands on its own — and delete the archetype?`,
      confirmLabel: 'Detach all and delete',
      tone: 'danger',
    });
    if (!confirmed) return;
    try {
      await mutations.remove(at, item.id, true);
      toasts.success(`"${label}" is gone; ${plural(count, 'object')} now stand on their own`);
    } catch (error) {
      if (error instanceof InventoryRequestError && error.code === 'ARCHIVED_DEPENDENTS') {
        await requestAlert(
          `"${label}" cannot be deleted while archived characters hold instances of it: ${archivedHolderNames(error)}.`,
          ['Understood'],
        );
        return;
      }
      toasts.error(describeInventoryRefusal(error, 'The archetype would not be deleted'));
    }
  };

  const remove = async (item: ResolvedInventoryItem): Promise<void> => {
    const at = addressOf(item);
    const label = inventoryLabel(item);
    const confirmed = await requestConfirmation({
      body: `Delete "${label}"? Its pictures go with it, and it cannot be undone.`,
      confirmLabel: 'Delete object',
      tone: 'danger',
    });
    if (!confirmed) return;
    try {
      await mutations.remove(at, item.id);
      toasts.success(`"${label}" is gone from the table`);
    } catch (error) {
      if (error instanceof InventoryRequestError && error.code === 'ARCHIVED_DEPENDENTS') {
        await requestAlert(
          `"${label}" cannot be deleted while archived characters hold instances of it: ${archivedHolderNames(error)}. Their vaults are sealed; restore them first.`,
          ['Understood'],
        );
      } else if (error instanceof InventoryRequestError && error.code === 'ARCHETYPE_IN_USE') {
        await removeInUse(item, at, error);
      } else {
        toasts.error(describeInventoryRefusal(error, 'The object would not be deleted'));
      }
    }
  };

  /** Star or unstar one object (a kit or an archetype too): starred objects lead every list. */
  const toggleStarred = async (item: ResolvedInventoryItem): Promise<void> => {
    try {
      await mutations.update(addressOf(item), item.id, { starred: !item.starred });
    } catch (error) {
      toasts.error(describeInventoryRefusal(error, 'The star would not stick'));
    }
  };

  const toggleArchived = async (item: ResolvedInventoryItem): Promise<void> => {
    try {
      await mutations.update(addressOf(item), item.id, { archived: !item.archivedAt });
      toasts.success(
        item.archivedAt ? `"${inventoryLabel(item)}" is back on the shelf` : `"${inventoryLabel(item)}" is put away`,
      );
    } catch (error) {
      toasts.error(describeInventoryRefusal(error, 'The object would not change'));
    }
  };

  const duplicate = async (item: ResolvedInventoryItem): Promise<void> => {
    try {
      const copy = await mutations.duplicate(addressOf(item), item.id);
      toasts.success(`"${inventoryLabel(copy)}" is laid beside the original`);
    } catch (error) {
      toasts.error(describeInventoryRefusal(error, 'The object would not be duplicated'));
    }
  };

  return {
    ...overlays,
    mutations,
    addressOf,
    requestConfirmation,
    requestAlert,
    openCreate: (mode: InventoryCreateMode, folder = '') => overlays.openEditorWith({ kind: 'create', mode, folder }),
    openEditor: (item: ResolvedInventoryItem) => overlays.openEditorWith({ kind: 'edit', item }),
    instantiateFor: instantiateFor.asReadonly(),
    openInstantiateArchetype: (archetype: ResolvedInventoryItem) => instantiateFor.set({ archetype }),
    openInstantiateInto: (destination: InventoryContainer, folder: string) =>
      instantiateFor.set({ destination: { container: destination, folder } }),
    closeInstantiate: () => instantiateFor.set(null),
    detach,
    remove,
    toggleArchived,
    toggleStarred,
    duplicate,
  };
}

export type InventoryItemActions = ReturnType<typeof inventoryItemActions>;
