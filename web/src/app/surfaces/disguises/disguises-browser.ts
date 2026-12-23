import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';

import { encodeDisguiseContainer, type DisguiseContainer } from '@/lib/disguises/container';
import { folderCrumb } from '@/lib/disguises/folders';
import { canManageInTier } from '@/lib/folder-browser/item-tier';
import { OWN_TIER } from '@/lib/folder-browser/view';
import type { DisguiseWithOrigin } from '@/lib/schemas/disguise.types';
import { DISGUISE_PICKER_WORDING, filterDisguises } from '@/lib/ui/disguises/browse';
import { describeDisguiseRefusal } from '@/lib/ui/disguises/refusal';

import { BROWSER_SLOTS, FolderBrowserShell, type BrowserFolderFiling, type BrowserToggles } from '../item-browser/folder-browser-shell';
import { folderBrowserState, itemFolderHandlers } from '../item-browser/folder-browser-state';
import { ItemFolderPickerDialog } from '../item-browser/item-folder-picker-dialog';
import type { DisguiseActions } from './disguise-actions';
import { DisguiseRow, type DisguiseRowActions } from './disguise-row';
import { injectDisguiseFolders } from './disguises-data';

/**
 * The Disguises browser: one shelf's disguises as a small file manager, on
 * the shared browser pieces. A search box over names, aliases and identities,
 * *Show archived*, the breadcrumb and folder rows, select mode with *Move /
 * Copy to folder…*, and the rows. The port of `DisguisesBrowser`
 * (`components/disguises/DisguisesBrowser.tsx`).
 *
 * Folders are the operator's filing (a disguise's folder is its path under
 * `Disguises/`); they never change who may wear what.
 */
@Component({
  selector: 'qt-disguises-browser',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DisguiseRow, FolderBrowserShell, ItemFolderPickerDialog, ...BROWSER_SLOTS],
  host: { class: 'contents' },
  template: `
    <qt-folder-browser-shell
      [state]="state"
      [hasContainer]="container() !== null"
      [loading]="loading()"
      testIdPrefix="disguises"
      rootLabel="Disguises"
      countNoun="disguise"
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
          placeholder="Search the disguises…"
          class="qt-input qt-input-sm"
          aria-label="Search the disguises by name, alias or identity"
        />
      </ng-container>

      <ng-template [qtBrowserItem]="state" let-disguise>
        <qt-disguise-row
          [disguise]="disguise"
          [manageable]="canManage(disguise)"
          [actions]="rowActions"
          [selection]="rowSelection().get(disguise.id)"
          [folderCrumb]="searching() && disguise.folder ? crumb(disguise.folder) : null"
        />
      </ng-template>

      <ng-container qtBrowserFooter>
        <div class="flex flex-wrap items-center gap-2">
          <button
            type="button"
            class="qt-button-primary qt-button-sm"
            [disabled]="!container()"
            (click)="actions().openCreate(createFolder())"
          >+ New Disguise</button>
          <button
            type="button"
            class="qt-button-secondary qt-button-sm"
            [disabled]="!container()"
            (click)="actions().openCopyFromCharacter(createFolder())"
          >Copy from a Character…</button>
        </div>
      </ng-container>

      @if (actions().folderPicker(); as picker) {
        <qt-item-folder-picker-dialog
          kind="disguises"
          [mode]="picker.mode"
          [items]="picker.items"
          [container]="actions().addressOf(picker.items[0])"
          [wording]="pickerWording"
          [file]="file"
          (filed)="state.setSelectMode(false)"
          (closed)="actions().closeFolderPicker()"
        />
      }
    </qt-folder-browser-shell>`,
})
export class DisguisesBrowser {
  readonly container = input.required<DisguiseContainer | null>();
  readonly disguises = input.required<readonly DisguiseWithOrigin[]>();
  readonly loading = input.required<boolean>();
  readonly actions = input.required<DisguiseActions>();
  readonly showArchived = input.required<boolean>();
  /** Cap the list's height (the dialog) instead of letting it grow (a card). */
  readonly scrollList = input(true);

  readonly showArchivedChanged = output<boolean>();

  protected readonly text = {
    noContainer: 'Select a shelf to browse.',
    folderEmpty: 'Not so much as a false moustache on this shelf yet.',
    noMatch: 'No disguise answers to that.',
  };
  protected readonly pickerWording = DISGUISE_PICKER_WORDING;
  protected readonly crumb = folderCrumb;

  protected readonly search = signal('');
  protected readonly searching = computed(() => this.search().trim().length > 0);

  // A character's shelf lists only the character's own disguises (the library
  // has no merged view), so every row is managed here; the question is kept so
  // the rows read as the other browsers' do.
  protected readonly canManage = (disguise: DisguiseWithOrigin): boolean => canManageInTier(this.container(), disguise);

  private readonly tree = injectDisguiseFolders(() => this.container());
  private readonly filtered = computed(() => filterDisguises(this.disguises(), this.search()));

  protected readonly state = folderBrowserState<DisguiseWithOrigin>(() => {
    const container = this.container();
    return {
      containerKey: container ? encodeDisguiseContainer(container) : '',
      items: this.disguises(),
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
      noun: 'disguise',
      rootPhrase: 'the front of the shelf',
      created: (name) => `The folder "${name}" is hung on the shelf`,
      movedUp: (count) => `Folder removed; ${count} moved up`,
    },
    confirm: (options) => this.actions().requestConfirmation(options),
    describeError: describeDisguiseRefusal,
  });

  protected readonly toggles = computed<BrowserToggles>(() => ({
    archived: { checked: this.showArchived(), onChange: (next) => this.showArchivedChanged.emit(next) },
  }));

  protected readonly filing: BrowserFolderFiling<DisguiseWithOrigin> = {
    open: (disguises, mode) => this.actions().openFolderPicker(disguises, mode),
  };

  protected readonly rowActions: DisguiseRowActions = {
    edit: (disguise) => this.actions().openEditor(disguise),
    duplicate: (disguise) => void this.actions().duplicate(disguise),
    moveToFolder: (disguise) => this.actions().openFolderPicker([disguise], 'move'),
    copyToFolder: (disguise) => this.actions().openFolderPicker([disguise], 'copy'),
    transfer: (disguise, mode) => this.actions().openTransfer(disguise, mode),
    toggleArchived: (disguise) => void this.actions().toggleArchived(disguise),
    remove: (disguise) => void this.actions().remove(disguise),
    openImage: (disguise) => this.actions().openImage(disguise),
  };

  /** Each row's checkbox, by disguise id; empty outside select mode. */
  protected readonly rowSelection = computed(() => {
    const rows = new Map<string, { selected: boolean; toggle: (disguise: DisguiseWithOrigin) => void }>();
    if (!this.state.selectMode()) return rows;
    const selected = this.state.selectedIds();
    for (const disguise of this.disguises()) {
      rows.set(disguise.id, { selected: selected.has(disguise.id), toggle: this.state.toggleSelected });
    }
    return rows;
  });

  /** Where a new disguise is filed: the folder being browsed. */
  protected readonly createFolder = computed(() => (this.state.inOwnTier() ? this.state.currentFolder() : ''));

  /** File what the picker was opened for. */
  protected readonly file = (folder: string) => {
    const actions = this.actions();
    const picker = actions.folderPicker();
    if (!picker) return Promise.resolve([]);
    return actions.mutations.fileItems(
      picker.mode,
      actions.addressOf(picker.items[0]),
      picker.items.map((disguise) => disguise.id),
      folder,
    );
  };
}
