import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, ElementRef, TemplateRef, computed, inject, input, model, output, signal, viewChild } from '@angular/core';

import { buildMountFileRawUrl } from '@/lib/files/mount-file-url';
import type { DestinationMode } from '@/lib/folder-browser/destination';
import {
  canLinkBetween,
  capabilitiesOf,
  documentFileActions,
  mayLeave,
  documentFolderActions,
  documentPreviewKind,
  type BrowserAction,
  type BrowserStore,
  type StoreCapabilities,
} from '@/lib/folder-browser/document-actions';
import type { ItemFolderOps } from '@/lib/folder-browser/folder-ops';
import { OWN_TIER, pluralize, type FolderRowView } from '@/lib/folder-browser/view';
import type { ImageData } from '@/lib/library/pictures';
import { documentShareRequest } from '@/lib/library/preview-file';
import type { LibraryEntry, PhotoDetail } from '@/lib/library/source';
import { findStoredCopies } from '@/lib/library/stored-copies';
import { isPictureView, viewAllows, type LibraryActionId, type LibraryItemAction, type LibraryLayout, type LibraryView } from '@/lib/library/views';
import { viewWording } from '@/lib/library/wording';
import { folderName, isUnderFolder, joinFolder, parentFolder } from '@/lib/mount-index/item-folders';
import { apiErrorMessage } from '@/lib/query/fetcher';
import type { DocMountLinkLocation } from '@/lib/schemas/mount-index.types';
import { formatBytes } from '@/lib/utils/format-bytes';

import { DialogService } from '../../ui/dialog.service';
import { ShareService } from '../../ui/share';
import { ToastService } from '../../ui/toast.service';
import { WorkspaceService } from '../../workspace/workspace.service';
import { BROWSER_SLOTS, FolderBrowserShell } from '../item-browser/folder-browser-shell';
import { folderBrowserState, itemFolderHandlers } from '../item-browser/folder-browser-state';
import type { MenuEntryLike } from '../item-browser/item-action-menu';
import { DocumentDestinationDialog, injectStoreCatalogue, type DocumentDestination } from './document-destination-dialog';
import { DocumentDescriptionDialog, DocumentLinksDialog } from './document-file-dialogs';
import type { DocumentAction } from './document-item';
import { DocumentRow } from './document-row';
import { DocumentTile } from './document-tile';
import { DocumentDownload, DocumentViewerModal } from './document-viewer';
import { ImageDetailModal } from './image-detail-modal';
import { LayoutMemory } from './layout-memory';
import type { LibrarySourceState } from './library-source';
import { PhotoDetailModal } from './photo-detail-modal';
import { StoredFileDelete } from './stored-file-delete';

type Transfer =
  | { kind: 'files'; mode: DestinationMode; entries: LibraryEntry[] }
  | { kind: 'folder'; mode: 'move' | 'copy'; path: string };

const tierOf = () => OWN_TIER;

const PAST: Record<DestinationMode, string> = { move: 'moved', copy: 'copied', link: 'linked', save: 'saved' };

/** A browser's extra footer buttons, given the folder being browsed. */
export type FooterActions = TemplateRef<{ $implicit: string }>;


/**
 * One resolved source, browsed through its view. Drawn only by
 * `qt-library-browser`, which makes a new one for each store.
 */
