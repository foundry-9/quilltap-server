/**
 * The Atlas browser's row actions and the overlays they open: the editor, the
 * folder picker, the cross-tier transfer, a row's picture full screen, the
 * lore wizard and the lorebook import, plus archive, duplicate and delete.
 * Every confirmation goes through `requestConfirmation`, so the dialog that
 * hosts the browser can keep itself open while one is up. The port of
 * `components/atlas/hooks/useAtlasEntryActions.ts`.
 */

import { inject, signal } from '@angular/core';

import { GENERAL_ATLAS_CONTAINER, containerOfAtlasOrigin, type AtlasContainer } from '@/lib/atlas/container';
import type { AtlasLoreDraft } from '@/lib/atlas/lore-draft/request-schema';
import type { AtlasLorebookImportSource } from '@/lib/atlas/lorebook-words';
import { describeAtlasRefusal } from '@/lib/atlas/refusal';
import type { AtlasEntryWithOrigin } from '@/lib/schemas/atlas.types';
import type { ConfirmFn } from '@/lib/ui/confirm';

import { ToastService } from '../../ui/toast.service';
import { itemOverlays } from '../item-browser/item-overlays';
import { injectAtlasMutations } from './atlas-data';

export type AtlasEditorState =
  /** `draft`: a new entry prefilled from the lore wizard. */
  | { kind: 'create'; folder: string; draft?: AtlasLoreDraft }
  | { kind: 'edit'; entry: AtlasEntryWithOrigin };

export interface AtlasEntryActionsOptions {
  /** The tier being browsed. */
  container: () => AtlasContainer | null;
  requestConfirmation: ConfirmFn;
}

/** Call it in an injection context. */
export function atlasEntryActions({ container, requestConfirmation }: AtlasEntryActionsOptions) {
  const toasts = inject(ToastService);
  const mutations = injectAtlasMutations();
  /** The lore wizard, open on the folder a drafted entry will be filed in. */
  const loreWizard = signal<{ folder: string } | null>(null);
  /** The lorebook import, open on the folder being browsed. */
  const lorebookImport = signal<{ source: AtlasLorebookImportSource; folder: string } | null>(null);
  const overlays = itemOverlays<AtlasEntryWithOrigin, AtlasEditorState>(
    () => loreWizard() !== null || lorebookImport() !== null,
  );

  /** The tier an entry lives in. */
  const addressOf = (entry: AtlasEntryWithOrigin): AtlasContainer =>
    containerOfAtlasOrigin(entry.origin, container() ?? GENERAL_ATLAS_CONTAINER);

  const remove = async (entry: AtlasEntryWithOrigin): Promise<void> => {
    try {
      const confirmed = await requestConfirmation({
        body: `Strike "${entry.name}" from the Atlas? Its pictures go with it, and nobody will be told of it again.`,
        confirmLabel: 'Delete entry',
        tone: 'danger',
      });
      if (!confirmed) return;
      await mutations.remove(addressOf(entry), entry.id);
      toasts.success(`"${entry.name}" has been struck from the Atlas`);
    } catch (error) {
      toasts.error(describeAtlasRefusal(error, 'The entry would not be deleted'));
    }
  };

  const toggleArchived = async (entry: AtlasEntryWithOrigin): Promise<void> => {
    try {
      await mutations.update(addressOf(entry), entry.id, { archived: !entry.archivedAt });
      toasts.success(entry.archivedAt ? `"${entry.name}" is back on the map` : `"${entry.name}" is folded away`);
    } catch (error) {
      toasts.error(describeAtlasRefusal(error, 'The entry would not change'));
    }
  };

  const duplicate = async (entry: AtlasEntryWithOrigin): Promise<void> => {
    try {
      const copy = await mutations.duplicate(addressOf(entry), entry.id);
      toasts.success(`"${copy.name}" is inked beside the original`);
    } catch (error) {
      toasts.error(describeAtlasRefusal(error, 'The entry would not be duplicated'));
    }
  };

  return {
    ...overlays,
    mutations,
    addressOf,
    requestConfirmation,
    /** Open a row's current picture full screen. */
    openImage: (entry: AtlasEntryWithOrigin) => {
      if (entry.imageFileId) overlays.openImageView({ item: entry, container: addressOf(entry) });
    },
    openCreate: (folder = '') => overlays.openEditorWith({ kind: 'create', folder }),
    openEditor: (entry: AtlasEntryWithOrigin) => overlays.openEditorWith({ kind: 'edit', entry }),
    loreWizard: loreWizard.asReadonly(),
    openLoreWizard: (folder = '') => loreWizard.set({ folder }),
    closeLoreWizard: () => loreWizard.set(null),
    /** The wizard's draft goes to the editor in create mode; the wizard closes. */
    openCreateFromDraft: (draft: AtlasLoreDraft) => {
      const folder = loreWizard()?.folder ?? '';
      loreWizard.set(null);
      overlays.openEditorWith({ kind: 'create', folder, draft });
    },
    lorebookImport: lorebookImport.asReadonly(),
    openLorebookImport: (source: AtlasLorebookImportSource, folder = '') => lorebookImport.set({ source, folder }),
    closeLorebookImport: () => lorebookImport.set(null),
    remove,
    toggleArchived,
    duplicate,
  };
}

export type AtlasEntryActions = ReturnType<typeof atlasEntryActions>;
