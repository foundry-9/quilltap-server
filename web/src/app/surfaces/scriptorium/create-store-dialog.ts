import { ChangeDetectionStrategy, Component, computed, output, signal } from '@angular/core';

import { newStoreBody, type CreateDocumentStoreData, type DocumentStore, type DocumentStoreForm } from '@/lib/library/document-stores';

import { jsonEqual } from '../../data/draft';
import { Modal, ModalTitle } from '../../ui/modal';
import { DirectoryPicker } from './directory-picker';

let nextId = 0;

const BLANK: DocumentStoreForm = {
  name: '',
  mountType: 'filesystem',
  storeType: 'documents',
  basePath: '',
  includePatterns: '*.md, *.txt, *.pdf, *.docx',
  excludePatterns: '.git, node_modules, .obsidian, .trash',
};

/** Makes a document store. Mount it with `@if`, so that each opening starts afresh. */
@Component({
  selector: 'qt-create-store-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DirectoryPicker, Modal, ModalTitle],
  host: { class: 'contents' },
  template: `
    <qt-modal
      dialogClass="p-6"
      bodyClass="overflow-y-auto"
      [headerless]="true"
      [dirty]="dirty()"
      (closed)="closed.emit()"
    >
      <qt-modal-title titleClass="qt-dialog-title mb-4">Add Document Store</qt-modal-title>
      <form (submit)="submit($event)">
        <div class="mb-4">
          <label [attr.for]="id + '-name'" class="qt-label mb-2 block">Name</label>
          <input
            #name
            [id]="id + '-name'"
            type="text"
            name="name"
            [value]="form().name"
            (input)="edit({ name: name.value })"
            required
            maxlength="200"
            placeholder="My Obsidian Vault"
            class="qt-input"
          />
        </div>

        <div class="mb-4">
          <label [attr.for]="id + '-contents'" class="qt-label mb-2 block">Contents</label>
          <select #contents [id]="id + '-contents'" class="qt-input" (change)="edit({ storeType: $any(contents.value) })">
            <option value="documents" [selected]="form().storeType === 'documents'">Documents — general notes, references, research</option>
            <option value="character" [selected]="form().storeType === 'character'">Character — character sheets and related material</option>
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
                  [checked]="form().mountType === choice.value"
                  (change)="edit({ mountType: choice.value })"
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
            <qt-directory-picker [value]="form().basePath" (valueChange)="edit({ basePath: $event })" required placeholder="/path/to/documents" />
            <p class="mt-1 text-xs qt-text-secondary">Absolute filesystem path to the document directory</p>
          </div>

          <div class="mb-4">
            <label [attr.for]="id + '-include'" class="qt-label mb-2 block">Include Patterns (optional)</label>
            <input
              #include
              [id]="id + '-include'"
              type="text"
              name="includePatterns"
              placeholder="*.md, *.txt, *.pdf, *.docx"
              [value]="form().includePatterns"
              (input)="edit({ includePatterns: include.value })"
              class="qt-input"
            />
            <p class="mt-1 text-xs qt-text-secondary">Comma-separated glob patterns for files to include</p>
          </div>

          <div class="mb-4">
            <label [attr.for]="id + '-exclude'" class="qt-label mb-2 block">Exclude Patterns (optional)</label>
            <input
              #exclude
              [id]="id + '-exclude'"
              type="text"
              name="excludePatterns"
              placeholder=".git, node_modules, .obsidian, .trash"
              [value]="form().excludePatterns"
              (input)="edit({ excludePatterns: exclude.value })"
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
  `,
})
export class CreateStoreDialog {
  readonly submitted = output<CreateDocumentStoreData>();
  readonly closed = output<void>();

  protected readonly id = `qt-create-store-${++nextId}`;
  protected readonly form = signal(BLANK);
  protected readonly dirty = computed(() => !jsonEqual(this.form(), BLANK));
  protected readonly inDatabase = computed(() => this.form().mountType === 'database');

  protected readonly kinds: ReadonlyArray<{ value: DocumentStore['mountType']; label: string }> = [
    { value: 'filesystem', label: 'Filesystem — read/write documents on disk' },
    { value: 'obsidian', label: 'Obsidian Vault — filesystem with Obsidian-friendly defaults' },
    { value: 'database', label: 'Database-backed — everything stays encrypted inside Quilltap' },
  ];

  protected edit(fields: Partial<DocumentStoreForm>): void {
    this.form.update((form) => ({ ...form, ...fields }));
  }

  protected submit(event: Event): void {
    event.preventDefault();
    this.submitted.emit(newStoreBody(this.form()));
  }
}
