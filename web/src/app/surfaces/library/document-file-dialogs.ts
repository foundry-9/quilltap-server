import { ChangeDetectionStrategy, Component, computed, input, linkedSignal, output, signal } from '@angular/core';

import { apiErrorMessage } from '@/lib/query/fetcher';
import type { DocMountLinkLocation } from '@/lib/schemas/mount-index.types';

import { mintDialogId } from '../../ui/dialog-focus';
import { Modal, ModalFooter } from '../../ui/modal';
import { injectDocumentFileLinks } from './library-source';

/**
 * "Where else this appears…": every location sharing a file's content, the
 * hard-linked ones marked, and a way to go to each. The port of
 * `DocumentLinksDialog` (`components/library/DocumentFileDialogs.tsx`). Mount
 * it while a file is asked about.
 */
@Component({
  selector: 'qt-document-links-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, ModalFooter],
  host: { class: 'contents' },
  template: `
    <qt-modal title="Where else this appears" maxWidth="lg" (closed)="closed.emit()">
      <p class="qt-text-xs qt-text-secondary mb-3">
        @if (grouped()) {
          Hard-linked copies are one file: an edit through any of them reaches all. The others merely share identical contents and part ways at the next edit.
        } @else {
          These share identical contents only; each goes its own way at its next edit.
        }
      </p>
      @if (links.isLoading()) {
        <div class="text-sm qt-text-secondary">Consulting the ledger…</div>
      } @else if (failure(); as message) {
        <div class="text-sm qt-text-destructive">{{ message }}</div>
      } @else {
        <ul class="space-y-1" data-testid="document-links-list">
          @for (location of locations(); track location.linkId) {
            <li class="qt-card py-2 px-3 flex items-center gap-2">
              <div class="flex-1 min-w-0">
                <div class="text-sm qt-text truncate" [attr.title]="location.relativePath">{{ location.relativePath }}</div>
                <div class="qt-text-xs qt-text-secondary truncate">{{ location.mountPointName }}</div>
              </div>
              @if (location.self) {
                <span class="qt-badge-disabled">This one</span>
              } @else {
                @if (location.grouped) {
                  <span class="qt-badge-info">Hard-linked</span>
                }
                <button type="button" class="qt-button-secondary qt-button-sm" (click)="goTo(location)">Go there</button>
              }
            </li>
          }
        </ul>
      }
      <ng-container qtModalFooter>
        <div class="flex justify-end">
          <button type="button" class="qt-button-primary qt-button-sm" (click)="closed.emit()">Close</button>
        </div>
      </ng-container>
    </qt-modal>
  `,
})
export class DocumentLinksDialog {
  readonly storeId = input.required<string>();
  /** The file asked about. */
  readonly path = input.required<string>();

  readonly closed = output<void>();
  /** Go to a location: this store's folder, or another store. */
  readonly revealed = output<DocMountLinkLocation>();

  protected readonly links = injectDocumentFileLinks(this.storeId, this.path);
  protected readonly locations = computed(() => this.links.data()?.locations ?? []);
  protected readonly grouped = computed(() => this.locations().some((location) => location.grouped && !location.self));
  protected readonly failure = computed(() => {
    const error = this.links.error();
    return error ? apiErrorMessage(error, 'The locations would not load') : null;
  });

  protected goTo(location: DocMountLinkLocation): void {
    this.closed.emit();
    this.revealed.emit(location);
  }
}

/**
 * The searchable description (or transcript) a stored file carries: the port
 * of `DocumentDescriptionDialog`. Mount it while a file is being described.
 */
@Component({
  selector: 'qt-document-description-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal],
  host: { class: 'contents' },
  template: `
    <!-- Not guarded, as React's is not: Escape and the backdrop close it. -->
    <qt-modal [title]="'Describe ' + file().fileName" maxWidth="lg" [dirty]="false" (closed)="closed.emit()">
      <div class="flex flex-col gap-3">
        <label [attr.for]="fieldId" class="qt-label">Description or transcript (searchable)</label>
        <textarea #field [id]="fieldId" class="qt-input text-sm" rows="6" [value]="text()" (input)="text.set(field.value)"></textarea>
        <div class="flex justify-end gap-2">
          <button type="button" class="qt-button-secondary qt-button-sm" [disabled]="saving()" (click)="closed.emit()">Cancel</button>
          <button type="button" class="qt-button-primary qt-button-sm" [disabled]="saving() || text() === file().description" (click)="submit()">{{ saving() ? 'Saving…' : 'Save' }}</button>
        </div>
      </div>
    </qt-modal>
  `,
})
export class DocumentDescriptionDialog {
  readonly file = input.required<{ relativePath: string; fileName: string; description: string }>();
  /** Save the description; resolves false when it was refused, and the dialog stays. */
  readonly save = input.required<(description: string) => Promise<boolean>>();
  readonly closed = output<void>();

  protected readonly fieldId = mintDialogId();
  protected readonly text = linkedSignal<string, string>({
    source: () => this.file().relativePath,
    computation: () => this.file().description,
  });
  protected readonly saving = signal(false);

  protected async submit(): Promise<void> {
    this.saving.set(true);
    const saved = await this.save()(this.text());
    this.saving.set(false);
    if (saved) this.closed.emit();
  }
}
