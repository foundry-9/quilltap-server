/**
 * The Disguises browser's row actions and the overlays they open: the editor,
 * the folder picker, the cross-shelf transfer, a row's portrait full screen
 * and *Copy from a Character…*, plus archive, duplicate and delete. Every
 * confirmation goes through `requestConfirmation`, so the dialog that hosts
 * the browser can keep itself open while one is up. The port of
 * `components/disguises/hooks/useDisguiseActions.ts`.
 *
 * Deleting a disguise deletes the letters waiting for it, so the confirmation
 * counts them first.
 */

import { inject, signal } from '@angular/core';

import { GENERAL_DISGUISE_CONTAINER, containerOfDisguiseOrigin, type DisguiseContainer } from '@/lib/disguises/container';
import type { DisguiseWithOrigin } from '@/lib/schemas/disguise.types';
import type { ConfirmFn } from '@/lib/ui/confirm';
import { fetchHeldMail } from '@/lib/ui/disguises/held-mail';
import { deleteDisguiseMessage, describeDisguiseRefusal } from '@/lib/ui/disguises/refusal';

import { ToastService } from '../../ui/toast.service';
import { itemOverlays } from '../item-browser/item-overlays';
import { injectDisguiseMutations } from './disguises-data';

export type DisguiseEditorState =
  | { kind: 'create'; folder: string }
  | { kind: 'edit'; disguise: DisguiseWithOrigin };

export interface DisguiseActionsOptions {
  /** The shelf being browsed. */
  container: () => DisguiseContainer | null;
  requestConfirmation: ConfirmFn;
}

/** Call it in an injection context. */
export function disguiseActions({ container, requestConfirmation }: DisguiseActionsOptions) {
  const toasts = inject(ToastService);
  const mutations = injectDisguiseMutations();
  /** *Copy from a Character…*, open on the folder the copy will be filed in. */
  const copyFromCharacter = signal<{ folder: string } | null>(null);
  const overlays = itemOverlays<DisguiseWithOrigin, DisguiseEditorState>(() => copyFromCharacter() !== null);

  /** The shelf a disguise lives on. */
  const addressOf = (disguise: DisguiseWithOrigin): DisguiseContainer =>
    containerOfDisguiseOrigin(disguise.origin, container() ?? GENERAL_DISGUISE_CONTAINER);

  const remove = async (disguise: DisguiseWithOrigin): Promise<void> => {
    const shelf = addressOf(disguise);
    try {
      // Count the waiting letters; a failed count still lets the operator decide.
      const waiting = await fetchHeldMail(shelf, disguise.id).then(
        (letters) => letters.length,
        () => null,
      );
      const confirmed = await requestConfirmation({
        body: deleteDisguiseMessage(disguise.name, waiting),
        confirmLabel: 'Delete disguise',
        tone: 'danger',
      });
      if (!confirmed) return;
      await mutations.remove(shelf, disguise.id);
      toasts.success(`"${disguise.name}" has gone up the chimney`);
    } catch (error) {
      toasts.error(describeDisguiseRefusal(error, 'The disguise would not be deleted'));
    }
  };

  const toggleArchived = async (disguise: DisguiseWithOrigin): Promise<void> => {
    try {
      await mutations.update(addressOf(disguise), disguise.id, { archived: !disguise.archivedAt });
      toasts.success(disguise.archivedAt ? `"${disguise.name}" is back on the shelf` : `"${disguise.name}" is packed away`);
    } catch (error) {
      toasts.error(describeDisguiseRefusal(error, 'The disguise would not change'));
    }
  };

  const duplicate = async (disguise: DisguiseWithOrigin): Promise<void> => {
    try {
      const copy = await mutations.duplicate(addressOf(disguise), disguise.id);
      toasts.success(`"${copy.name}" hangs beside the original`);
    } catch (error) {
      toasts.error(describeDisguiseRefusal(error, 'The disguise would not be duplicated'));
    }
  };

  return {
    ...overlays,
    mutations,
    addressOf,
    requestConfirmation,
    /** Open a row's current portrait full screen. */
    openImage: (disguise: DisguiseWithOrigin) => {
      if (disguise.imageFileId) overlays.openImageView({ item: disguise, container: addressOf(disguise) });
    },
    openCreate: (folder = '') => overlays.openEditorWith({ kind: 'create', folder }),
    openEditor: (disguise: DisguiseWithOrigin) => overlays.openEditorWith({ kind: 'edit', disguise }),
    copyFromCharacter: copyFromCharacter.asReadonly(),
    openCopyFromCharacter: (folder = '') => copyFromCharacter.set({ folder }),
    closeCopyFromCharacter: () => copyFromCharacter.set(null),
    /** A copy was made: close the picker and open the new disguise in the editor. */
    openCopied: (disguise: DisguiseWithOrigin) => {
      copyFromCharacter.set(null);
      overlays.openEditorWith({ kind: 'edit', disguise });
    },
    remove,
    toggleArchived,
    duplicate,
  };
}

export type DisguiseActions = ReturnType<typeof disguiseActions>;
