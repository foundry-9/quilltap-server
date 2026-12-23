import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';

import type { ImageCreatedResponse } from '@/lib/api/contract/responses/images';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';

import { mintDialogId } from '../../ui/dialog-focus';
import { Modal } from '../../ui/modal';
import { NotPortedNotice } from '../../workspace/doors';
import { ImageGenerationDoor, type ImageGenerationRequest } from './doors';

/**
 * Add a picture: a file, a web address, or one generated with AI. The port of
 * `ImageUploadDialog` (`components/images/image-upload-dialog.tsx`).
 *
 * `succeeded` carries the stored pictures' link ids: one for an upload or an
 * import, one per picture generated. Generating is lane L30's dialog, opened
 * through `ImageGenerationDoor`; this one stands aside while it is up.
 */
@Component({
  selector: 'qt-image-upload-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal],
  host: { class: 'contents' },
  template: `
    <!-- A chosen file or a pasted address is not guarded: React's dialog does not guard it either. -->
    <qt-modal
      [open]="open() && !generating()"
      (closed)="close()"
      title="Import Image"
      maxWidth="md"
      dialogClass="mx-4"
      [busy]="uploading()"
      [dirty]="false"
      bodyClass="flex-1 overflow-y-auto"
    >
      <form (submit)="submit($event)">
        <div class="px-6 py-4 space-y-4">
          <div class="flex space-x-2 border-b qt-border-default">
            <button type="button" [class]="modeClass(mode() === 'file')" (click)="mode.set('file')">Upload File</button>
            <button type="button" [class]="modeClass(mode() === 'url')" (click)="mode.set('url')">Import from URL</button>
            <button type="button" [class]="modeClass(false)" (click)="generate()">Generate with AI</button>
          </div>

          @if (mode() === 'file') {
            <div>
              <label [attr.for]="fileId" class="qt-label mb-2">Select Image File</label>
              <input
                #picker
                [id]="fileId"
                type="file"
                accept="image/*"
                class="block w-full text-sm qt-text border qt-border-input rounded-lg cursor-pointer qt-bg-muted focus:outline-none"
                (change)="file.set(picker.files?.[0] ?? null)"
              />
              @if (file(); as chosen) {
                <p class="mt-2 qt-text-small">Selected: {{ chosen.name }} ({{ kilobytes() }} KB)</p>
              }
            </div>
          } @else {
            <div>
              <label [attr.for]="urlId" class="qt-label mb-2">Image URL</label>
              <input
                #address
                [id]="urlId"
                type="url"
                class="qt-input"
                placeholder="https://example.com/image.jpg"
                [value]="url()"
                (input)="url.set(address.value)"
              />
            </div>
          }

          @if (contextType() && contextId()) {
            <div class="qt-bg-muted border qt-border-default rounded-md p-3">
              <p class="text-sm qt-text-brand">This image will be automatically tagged with this {{ contextType()!.toLowerCase() }}.</p>
            </div>
          }

          @if (error(); as message) {
            <div class="qt-alert-error"><p class="qt-text-small">{{ message }}</p></div>
          }
        </div>

        <div class="qt-dialog-footer qt-dialog-footer-default">
          <button type="button" class="qt-button qt-button-secondary" [disabled]="uploading()" (click)="close()">Cancel</button>
          <button type="submit" class="qt-button qt-button-primary" [disabled]="uploading() || (mode() === 'file' ? !file() : !url())">
            {{ uploading() ? 'Uploading...' : mode() === 'file' ? 'Upload' : 'Import' }}
          </button>
        </div>
      </form>
    </qt-modal>
  `,
})
export class ImageUploadDialog {
  readonly open = input.required<boolean>();
  /** What the picture is for; it is tagged with it. */
  readonly contextType = input<ImageGenerationRequest['contextType']>();
  readonly contextId = input<string>();
  /** The shape Generate starts on; the avatar picker passes `portrait`. */
  readonly generateOrientation = input<ImageGenerationRequest['orientation']>();

  readonly closed = output<void>();
  /** The stored pictures' link ids. */
  readonly succeeded = output<string[]>();

  protected readonly fileId = mintDialogId();
  protected readonly urlId = mintDialogId();
  protected readonly mode = signal<'file' | 'url'>('file');
  protected readonly file = signal<File | null>(null);
  protected readonly url = signal('');
  protected readonly uploading = signal(false);
  protected readonly generating = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly kilobytes = computed(() => Math.round((this.file()?.size ?? 0) / 1024));

  private readonly generation = inject(ImageGenerationDoor, { optional: true });
  private readonly notPorted = inject(NotPortedNotice);

  protected modeClass(chosen: boolean): string {
    return `px-4 py-2 font-medium transition-colors ${
      chosen ? 'qt-text-brand border-b-2 qt-border-primary' : 'qt-text-secondary hover:qt-text'
    }`;
  }

  protected close(): void {
    this.file.set(null);
    this.url.set('');
    this.error.set(null);
    this.mode.set('file');
    this.closed.emit();
  }

  protected async generate(): Promise<void> {
    if (!this.generation) {
      this.notPorted.say('The Generate with AI dialog');
      return;
    }
    this.generating.set(true);
    try {
      const made = await this.generation.open({
        contextType: this.contextType(),
        contextId: this.contextId(),
        orientation: this.generateOrientation(),
      });
      if (made) {
        this.close();
        this.succeeded.emit(made);
      }
    } finally {
      this.generating.set(false);
    }
  }

  protected async submit(event: Event): Promise<void> {
    event.preventDefault();
    this.error.set(null);
    this.uploading.set(true);
    try {
      const created = await (this.mode() === 'file' ? this.uploadFile() : this.importUrl());
      this.close();
      this.succeeded.emit(created.data?.id ? [created.data.id] : []);
    } catch (error) {
      this.error.set(apiErrorMessage(error, this.mode() === 'file' ? 'Failed to upload image' : 'Failed to import image'));
    } finally {
      this.uploading.set(false);
    }
  }

  private tags(): Array<{ tagType: string; tagId: string }> | undefined {
    const tagType = this.contextType();
    const tagId = this.contextId();
    return tagType && tagId ? [{ tagType, tagId }] : undefined;
  }

  private uploadFile(): Promise<ImageCreatedResponse> {
    const file = this.file();
    if (!file) throw new Error('Please select a file');
    const form = new FormData();
    form.append('file', file);
    const tags = this.tags();
    if (tags) form.append('tags', JSON.stringify(tags));
    return apiFetch<ImageCreatedResponse>('/api/v1/images', { method: 'POST', body: form });
  }

  private importUrl(): Promise<ImageCreatedResponse> {
    if (!this.url()) throw new Error('Please enter a URL');
    return apiFetch<ImageCreatedResponse>('/api/v1/images', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: this.url(), tags: this.tags() }),
    });
  }
}