@Component({
  selector: 'qt-library-listing',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ...BROWSER_SLOTS,
    DocumentDescriptionDialog,
    DocumentDestinationDialog,
    DocumentLinksDialog,
    DocumentRow,
    DocumentTile,
    DocumentViewerModal,
    FolderBrowserShell,
    ImageDetailModal,
    NgTemplateOutlet,
    PhotoDetailModal,
  ],
  host: { class: 'contents' },
  template: `
    <qt-folder-browser-shell
      [state]="state"
      [hasContainer]="true"
      [loading]="(!flat() && source().storeLoading()) || source().listingLoading()"
      testIdPrefix="documents"
      [rootLabel]="wording().root ?? store()?.name ?? 'Store'"
      countNoun="file"
      [text]="text()"
      [layout]="layout()"
      [folderHandlers]="folderHandlers"
      [folderEntries]="folderEntries"
      [manageFolders]="folderControls()"
      [scrollList]="scrollList()"
    >
      <ng-container qtBrowserFilters>
        <div class="flex flex-wrap items-center gap-3">
          <input
            #search
            type="search"
            class="qt-input qt-input-sm flex-1 min-w-[12rem]"
            [attr.aria-label]="searchLabel()"
            [placeholder]="wording().search"
            [value]="query()"
            (input)="query.set(search.value)"
          />
          <div role="group" aria-label="View" class="flex items-center gap-1">
            @for (choice of layouts; track choice.value) {
              <button
                type="button"
                class="qt-button-sm"
                [class]="layout() === choice.value ? 'qt-button-primary' : 'qt-button-secondary'"
                [attr.aria-pressed]="layout() === choice.value"
                [attr.data-testid]="'documents-layout-' + choice.value"
                (click)="setLayout(choice.value)"
              >{{ choice.label }}</button>
            }
          </div>
          <span class="qt-text-xs qt-text-secondary">{{ countLine() }}</span>
        </div>
      </ng-container>

      <ng-template [qtBrowserItem]="state" let-entry>
        @if (layout() === 'grid') {
          <qt-document-tile
            [entry]="entry"
            [actions]="actionsOf(entry)"
            [rename]="renameFile"
            [selectMode]="state.selectMode()"
            [selected]="state.selectedIds().has(entry.id)"
            [showFolder]="searching() || flat()"
            (acted)="onAction($event)"
            (toggled)="state.toggleSelected(entry)"
          />
        } @else {
          <qt-document-row
            [entry]="entry"
            [actions]="actionsOf(entry)"
            [rename]="renameFile"
            [selectMode]="state.selectMode()"
            [selected]="state.selectedIds().has(entry.id)"
            [showFolder]="searching() || flat()"
            (acted)="onAction($event)"
            (toggled)="state.toggleSelected(entry)"
          />
        }
      </ng-template>

      <ng-container qtBrowserSelectActions>
        @if (selectable().move) {
          <button type="button" class="qt-button-secondary qt-button-sm" [disabled]="noneSelected()" (click)="sendSelected('move')">Move…</button>
        }
        @if (selectable().copy) {
          <button type="button" class="qt-button-secondary qt-button-sm" [disabled]="noneSelected()" (click)="sendSelected('copy')">Copy…</button>
        }
        @if (selectable().delete) {
          <button type="button" class="qt-button-secondary qt-button-sm hover:qt-text-destructive" [disabled]="noneSelected()" (click)="deleteFiles(state.selectedItems())">Delete</button>
        }
      </ng-container>

      <ng-container qtBrowserFooter>
        @if (footerActions(); as actions) {
          <ng-container [ngTemplateOutlet]="actions" [ngTemplateOutletContext]="{ $implicit: state.currentFolder() }" />
        }
        @if (source().more(); as more) {
          @if (more.hasMore) {
            <button type="button" class="qt-button-secondary qt-button-sm" [disabled]="more.loading" (click)="source().loadMore()">{{ more.loading ? 'Loading more…' : more.failed ? 'Try again' : 'Load more' }}</button>
          }
        }
        @if (!flat() && caps().canWrite && allows('upload')) {
          <label class="qt-button-primary qt-button-sm cursor-pointer" [class.opacity-50]="uploading()">
            <input
              #picker
              type="file"
              multiple
              class="sr-only"
              aria-label="Upload files into this folder"
              [attr.accept]="view().imagesOnly ? 'image/*' : null"
              [disabled]="uploading()"
              (change)="upload(picker.files)"
            />
            {{ uploading() ? 'Uploading…' : 'Upload here' }}
          </label>
        }
      </ng-container>

      @if (viewing(); as entry) {
        <qt-document-viewer-modal [entry]="entry" (closed)="viewing.set(null)" />
      }
      @if (viewingPhoto(); as entry) {
        <!-- My Photos' roll-up keeps its own detail card (owner decision, 2026-12-12). -->
        <qt-photo-detail-modal
          [entry]="entry"
          [deletable]="actionsOf(entry).includes('delete')"
          [hasPrevious]="pictureIndex() > 0"
          [hasNext]="hasNextPicture()"
          (closed)="viewingPicture.set(null)"
          (deleteChosen)="deleteFiles([entry])"
          (previous)="stepPicture(-1)"
          (next)="stepPicture(1)"
        />
      } @else if (viewingImage(); as image) {
        <qt-image-detail-modal
          [image]="image"
          [hasPrevious]="pictureIndex() > 0"
          [hasNext]="hasNextPicture()"
          (closed)="viewingPicture.set(null)"
          (previous)="stepPicture(-1)"
          (next)="stepPicture(1)"
          (avatarSet)="onViewerAvatar()"
        />
      }
      @if (linksOf(); as asked) {
        <qt-document-links-dialog [storeId]="asked.storeId" [path]="asked.path" (closed)="linksOf.set(null)" (revealed)="revealLocation($event)" />
      }
      @if (describing(); as entry) {
        <qt-document-description-dialog [file]="entry" [save]="describe" (closed)="describing.set(null)" />
      }
      @if (sending(); as send) {
        <qt-document-destination-dialog
          [mode]="send.mode"
          [source]="send.source"
          [subject]="send.subject"
          [currentFolder]="send.folder"
          [working]="working()"
          (closed)="cancelTransfer()"
          (submitted)="submitTransfer($event)"
        />
      }
    </qt-folder-browser-shell>
  `,
})
export class LibraryListing {
  readonly view = input.required<LibraryView>();
  readonly source = input.required<LibrarySourceState>();
  /** What is typed in the search box. */
  readonly query = model.required<string>();
  readonly canOpenStores = input(false);
  readonly scrollList = input(false);
  readonly picking = input(false);
  readonly footerActions = input<FooterActions>();

