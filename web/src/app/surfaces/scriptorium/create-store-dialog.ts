import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';

import { newStoreBody, type CreateDocumentStoreData, type DocumentStore } from '@/lib/library/document-stores';

import { Modal, ModalTitle } from '../../ui/modal';
import { DirectoryPicker } from './directory-picker';
import { formText } from './form-text';

let nextId = 0;

/**
 * Makes a document store: the port of `CreateDocumentStoreDialog`
 * (`app/scriptorium/components/CreateDocumentStoreDialog.tsx`).
 *
 * Kept mounted and shown by `open`, as React keeps it: a second opening finds
 * the kind, the contents and the path as they were last left, and the name
 * and the patterns afresh.
 */
@Component({
  selector: 'qt-create-store-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DirectoryPicker, Modal, ModalTitle],
  host: { class: 'contents' },
  template: `
    @if (open()) {
      <!-- React does not guard this dialog's words: Escape closes it unasked. -->
      <qt-modal
        dialogClass="p-6"
        bodyClass="overflow-y-auto"
        [headerless]="true"
        [dirty]="false"
        [closeOnClickOutside]="false"
        (closed)="closed.emit()"
      >
        <qt-modal-title titleClass="qt-dialog-title mb-4">Add Document Store</qt-modal-title>
        <form (submit)="submit($event)">
          <div class="mb-4">
            <label [attr.for]="id + '-name'" class="qt-label mb-2 block">Name</label>
            <input
              [id]="id + '-name'"
              type="text"
              name="name"
              required
              maxlength="200"
              placeholder="My Obsidian Vault"
              class="qt-input"
            />
          </div>

          <div class="mb-4">
            <label [attr.for]="id + '-contents'" class="qt-label mb-2 block">Contents</label>
            <select #contents [id]="id + '-contents'" class="qt-input" (change)="storeType.set($any(contents.value))">
              <option value="documents" [selected]="storeType() === 'documents'">Documents — general notes, references, research</option>
              <option value="character" [selected]="storeType() === 'character'">Character — character sheets and related material</option>
            </select>
          </div>

          <div class="mb-4">
            <span class="qt-label mb-2 block">Type</span>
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
          </div>

          @if (inDatabase()) {
            <div class="mb-4 qt-alert-info">
              <p class="qt-body">
                Database-backed stores live entirely inside Quilltap&apos;s encrypted mount-index database — no
                filesystem path required. Documents and blobs you upload are included in the standard Quilltap backups.
              </p>
            </div>
          } @else {
            <div class="mb-4">
              <span class="qt-label mb-2 block">Path</span>
              <qt-directory-picker [(value)]="basePath" required placeholder="/path/to/documents" />
              <p class="mt-1 text-xs qt-text-secondary">Absolute filesystem path to the document directory</p>
            </div>

            <div class="mb-4">
              <label [attr.for]="id + '-include'" class="qt-label mb-2 block">Include Patterns (optional)</label>
              <input
                [id]="id + '-include'"
                type="text"
                name="includePatterns"
                placeholder="*.md, *.txt, *.pdf, *.docx"
                value="*.md, *.txt, *.pdf, *.docx"
                class="qt-input"
              />
              <p class="mt-1 text-xs qt-text-secondary">Comma-separated glob patterns for files to include</p>
            </div>

            <div class="mb-4">
              <label [attr.for]="id + '-exclude'" class="qt-label mb-2 block">Exclude Patterns (optional)</label>
              <input
                [id]="id + '-exclude'"
                type="text"
                name="excludePatterns"
                placeholder=".git, node_modules, .obsidian, .trash"
                value=".git, node_modules, .obsidian, .trash"
                class="qt-input"
              />
              <p class="mt-1 text-xs qt-text-secondary">Comma-separated glob patterns for files/directories to exclude</p>
            </div>
          }

          <div class="flex gap-2 justify-end">
            <button type="button" class="qt-button-secondary" (click)="closed.emit()">Cancel</button>
            <button type="submit" class="qt-button-primary">Add Store</button>
          </div>
        </form>
      </qt-modal>
    }
  `,
})
export class CreateStoreDialog {
  readonly open = input.required<boolean>();
  readonly submitted = output<CreateDocumentStoreData>();
  readonly closed = output<void>();

  protected readonly id = `qt-create-store-${++nextId}`;
  protected readonly mountType = signal<DocumentStore['mountType']>('filesystem');
  protected readonly storeType = signal<DocumentStore['storeType']>('documents');
  protected readonly basePath = signal('');
  protected readonly inDatabase = computed(() => this.mountType() === 'database');

  protected readonly kinds: ReadonlyArray<{ value: DocumentStore['mountType']; label: string }> = [
    { value: 'filesystem', label: 'Filesystem — read/write documents on disk' },
    { value: 'obsidian', label: 'Obsidian Vault — filesystem with Obsidian-friendly defaults' },
    { value: 'database', label: 'Database-backed — everything stays encrypted inside Quilltap' },
  ];

  protected submit(event: Event): void {
    event.preventDefault();
    const text = formText(event);
    this.submitted.emit(
      newStoreBody({
        name: text('name'),
        mountType: this.mountType(),
        storeType: this.storeType(),
        basePath: this.basePath(),
        includePatterns: text('includePatterns'),
        excludePatterns: text('excludePatterns'),
      }),
    );
  }
}
