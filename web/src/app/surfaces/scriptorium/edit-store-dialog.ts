import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import { storeIsFrozen, storeOutOfSight } from '@/lib/mount-index/capabilities';
import { storeChanges, type DocumentStore, type DocumentStoreForm, type UpdateDocumentStoreData } from '@/lib/library/document-stores';

import { draftOf } from '../../data/draft';
import { Modal, ModalTitle } from '../../ui/modal';
import { DirectoryPicker } from './directory-picker';

let nextId = 0;

/** What the dialog edits of a store. */
function formOf(store: DocumentStore): DocumentStoreForm & { enabled: boolean } {
  return {
    name: store.name,
    mountType: store.mountType || 'filesystem',
    storeType: store.storeType || 'documents',
    basePath: store.basePath || '',
    includePatterns: store.includePatterns.join(', '),
    excludePatterns: store.excludePatterns.join(', '),
    enabled: store.enabled ?? true,
  };
}

/**
 * Edits a document store. Mount it with `@if` for the store being edited. What
 * is emitted is only what changed (#169).
 *
 * A folder-backed store may be relabelled between Filesystem and Obsidian.
 * Whether the documents live in a folder or in the database is not a setting:
 * Convert and Deconvert move them, and the server refuses a change made here.
 */
@Component({
  selector: 'qt-edit-store-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DirectoryPicker, Modal, ModalTitle],
  host: { class: 'contents' },
  template: `
    <qt-modal
      dialogClass="p-6"
      bodyClass="overflow-y-auto"
      [headerless]="true"
      [dirty]="form.dirty()"
      (closed)="closed.emit()"
    >
      <qt-modal-title titleClass="qt-dialog-title mb-4">Edit Document Store</qt-modal-title>
      <form (submit)="submit($event)">
        <div class="mb-4">
          <label [attr.for]="id + '-name'" class="qt-label mb-2 block">Name</label>
          <input
            #name
            [id]="id + '-name'"
            type="text"
            name="name"
            required
            maxlength="200"
            class="qt-input"
            [value]="form.value().name"
            (input)="edit({ name: name.value })"
          />
          @if (formerly(); as names) {
            <p class="mt-1 qt-text-xs qt-text-secondary">
              Formerly {{ names }}. Addresses written under an old name still find their way here, until some other store takes that name for its own.
            </p>
          }
        </div>

        <div class="mb-4">
          <label [attr.for]="id + '-contents'" class="qt-label mb-2 block">Contents</label>
          <select #contents [id]="id + '-contents'" class="qt-input" (change)="edit({ storeType: $any(contents.value) })">
            <option value="documents" [selected]="form.value().storeType === 'documents'">Documents — general notes, references, research</option>
            <option value="character" [selected]="form.value().storeType === 'character'">Character — character sheets and related material</option>
          </select>
        </div>

        @if (!inDatabase()) {
          <div class="mb-4">
            <span class="qt-label mb-2 block">Path</span>
            <qt-directory-picker [value]="form.value().basePath" (valueChange)="edit({ basePath: $event })" required placeholder="/path/to/documents" />
            <p class="mt-1 text-xs qt-text-secondary">Absolute filesystem path to the document directory</p>
          </div>
        }

        <div class="mb-4">
          <span class="qt-label mb-2 block">Type</span>
          @if (inDatabase()) {
            <p class="qt-text-xs qt-text-secondary">
              Database-backed. This store keeps its documents within Quilltap&apos;s own ledgers, and so has no
              path and no patterns.
              @if (store().mayDeconvert) {
                To set them down in a folder instead, close this dialog and use Deconvert.
              } @else if (store().mayDeconvert === false) {
                There they must stay, for those who depend upon this store look for it nowhere else.
              }
            </p>
          } @else {
            <div class="flex flex-col gap-2">
              @for (choice of kinds; track choice.value) {
                <label class="flex items-center gap-2 cursor-pointer">
                  <input
                    type="radio"
                    name="mountType"
                    class="qt-radio"
                    [value]="choice.value"
                    [checked]="form.value().mountType === choice.value"
                    (change)="edit({ mountType: choice.value })"
                  />
                  <span class="qt-body">{{ choice.label }}</span>
                </label>
              }
            </div>
            <p class="mt-2 qt-text-xs qt-text-secondary">
              To gather these documents into Quilltap&apos;s own ledgers, close this dialog and use Convert.
            </p>
          }
        </div>

        <div class="mb-4">
          <label class="flex items-center gap-2 cursor-pointer">
            <input
              #switch
              type="checkbox"
              class="qt-checkbox"
              [checked]="!form.value().enabled"
              [disabled]="cannotFreeze()"
              [attr.aria-describedby]="id + '-frozen'"
              (change)="edit({ enabled: !switch.checked })"
            />
            <span class="qt-label">Frozen</span>
          </label>
          <p [id]="id + '-frozen'" class="mt-1 text-xs qt-text-secondary">
            @if (cannotFreeze()) {
              This store is one of the house&apos;s own. Quilltap keeps its records in it daily, and it cannot be frozen.
            } @else if (outOfSight()) {
              The folder of this store has not been scanned here yet, and so nothing in it can be read while the store stays frozen.
              Look over the path above; untick Frozen, and a scan will set out at once.
            } @else {
              A frozen store is kept exactly as it stands. It may still be read and searched, by you and by your characters, but
              nothing is put in, altered, removed or scanned until the thaw.
            }
          </p>
        </div>

        @if (!inDatabase()) {
          <div class="mb-4">
            <label [attr.for]="id + '-include'" class="qt-label mb-2 block">Include Patterns</label>
            <input
              #include
              [id]="id + '-include'"
              type="text"
              name="includePatterns"
              class="qt-input"
              [value]="form.value().includePatterns"
              (input)="edit({ includePatterns: include.value })"
            />
            <p class="mt-1 text-xs qt-text-secondary">Comma-separated glob patterns for files to include</p>
          </div>

          <div class="mb-4">
            <label [attr.for]="id + '-exclude'" class="qt-label mb-2 block">Exclude Patterns</label>
            <input
              #exclude
              [id]="id + '-exclude'"
              type="text"
              name="excludePatterns"
              class="qt-input"
              [value]="form.value().excludePatterns"
              (input)="edit({ excludePatterns: exclude.value })"
            />
            <p class="mt-1 text-xs qt-text-secondary">Comma-separated glob patterns for files/directories to exclude</p>
          </div>
        }

        <div class="flex gap-2 justify-end">
          <button type="button" class="qt-button-secondary" (click)="closed.emit()">Cancel</button>
          <button type="submit" class="qt-button-primary">Save Changes</button>
        </div>
      </form>
    </qt-modal>
  `,
})
export class EditStoreDialog {
  readonly store = input.required<DocumentStore>();
  readonly submitted = output<UpdateDocumentStoreData>();
  readonly closed = output<void>();

  protected readonly id = `qt-edit-store-${++nextId}`;
  protected readonly form = draftOf(() => formOf(this.store()));
  /** A built-in store that is not frozen; one that is found frozen may be thawed. */
  protected readonly cannotFreeze = computed(() => this.store().builtIn === true && !storeIsFrozen(this.store()));
  protected readonly outOfSight = computed(() => storeOutOfSight(this.store()) !== null);
  protected readonly inDatabase = computed(() => this.store().mountType === 'database');
  protected readonly formerly = computed(() => (this.store().formerNames ?? []).map((former) => `“${former}”`).join(', '));

  protected readonly kinds: ReadonlyArray<{ value: DocumentStore['mountType']; label: string }> = [
    { value: 'filesystem', label: 'Filesystem' },
    { value: 'obsidian', label: 'Obsidian Vault' },
  ];

  protected edit(fields: Partial<ReturnType<typeof formOf>>): void {
    this.form.update((form) => ({ ...form, ...fields }));
  }

  protected submit(event: Event): void {
    event.preventDefault();
    this.submitted.emit(storeChanges(this.store(), this.form.value()));
  }
}