  readonly storeOpened = output<string>();
  readonly picked = output<LibraryEntry>();
  readonly avatarChanged = output<void>();

  private readonly workspace = inject(WorkspaceService);
  private readonly toasts = inject(ToastService);
  private readonly dialogs = inject(DialogService);
  private readonly deletes = inject(StoredFileDelete);
  private readonly share = inject(ShareService);
  private readonly downloads = inject(DocumentDownload);
  private readonly memory = inject(LayoutMemory);
  private readonly catalogue = injectStoreCatalogue();

  private readonly picker = viewChild<ElementRef<HTMLInputElement>>('picker');

  protected readonly layouts: ReadonlyArray<{ value: LibraryLayout; label: string }> = [
    { value: 'list', label: 'List' },
    { value: 'grid', label: 'Pictures' },
  ];
  protected readonly layout = computed(() => this.memory.for(this.view().layoutKey)() ?? this.view().layout);

  protected readonly viewing = signal<LibraryEntry | null>(null);
  protected readonly viewingPicture = signal<LibraryEntry | null>(null);
  protected readonly linksOf = signal<{ storeId: string; path: string } | null>(null);
  protected readonly describing = signal<LibraryEntry | null>(null);
  protected readonly transfer = signal<Transfer | null>(null);
  protected readonly working = signal(false);
  protected readonly uploading = signal(false);

  protected readonly flat = computed(() => this.source().kind() === 'flat');
  protected readonly store = computed(() => this.source().store());
  protected readonly caps = computed(() => capabilitiesOf(this.store()));
  /** What may be done with the folders themselves, as the guard would let it. */
  protected readonly folderControls = computed(() => {
    const { canWrite, canCreateFolder, canMoveOut, canDelete } = this.caps();
    return this.flat() ? false : { make: canCreateFolder, rename: canWrite, remove: canDelete, select: canMoveOut || canDelete };
  });
  protected readonly wording = computed(() => viewWording(this.view()));
  protected readonly searchLabel = computed(() => this.wording().search.replace(/…$/, ''));
  protected readonly text = computed(() => ({
    noContainer: '',
    folderEmpty:
      this.wording().empty ||
      (this.caps().canWrite ? 'Nothing filed here yet. Upload something, or make a folder.' : 'Nothing filed here yet.'),
    noMatch: 'Nothing by that name.',
  }));
  private readonly serverSearch = computed(() => {
    const source = this.view().source;
    return source.kind === 'photo-albums' && !source.album;
  });

  private readonly entries = computed(() => {
    const entries = this.source().entries();
    return this.view().imagesOnly ? entries.filter((entry) => documentPreviewKind(entry) === 'image') : entries;
  });
  protected readonly searching = computed(() => this.query().trim() !== '');
  // A flat source keeps the order it was read in (newest first, or the search's relevance).
  private readonly sorted = computed(() =>
    this.flat()
      ? this.entries()
      : [...this.entries()].sort((a, b) => a.fileName.localeCompare(b.fileName, undefined, { sensitivity: 'base' })),
  );
  private readonly filtered = computed(() => {
    const query = this.query().trim().toLowerCase();
    if (!query || this.serverSearch()) return this.sorted();
    return this.sorted().filter((entry) => entry.relativePath.toLowerCase().includes(query));
  });
  protected readonly countLine = computed(() => {
    if (this.serverSearch()) {
      return `${pluralize(this.source().total(), 'picture')}${this.searching() ? ` for “${this.query().trim()}”` : ''}`;
    }
    const size = this.entries().reduce((sum, entry) => sum + entry.fileSizeBytes, 0);
    return `${pluralize(this.entries().length, 'file')} · ${formatBytes(size)}`;
  });

