// `lib/download-utils.ts` reads the Electron shell's bridge
// (`window.quilltap`), whose type is a global declaration.
/// <reference path="../../../../../types/quilltap-bridge.d.ts" />

import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';

import { ATLAS_PICKER_WORDING, filterAtlasEntries } from '@/lib/atlas/browse';
import { encodeAtlasContainer, type AtlasContainer } from '@/lib/atlas/container';
import { folderCrumb } from '@/lib/atlas/folders';
import { describeAtlasRefusal } from '@/lib/atlas/refusal';
import { triggerDownload } from '@/lib/download-utils';
import { canManageInTier } from '@/lib/folder-browser/item-tier';
import { OWN_TIER } from '@/lib/folder-browser/view';
import { apiErrorMessage } from '@/lib/query/fetcher';
import type { AtlasEntryWithOrigin } from '@/lib/schemas/atlas.types';

import { ToastService } from '../../ui/toast.service';
import { BROWSER_SLOTS, FolderBrowserShell, type BrowserFolderFiling, type BrowserToggles } from '../item-browser/folder-browser-shell';
import { folderBrowserState, itemFolderHandlers } from '../item-browser/folder-browser-state';
import { ItemFolderPickerDialog } from '../item-browser/item-folder-picker-dialog';
import { fetchAtlasLorebookExport, injectAtlasFolders, injectCardLorebook } from './atlas-data';
import type { AtlasEntryActions } from './atlas-entry-actions';
import { AtlasEntryRow, type AtlasRowActions } from './atlas-entry-row';

/**
 * The Atlas browser: one tier's entries as a small file manager, on the
 * shared browser pieces. A search box that looks everywhere (names, aliases
 * and graphic prompts), *Show archived*, the breadcrumb and folder rows,
 * select mode with *Move / Copy to folder…*, the rows, and the footer that
 * makes, drafts, imports and exports. The port of `AtlasBrowser`
 * (`components/atlas/AtlasBrowser.tsx`).
 *
 * Folders are the operator's filing (an entry's folder is its path under
 * `Atlas/`); they never change who is told what.
 */
@Component({
  selector: 'qt-atlas-browser',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AtlasEntryRow, FolderBrowserShell, ItemFolderPickerDialog, ...BROWSER_SLOTS],
  host: { class: 'contents' },
  template: `
    <qt-folder-browser-shell
      [state]="state"
      [hasContainer]="container() !== null"
      [loading]="loading()"
      testIdPrefix="atlas"
      rootLabel="Atlas"
      countNoun="entry"
      [scrollList]="scrollList()"
      [folderHandlers]="folderHandlers"
      [text]="text"
      [toggles]="toggles()"
      [folderFiling]="filing"
    >
      <ng-container qtBrowserFilters>
        <input
          type="search"
          [value]="search()"
          (input)="search.set($any($event.target).value)"
          placeholder="Search the atlas…"
          class="qt-input qt-input-sm"
          aria-label="Search the atlas by name, alias or look"
        />
      </ng-container>

      <ng-template [qtBrowserItem]="state" let-entry>
        <qt-atlas-entry-row
          [entry]="entry"
          [manageable]="canManage(entry)"
          [actions]="rowActions"
          [selection]="rowSelection().get(entry.id)"
          [folderCrumb]="searching() && entry.folder ? crumb(entry.folder) : null"
        />
      </ng-template>

      <ng-container qtBrowserFooter>
        <div class="flex flex-wrap items-center gap-2">
          <button
            type="button"
            class="qt-button-primary qt-button-sm"
            [disabled]="!container()"
            (click)="actions().openCreate(createFolder())"
          >+ New Entry</button>
          <button
            type="button"
            class="qt-button-secondary qt-button-sm"
            [disabled]="!container()"
            (click)="actions().openLoreWizard(createFolder())"
          >New Entry from Lore…</button>
          <button
            type="button"
            class="qt-button-secondary qt-button-sm"
            [disabled]="!container()"
            (click)="actions().openLorebookImport({ kind: 'file' }, createFolder())"
          >Import Lorebook…</button>
          <button
            type="button"
            class="qt-button-secondary qt-button-sm"
            [disabled]="!container() || exporting()"
            (click)="exportLorebook()"
            [attr.title]="createFolder() ? 'Export this folder as a SillyTavern World Info file' : 'Export this atlas as a SillyTavern World Info file'"
          >Export Lorebook</button>
          @if (cardLorebook(); as card) {
            <button
              type="button"
              class="qt-button-secondary qt-button-sm"
              (click)="actions().openLorebookImport(card, createFolder())"
            >Bring In the Card&rsquo;s Lorebook ({{ card.summary.toFile }})</button>
          }
        </div>
      </ng-container>

      @if (actions().folderPicker(); as picker) {
        <qt-item-folder-picker-dialog
          kind="atlas"
          [mode]="picker.mode"
          [items]="picker.items"
          [container]="actions().addressOf(picker.items[0])"
          [wording]="pickerWording"
          [file]="file"
          (filed)="state.setSelectMode(false)"
          (closed)="actions().closeFolderPicker()"
        />
      }
    </qt-folder-browser-shell>
  `,
})
export class AtlasBrowser {
  readonly container = input.required<AtlasContainer | null>();
  readonly entries = input.required<readonly AtlasEntryWithOrigin[]>();
  readonly loading = input.required<boolean>();
  readonly actions = input.required<AtlasEntryActions>();
  readonly showArchived = input.required<boolean>();
  /** Cap the list's height (the dialog) instead of letting it grow (a card). */
  readonly scrollList = input(true);

