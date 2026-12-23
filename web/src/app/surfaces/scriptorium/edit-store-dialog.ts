import { ChangeDetectionStrategy, Component, OnInit, computed, input, output, signal } from '@angular/core';

import { storeChanges, type DocumentStore, type UpdateDocumentStoreData } from '@/lib/library/document-stores';

import { Modal, ModalTitle } from '../../ui/modal';
import { DirectoryPicker } from './directory-picker';
import { formText } from './form-text';

let nextId = 0;

/**
 * Edits a document store: the port of `EditDocumentStoreDialog`
 * (`app/scriptorium/components/EditDocumentStoreDialog.tsx`). It takes its
 * values from `store` once, when it is made, so mount it with `@if` for the
 * store being edited. What is emitted is only what changed (#169).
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
    <!-- React does not guard this dialog's words: Escape closes it unasked. -->
    <qt-modal
      dialogClass="p-6"
      bodyClass="overflow-y-auto"
      [headerless]="true"
      [dirty]="false"
      [closeOnClickOutside]="false"
      (closed)="closed.emit()"
    >
      <qt-modal-title titleClass="qt-dialog-title mb-4">Edit Document Store</qt-modal-title>
      <form (submit)="submit($event)">
        <div class="mb-4">
          <label [attr.for]="id + '-name'" class="qt-label mb-2 block">Name</label>
          <input
            [id]="id + '-name'"
            type="text"
            name="name"
            required
            maxlength="200"
            class="qt-input"
            [attr.value]="store().name"
          />
          @if (formerly(); as names) {
            <p class="mt-1 qt-text-xs qt-text-secondary">
              Formerly {{ names }}. Addresses written under an old name still find their way here, until some other store takes that name for its own.
            </p>
          }
        </div>

        <div class="mb-4">
          <label [attr.for]="id + '-contents'" class="qt-label mb-2 block">Contents</label>
          <select #contents [id]="id + '-contents'" class="qt-input" (change)="storeType.set($any(contents.value))">
            <option value="documents" [selected]="storeType() === 'documents'">Documents — general notes, references, research</option>
            <option value="character" [selected]="storeType() === 'character'">Character — character sheets and related material</option>
          </select>
        </div>

        @if (!inDatabase()) {
          <div class="mb-4">
            <span class="qt-label mb-2 block">Path</span>
            <qt-directory-picker [(value)]="basePath" required placeholder="/path/to/documents" />
            <p class="mt-1 text-xs qt-text-secondary">Absolute filesystem path to the document directory</p>
          </div>
        }

        <div class="mb-4">
          <span class="qt-label mb-2 block">Type</span>
          @if (inDatabase()) {
            <p class="qt-text-xs qt-text-secondary">
              Database-backed. This store keeps its documents within Quilltap&apos;s own ledgers, and so has no
              path and no patterns. To set them down in a folder instead, close this dialog and use Deconvert.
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
                    [checked]="mountType() === choice.value"
                    (change)="mountType.set(choice.value)"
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
              [checked]="enabled()"
              (change)="enabled.set(switch.checked)"
            />
            <span class="qt-label">Enabled</span>
          </label>
          <p class="mt-1 text-xs qt-text-secondary">Disabled stores won&apos;t be scanned or searched</p>
        </div>

        @if (!inDatabase()) {
          <div class="mb-4">
            <label [attr.for]="id + '-include'" class="qt-label mb-2 block">Include Patterns</label>
            <input
              [id]="id + '-include'"
              type="text"
              name="includePatterns"
              class="qt-input"
              [attr.value]="store().includePatterns.join(', ')"
            />
            <p class="mt-1 text-xs qt-text-secondary">Comma-separated glob patterns for files to include</p>
          </div>

          <div class="mb-4">
            <label [attr.for]="id + '-exclude'" class="qt-label mb-2 block">Exclude Patterns</label>
            <input
              [id]="id + '-exclude'"
              type="text"
              name="excludePatterns"
              class="qt-input"
              [attr.value]="store().excludePatterns.join(', ')"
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
export class EditStoreDialog implements OnInit {
  readonly store = input.required<DocumentStore>();
  readonly submitted = output<UpdateDocumentStoreData>();
  readonly closed = output<void>();

  protected readonly id = `qt-edit-store-${++nextId}`;
  protected readonly mountType = signal<DocumentStore['mountType']>('filesystem');
  protected readonly storeType = signal<DocumentStore['storeType']>('documents');
  protected readonly basePath = signal('');
  protected readonly enabled = signal(true);
  protected readonly inDatabase = computed(() => this.store().mountType === 'database');
  protected readonly formerly = computed(() => (this.store().formerNames ?? []).map((former) => `“${former}”`).join(', '));

  protected readonly kinds: ReadonlyArray<{ value: DocumentStore['mountType']; label: string }> = [
    { value: 'filesystem', label: 'Filesystem' },
    { value: 'obsidian', label: 'Obsidian Vault' },
  ];

  ngOnInit(): void {
    const store = this.store();
    this.mountType.set(store.mountType || 'filesystem');
    this.storeType.set(store.storeType || 'documents');
    this.basePath.set(store.basePath || '');
    this.enabled.set(store.enabled ?? true);
  }

  protected submit(event: Event): void {
    event.preventDefault();
    const text = formText(event);
    this.submitted.emit(
      storeChanges(this.store(), {
        name: text('name'),
        mountType: this.mountType(),
        storeType: this.storeType(),
        basePath: this.basePath(),
        enabled: this.enabled(),
        includePatterns: text('includePatterns'),
        excludePatterns: text('excludePatterns'),
      }),
    );
  }
}