  protected readonly state = folderBrowserState<LibraryEntry>(() => ({
    containerKey: this.source().storeId() || this.view().id,
    items: this.sorted(),
    filtered: this.filtered(),
    tree: this.source().tree(),
    tierOf,
    characterView: false,
    showShared: false,
    searching: this.searching(),
  }));

  private readonly folderOps: ItemFolderOps = {
    create: (path) => this.source().ops().createFolder(this.toStorePath(path)),
    rename: (path, name) => this.source().ops().renameFolder(this.toStorePath(path), name),
    remove: async (path) => {
      const ops = this.source().ops();
      const gone = await this.deletes.requestFolder((opts) => ops.deleteFolder(this.toStorePath(path), opts), folderName(path));
      return gone === 'deleted' ? { movedItems: 0 } : null;
    },
  };
  protected readonly folderHandlers = itemFolderHandlers({
    state: this.state,
    ops: () => (this.store() && !this.flat() ? this.folderOps : null),
    // A pictures-only view lists some of a folder's files; the delete takes them all.
    itemsIn: (path) => this.source().entries().filter((entry) => isUnderFolder(entry.folder, path)).length,
    wording: {
      noun: 'file',
      rootPhrase: 'the top of the store',
      created: (name) => `Folder "${name}" made`,
      movedUp: (count) => `${count} removed`,
      deleteMessage: ({ name, count }) =>
        count > 0
          ? `Delete the folder "${name}" and the ${pluralize(count, 'file')} inside it? They go for good.`
          : `Remove the folder "${name}"?`,
    },
    confirm: (ask) => this.dialogs.confirm(ask),
    describeError: apiErrorMessage,
  });

  /** The ⋮ menu of every listed file, worked out once for a list. */
  private readonly actions = computed(() => new Map(this.entries().map((entry) => [entry.id, this.fileActions(entry)])));

  protected readonly noneSelected = computed(() => this.state.selectedItems().length === 0);
  /** What the select bar offers: a flat source's selection may span stores, and every one must allow it. */
  protected readonly selectable = computed(() => {
    const stores = this.flat() ? this.state.selectedItems().map((entry) => this.storeOf(entry)) : [this.store()];
    const all = (allowed: (caps: StoreCapabilities) => boolean) => stores.every((store) => allowed(capabilitiesOf(store)));
    const leave = this.state.selectedItems().every((entry) => mayLeave(this.storeOf(entry), entry));
    return {
      move: leave && all((caps) => caps.canMoveOut) && this.allows('move'),
      copy: all((caps) => caps.canMoveOut) && this.allows('copy'),
      delete: leave && all((caps) => caps.canDelete) && this.allows('delete'),
    };
  });

  /** What is being sent somewhere, as the destination dialog takes it. */
  protected readonly sending = computed(() => {
    const transfer = this.transfer();
    if (!transfer) return null;
    if (transfer.kind === 'folder') {
      const source = this.store();
      if (!source) return null;
      return { mode: transfer.mode, source, subject: `folder "${folderName(transfer.path)}"`, folder: this.source().listedFolder(parentFolder(transfer.path)) };
    }
    const [first] = transfer.entries;
    const source = first ? this.storeOf(first) : null;
    if (!source) return null;
    const together = transfer.entries.every(
      (entry) => entry.mountPointId === first.mountPointId && parentFolder(entry.relativePath) === parentFolder(first.relativePath),
    );
    return {
      mode: transfer.mode,
      source,
      subject: transfer.entries.length === 1 ? `"${first.fileName}"` : pluralize(transfer.entries.length, 'file'),
      folder: together ? parentFolder(first.relativePath) : null,
    };
  });

