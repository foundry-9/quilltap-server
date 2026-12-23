import {
  ChangeDetectionStrategy,
  Component,
  Directive,
  computed,
  contentChild,
  inject,
  input,
  output,
  signal,
} from '@angular/core';

import {
  filedMessage,
  filingFailure,
  filingSubject,
  sharedFolder,
  type FileableItem,
  type ItemFolderPickerWording,
} from '@/lib/folder-browser/item-filing';
import type { ItemKind } from '@/lib/folder-browser/item-kind';

import { ToastService } from '../../ui/toast.service';
import { DestinationPickerDialog } from './destination-picker-dialog';
import { injectItemFolderMutations, injectItemFolders, type ItemContainer } from './item-folders';

export type { FileableItem, ItemFolderPickerWording } from '@/lib/folder-browser/item-filing';

/** Marks one more question the kind asks under the list (the wardrobe's outfit components). */
@Directive({ selector: '[qtFilingChoice]' })
export class FilingChoice {}

/**
 * "Move to folder…" / "Copy to folder…" for a tiered item browser: pick where
 * in the items' own tier to file them (or copies of them), file them, and say
 * where they went. The port of `ItemFolderPickerDialog`
 * (`components/item-browser/ItemFolderPickerDialog.tsx`).
 *
 * The folders are read and made for `kind`; the filing call is `file`, and
 * the words the kind's `wording`. A kind with one more question draws it as
 * content marked `qtFilingChoice` and keeps the answer itself, reading it in
 * `file`; `working` tells it when to hold still (`#picker`,
 * `picker.working()`). Filing never changes what anyone can wear or carry.
 */
@Component({
  selector: 'qt-item-folder-picker-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DestinationPickerDialog],
  host: { class: 'contents' },
  template: `
    <qt-destination-picker-dialog
      [mode]="mode()"
      [subject]="subject()"
      [folders]="tree.folders()"
      [loading]="tree.loading()"
      [rootLabel]="wording().rootLabel"
      [createFolder]="createFolder"
      [creating]="folders.pending()"
      [currentFolder]="currentFolder()"
      [working]="working()"
      [note]="mode() === 'copy' ? wording().copyNote : wording().moveNote"
      (closed)="closed.emit()"
      (submitted)="submit($event)"
    >
      @if (choice()) {
        <div class="mt-3"><ng-content select="[qtFilingChoice]" /></div>
      }
    </qt-destination-picker-dialog>
  `,
})
export class ItemFolderPickerDialog {
  readonly kind = input.required<ItemKind>();
  readonly mode = input.required<'move' | 'copy'>();
  readonly items = input.required<readonly FileableItem[]>();
  /** The tier the items live in: the only one whose folders are offered. */
  readonly container = input.required<ItemContainer>();
  /** File the items; resolves with the filed rows (their folder names the toast). */
  readonly file = input.required<(folder: string) => Promise<ReadonlyArray<{ folder?: string | null }>>>();
  readonly wording = input.required<ItemFolderPickerWording>();

  readonly closed = output<void>();
  /** After a successful filing, before the picker closes (leave select mode). */
  readonly filed = output<void>();

  private readonly toasts = inject(ToastService);
  protected readonly tree = injectItemFolders(this.kind, this.container);
  protected readonly folders = injectItemFolderMutations(this.kind);
  protected readonly choice = contentChild(FilingChoice);

  private readonly busy = signal(false);
  /** The filing is on its way. */
  readonly working = this.busy.asReadonly();

  protected readonly subject = computed(() => filingSubject(this.items(), this.wording().noun));
  protected readonly currentFolder = computed(() => sharedFolder(this.items()));
  protected readonly createFolder = (path: string) => this.folders.createFolder(this.container(), path);

  protected async submit(folder: string): Promise<void> {
    const mode = this.mode();
    const items = this.items();
    const wording = this.wording();
    this.busy.set(true);
    try {
      const filed = await this.file()(folder);
      this.toasts.success(filedMessage(mode, items, folder, filed, wording));
      this.filed.emit();
      this.closed.emit();
    } catch (error) {
      this.toasts.error(wording.describeError(error, filingFailure(mode, wording)));
    } finally {
      this.busy.set(false);
    }
  }
}