  readonly showArchivedChanged = output<boolean>();

  private readonly toasts = inject(ToastService);

  protected readonly text = {
    noContainer: 'Select an atlas to browse.',
    folderEmpty: 'Terra incognita — nothing charted here yet.',
    noMatch: 'Nothing in the atlas answers to that.',
  };
  protected readonly pickerWording = ATLAS_PICKER_WORDING;
  protected readonly crumb = folderCrumb;

  protected readonly search = signal('');
  protected readonly searching = computed(() => this.search().trim().length > 0);

  // A character's tier lists only the character's own entries (the Atlas has
  // no merged view), so every row is managed here; the question is kept so the
  // rows read as the other browsers' do.
  protected readonly canManage = (entry: AtlasEntryWithOrigin): boolean => canManageInTier(this.container(), entry);

  private readonly tree = injectAtlasFolders(() => this.container());
  private readonly filtered = computed(() => filterAtlasEntries(this.entries(), this.search()));

  protected readonly state = folderBrowserState<AtlasEntryWithOrigin>(() => {
    const container = this.container();
    return {
      containerKey: container ? encodeAtlasContainer(container) : '',
      items: this.entries(),
      filtered: this.filtered(),
      tree: this.tree.folders(),
      tierOf: () => OWN_TIER,
      characterView: false,
      showShared: false,
      searching: this.searching(),
    };
  });

  protected readonly folderHandlers = itemFolderHandlers({
    state: this.state,
    ops: () => {
      const container = this.container();
      const { mutations } = this.actions();
      return container
        ? {
            create: (path) => mutations.createFolder(container, path),
            rename: (path, name) => mutations.renameFolder(container, path, name),
            remove: (path) => mutations.deleteFolder(container, path),
          }
        : null;
    },
    wording: {
      noun: 'entry',
      rootPhrase: 'the front of the atlas',
      created: (name) => `The folder "${name}" is bound into the atlas`,
      movedUp: (count) => `Folder removed; ${count} moved up`,
    },
    confirm: (options) => this.actions().requestConfirmation(options),
    describeError: describeAtlasRefusal,
  });

  protected readonly toggles = computed<BrowserToggles>(() => ({
    archived: { checked: this.showArchived(), onChange: (next) => this.showArchivedChanged.emit(next) },
  }));

  protected readonly filing: BrowserFolderFiling<AtlasEntryWithOrigin> = {
    open: (entries, mode) => this.actions().openFolderPicker(entries, mode),
  };

  protected readonly rowActions: AtlasRowActions = {
    edit: (entry) => this.actions().openEditor(entry),
    duplicate: (entry) => void this.actions().duplicate(entry),
    moveToFolder: (entry) => this.actions().openFolderPicker([entry], 'move'),
    copyToFolder: (entry) => this.actions().openFolderPicker([entry], 'copy'),
    transfer: (entry, mode) => this.actions().openTransfer(entry, mode),
    toggleArchived: (entry) => void this.actions().toggleArchived(entry),
    remove: (entry) => void this.actions().remove(entry),
    openImage: (entry) => this.actions().openImage(entry),
  };

  /** Each row's checkbox, by entry id; empty outside select mode. */
  protected readonly rowSelection = computed(() => {
    const rows = new Map<string, { selected: boolean; toggle: (entry: AtlasEntryWithOrigin) => void }>();
    if (!this.state.selectMode()) return rows;
    const selected = this.state.selectedIds();
    for (const entry of this.entries()) {
      rows.set(entry.id, { selected: selected.has(entry.id), toggle: this.state.toggleSelected });
    }
    return rows;
  });

  /** Where a new entry is filed: the folder being browsed. */
  protected readonly createFolder = computed(() => (this.state.inOwnTier() ? this.state.currentFolder() : ''));

  private readonly characterId = computed(() => {
    const container = this.container();
    return container?.scope === 'character' ? container.id : null;
  });
  private readonly summary = injectCardLorebook(() => this.characterId());
  /** The lorebook a character's imported card carried, while some of it is not yet filed. */
  protected readonly cardLorebook = computed(() => {
    const characterId = this.characterId();
    const summary = this.summary();
    return characterId && summary && summary.toFile > 0 ? { kind: 'card' as const, characterId, summary } : null;
  });

  protected readonly exporting = signal(false);

  protected async exportLorebook(): Promise<void> {
    const container = this.container();
    if (!container) return;
    this.exporting.set(true);
    try {
      const { fileName, lorebook, count } = await fetchAtlasLorebookExport(container, this.createFolder());
      await triggerDownload(new Blob([JSON.stringify(lorebook, null, 2)], { type: 'application/json' }), fileName);
      this.toasts.success(`${count} ${count === 1 ? 'entry' : 'entries'} bound up as a SillyTavern lorebook`);
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, 'The atlas would not be exported'));
    } finally {
      this.exporting.set(false);
    }
  }

  /** File what the picker was opened for. */
  protected readonly file = (folder: string) => {
    const actions = this.actions();
    const picker = actions.folderPicker();
    if (!picker) return Promise.resolve([]);
    return actions.mutations.fileItems(
      picker.mode,
      actions.addressOf(picker.items[0]),
      picker.items.map((entry) => entry.id),
      folder,
    );
  };
}