  /** The viewer pages through the pictures listed with the one opened. */
  private readonly pictures = computed(() => {
    const open = this.viewingPicture();
    if (!open) return [];
    return this.filtered().filter(
      (entry) => documentPreviewKind(entry) === 'image' && (this.searching() || this.flat() || entry.folder === open.folder),
    );
  });
  protected readonly pictureIndex = computed(() => {
    const open = this.viewingPicture();
    return open ? this.pictures().findIndex((entry) => entry.id === open.id) : -1;
  });
  protected readonly hasNextPicture = computed(() => this.pictureIndex() >= 0 && this.pictureIndex() < this.pictures().length - 1);
  protected readonly viewingPhoto = computed((): (LibraryEntry & { photo: PhotoDetail }) | null => {
    const entry = this.viewingPicture();
    return entry?.photo ? { ...entry, photo: entry.photo } : null;
  });
  protected readonly viewingImage = computed((): ImageData | null => {
    const entry = this.viewingPicture();
    if (!entry || entry.photo) return null;
    const url = buildMountFileRawUrl(entry.mountPointId, entry.relativePath);
    return {
      id: entry.id,
      linkId: entry.id,
      filename: entry.fileName,
      filepath: url,
      url,
      mimeType: entry.originalMimeType ?? 'image/webp',
      size: entry.fileSizeBytes,
      createdAt: entry.createdAt,
      tags: [],
      generationModeration: entry.moderation,
    };
  });

  protected allows(action: LibraryActionId): boolean {
    return viewAllows(this.view(), action);
  }

  protected setLayout(layout: LibraryLayout): void {
    this.memory.for(this.view().layoutKey).set(layout);
  }

  /** A path relative to the view's root, as the store knows it. */
  private toStorePath(path: string): string {
    return joinFolder(this.source().root(), path);
  }

  /** The store a file is in: the browsed store, or (a flat source) the file's own. */
  private storeOf(entry: LibraryEntry): BrowserStore | null {
    return this.flat() ? ((this.catalogue.data() ?? []).find((store) => store.id === entry.mountPointId) ?? null) : this.store();
  }

  protected actionsOf(entry: LibraryEntry): readonly LibraryItemAction[] {
    return this.actions().get(entry.id) ?? this.fileActions(entry);
  }

  /**
   * What a file's ⋮ menu offers: what its store allows (before the store's
   * record arrives, only what needs no capability), the picture views' own
   * actions, narrowed to what the view offers.
   */
  private fileActions(entry: LibraryEntry): LibraryItemAction[] {
    const canShare = this.share.canShareFile(entry.fileName, entry.originalMimeType);
    const from = this.storeOf(entry);
    // A flat source does not know how its file is kept; its store does.
    const file = this.flat() && from ? { ...entry, source: from.mountType === 'database' ? ('database' as const) : ('filesystem' as const) } : entry;
    const offered: BrowserAction[] = from
      ? documentFileActions(from, file, { linkTargets: (this.catalogue.data() ?? []).some((store) => canLinkBetween(from, store)), share: canShare })
      : canShare
        ? ['open', 'download', 'share']
        : ['open', 'download'];
    const extra: LibraryItemAction[] = [];
    if (this.source().characterId() && documentPreviewKind(entry) === 'image') extra.push('set-avatar');
    if (entry.roll && !entry.roll.inAlbum) extra.push('keep-in-album');
    const [open, ...rest] = offered;
    return [open, ...extra, ...rest].filter((action) => this.allows(action));
  }

  protected onAction({ action, entry }: DocumentAction): void {
    switch (action) {
      case 'open':
        if (this.picking()) this.picked.emit(entry);
        else if (isPictureView(this.view()) && documentPreviewKind(entry) === 'image') this.viewingPicture.set(entry);
        else this.viewing.set(entry);
        return;
      case 'set-avatar':
        void this.setAsAvatar(entry);
        return;
      case 'keep-in-album':
        void this.keepInAlbum(entry);
        return;
      case 'move':
      case 'copy':
      case 'link':
        this.transfer.set({ kind: 'files', mode: action, entries: [entry] });
        return;
      case 'show-links':
        this.linksOf.set({ storeId: entry.mountPointId, path: entry.relativePath });
        return;
      case 'unlink':
        void this.unlink(entry);
        return;
      case 'describe':
        this.describing.set(entry);
        return;
      case 'workbench':
        this.workspace.openTab('custom-tools', { mountPointId: entry.mountPointId, path: entry.relativePath });
        return;
      case 'download':
        void this.downloads.download(entry);
        return;
      case 'share':
        // No source element: the ⋮ menu has closed, so the sheet opens at the pointer.
        void this.share.shareFile(documentShareRequest(entry));
        return;
      case 'delete':
        void this.deleteFiles([entry]);
        return;
      default:
        return;
    }
  }

  protected readonly renameFile = async (entry: LibraryEntry, name: string): Promise<boolean> => {
    try {
      await this.source().opsFor(entry.mountPointId).renameFile(entry.relativePath, joinFolder(parentFolder(entry.relativePath), name));
      this.toasts.success(`Renamed to "${name}"`);
      return true;
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, 'The file would not be renamed'));
      return false;
    }
  };

  protected async deleteFiles(targets: LibraryEntry[]): Promise<void> {
    const [first] = targets;
    const shownIn = targets.length === 1 ? (first.roll?.usedInChatCount ?? 0) : 0;
    const body =
      targets.length === 1
        ? `Delete "${first.fileName}"? It goes for good, and links to it elsewhere will find nothing.${
            shownIn > 0 ? ` It is the avatar shown in ${pluralize(shownIn, 'conversation')}; the next sitting there is drawn afresh.` : ''
          }${first.roll?.inAlbum ? ' The copy kept in the photo album stays.' : ''}`
        : `Delete ${pluralize(targets.length, 'file')}? They go for good.`;
    const confirmed = await this.dialogs.confirm({
      body,
      confirmLabel: targets.length === 1 ? 'Delete file' : `Delete ${pluralize(targets.length, 'file')}`,
      tone: 'danger',
    });
    if (!confirmed) return;
    let done = 0;
    const touched = new Set<string>();
    for (const entry of targets) {
      try {
        // A file still in use comes back with its uses; this asks again, listing them.
        if ((await this.deletes.request(this.source().deleteUrl(entry), entry.fileName)) === 'deleted') {
          done++;
          touched.add(entry.mountPointId);
        }
      } catch (error) {
        this.toasts.error(`${entry.fileName}: ${apiErrorMessage(error, 'would not be deleted')}`);
      }
    }
    await this.source().settle(...touched);
    if (done > 0) {
      this.toasts.success(`${pluralize(done, 'file')} deleted`);
      if (targets.some((target) => target.id === this.viewingPicture()?.id)) this.viewingPicture.set(null);
    }
    this.state.setSelectMode(false);
  }

  private async setAsAvatar(entry: LibraryEntry): Promise<void> {
    try {
      await this.source().setAvatar(entry);
      this.toasts.success('Avatar updated!');
      this.avatarChanged.emit();
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, 'The avatar could not be set'));
    }
  }

  private async keepInAlbum(entry: LibraryEntry): Promise<void> {
    try {
      const { alreadyInAlbum } = await this.source().keepInAlbum(entry);
      this.toasts.success(alreadyInAlbum ? 'Already in the album' : 'Kept in the photo album');
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, 'The picture could not be kept in the album'));
    }
  }

  private async unlink(entry: LibraryEntry): Promise<void> {
    try {
      await this.source().opsFor(entry.mountPointId).unlinkFile(entry.relativePath);
      this.toasts.success(`"${entry.fileName}" goes its own way now`);
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, 'The file would not be unlinked'));
    }
  }

  protected readonly describe = async (description: string): Promise<boolean> => {
    const entry = this.describing();
    if (!entry) return false;
    try {
      await this.source().opsFor(entry.mountPointId).describeFile(entry.relativePath, description);
      this.toasts.success('Description saved');
      return true;
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, 'The description would not be saved'));
      return false;
    }
  };

  protected sendSelected(mode: 'move' | 'copy'): void {
    this.transfer.set({ kind: 'files', mode, entries: this.state.selectedItems() });
  }

  protected cancelTransfer(): void {
    if (!this.working()) this.transfer.set(null);
  }

  protected async submitTransfer(destination: DocumentDestination): Promise<void> {
    const transfer = this.transfer();
    if (!transfer) return;
    this.working.set(true);
    try {
      if (transfer.kind === 'folder') await this.sendFolder(transfer.path, transfer.mode, destination);
      else await this.sendFiles(transfer.entries, transfer.mode, destination);
    } finally {
      this.working.set(false);
    }
  }

  private async sendFolder(path: string, mode: 'move' | 'copy', destination: DocumentDestination): Promise<void> {
    const name = folderName(path);
    const ops = this.source().ops();
    try {
      const from = this.toStorePath(path);
      const to = { mountPointId: destination.mountPointId, path: joinFolder(destination.folder, name) };
      let leftOut: string[] = [];
      if (mode === 'move') await ops.moveFolder(from, to);
      else leftOut = (await ops.copyFolder(from, to)).leftOut ?? [];
      this.toasts.success(`Folder "${name}" ${PAST[mode]}`);
      if (leftOut.length > 0) {
        const named = leftOut.slice(0, 3).join(', ');
        const more = leftOut.length > 3 ? ` and ${leftOut.length - 3} more` : '';
        this.toasts.info(`Left behind, for this store keeps no account of them: ${named}${more}`);
      }
      this.transfer.set(null);
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, `The folder would not be ${PAST[mode]}`));
    }
  }

  private async sendFiles(entries: readonly LibraryEntry[], mode: DestinationMode, destination: DocumentDestination): Promise<void> {
    let done = 0;
    for (const entry of entries) {
      const ops = this.source().opsFor(entry.mountPointId);
      const send = mode === 'move' ? ops.moveFile : mode === 'copy' ? ops.copyFile : ops.linkFile;
      try {
        await send(entry.relativePath, { mountPointId: destination.mountPointId, path: joinFolder(destination.folder, entry.fileName) });
        done++;
      } catch (error) {
        this.toasts.error(`${entry.fileName}: ${apiErrorMessage(error, `would not be ${PAST[mode]}`)}`);
      }
    }
    if (done > 0) {
      this.toasts.success(`${pluralize(done, 'file')} ${PAST[mode]}`);
      this.transfer.set(null);
      this.state.setSelectMode(false);
    }
  }

  protected async upload(files: FileList | null): Promise<void> {
    if (!files || files.length === 0) return;
    const storeId = this.source().storeId();
    const ops = this.source().ops();
    const folder = this.state.currentFolder();
    this.uploading.set(true);
    let done = 0;
    try {
      for (const file of Array.from(files)) {
        try {
          // The same bytes already in this store are not filed twice (#659):
          // say where they are instead. A copy in another store does not stop
          // the upload; the two share the stored bytes.
          const here = storeId ? (await findStoredCopies(file)).find((copy) => copy.mountPointId === storeId) : undefined;
          if (here) {
            this.toasts.info(`${file.name} is already in this store, at ${here.relativePath}`);
            continue;
          }
          await ops.uploadFile(this.toStorePath(joinFolder(folder, file.name)), file);
          done++;
        } catch (error) {
          this.toasts.error(`${file.name}: ${apiErrorMessage(error, 'would not upload')}`);
        }
      }
      if (done > 0) this.toasts.success(`${pluralize(done, 'file')} filed`);
    } finally {
      this.uploading.set(false);
      const picker = this.picker()?.nativeElement;
      if (picker) picker.value = '';
    }
  }

  protected revealLocation(location: DocMountLinkLocation): void {
    const inStore = !this.flat() && location.mountPointId === this.source().storeId();
    const folder = inStore ? this.source().folderInView(parentFolder(location.relativePath)) : null;
    if (folder !== null) {
      this.state.navigate(OWN_TIER, folder);
    } else if (this.canOpenStores()) {
      this.storeOpened.emit(location.mountPointId);
    } else {
      this.toasts.success(`It lives in ${location.mountPointName}, at ${location.relativePath}`);
    }
  }

  /** The ⋮ entries a folder has beyond Rename and Delete. */
  protected readonly folderEntries = (row: FolderRowView): readonly MenuEntryLike[] => {
    const store = this.store();
    if (!store || this.flat()) return [];
    const allowed = documentFolderActions(store).filter((action) => this.allows(action));
    return [
      allowed.includes('move') && {
        key: 'move',
        label: 'Move to…',
        onSelect: () => this.transfer.set({ kind: 'folder', mode: 'move', path: row.path }),
      },
      allowed.includes('copy') && {
        key: 'copy',
        label: 'Copy to…',
        onSelect: () => this.transfer.set({ kind: 'folder', mode: 'copy', path: row.path }),
      },
    ];
  };

  protected stepPicture(by: 1 | -1): void {
    const next = this.pictures()[this.pictureIndex() + by];
    if (next) this.viewingPicture.set(next);
  }

  protected onViewerAvatar(): void {
    void this.source().settle(this.viewingPicture()?.mountPointId);
    this.avatarChanged.emit();
  }
}
