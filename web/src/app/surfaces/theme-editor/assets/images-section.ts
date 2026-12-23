import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';

import type { DraftDetail } from '@/lib/themes/drafts/types';
import { IMAGE_ACCEPT, imageUrl, normalisePath, pictureFiles } from '@/lib/ui/theme-editor/assets-model';
import { themeDraftAction, themeDraftUpload } from '@/lib/ui/theme-editor/drafts-client';
import { formatBytes } from '@/lib/utils/format-bytes';

import { DraftOperations } from '../draft-saver';
import { FileChooser } from '../file-chooser';
import { ConfirmRemoveDialog } from './shared';

/**
 * The Images section. The port of
 * `components/theme-editor/assets/ImagesSection.tsx`.
 *
 * A grid of the draft's pictures with their size and what uses each; add,
 * remove (an image something still uses is kept until it is let go), and the
 * choice of the preview image the theme list shows. Originals stay in the
 * draft; the install carries WebP.
 */
@Component({
  selector: 'qt-atelier-images',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConfirmRemoveDialog, FileChooser],
  host: { class: 'block' },
  template: `
    <div class="px-4 pb-4 space-y-3">
      <div class="flex items-center gap-2 flex-wrap">
        <qt-file-chooser label="Add images" [accept]="IMAGE_ACCEPT" [multiple]="true" [disabled]="operations.busy()" (chosen)="add($event)" />
        <span class="qt-text-xs qt-text-secondary">The draft keeps each picture as you gave it; the installed theme carries it as WebP, which is lighter to wear.</span>
      </div>
      @if (pictures().length === 0) {
        <p class="qt-text-small qt-text-muted">No pictures yet. Add one, then name it in an image token (a page background, say).</p>
      } @else {
        <ul class="grid gap-3 grid-cols-[repeat(auto-fill,minmax(11rem,1fr))]" aria-label="Images in this draft">
          @for (picture of pictures(); track picture.path) {
            <li class="qt-card p-2 space-y-1 flex flex-col">
              <div class="aspect-video qt-bg-muted rounded overflow-hidden flex items-center justify-center">
                @if (picture.url) {
                  <img [src]="picture.url" alt="" class="max-w-full max-h-full object-contain" />
                } @else {
                  <span class="qt-text-xs qt-text-muted">No preview</span>
                }
              </div>
              <p class="font-mono qt-text-xs break-all">{{ picture.path }}</p>
              <p class="qt-text-xs qt-text-secondary">{{ picture.size }}</p>
              <p class="qt-text-xs">
                @if (picture.unused) {
                  <span class="qt-badge-warning">Unused</span>
                } @else if (picture.usedBy) {
                  In use by {{ picture.usedBy }}
                }
                @if (picture.isPreview) {
                  <span class="qt-badge-primary ml-1">Preview image</span>
                }
              </p>
              <div class="flex gap-1 flex-wrap mt-auto">
                <button
                  type="button"
                  class="qt-button qt-button-ghost qt-button-sm"
                  [disabled]="operations.busy()"
                  [attr.aria-pressed]="picture.isPreview"
                  [attr.aria-label]="picture.isPreview ? 'Stop using ' + picture.path + ' as the preview image' : 'Use ' + picture.path + ' as the preview image'"
                  (click)="setPreviewImage(picture.isPreview ? null : picture.path)"
                >
                  {{ picture.isPreview ? 'Not the preview' : 'Make it the preview' }}
                </button>
                <button
                  type="button"
                  class="qt-button qt-button-ghost qt-button-sm"
                  [disabled]="operations.busy() || !picture.unused"
                  [attr.title]="picture.unused ? null : 'Something still uses this picture; let it go first.'"
                  [attr.aria-label]="'Remove ' + picture.path"
                  (click)="removing.set(picture.path)"
                >
                  Remove
                </button>
              </div>
            </li>
          }
        </ul>
      }
    </div>
    <qt-confirm-remove-dialog [open]="removing() !== null" title="Remove this picture?" confirmLabel="Remove picture" [remove]="remove" (closed)="removing.set(null)">
      <p>{{ removing() }} leaves the draft for good.</p>
    </qt-confirm-remove-dialog>
  `,
})
export class ImagesSection {
  readonly detail = input.required<DraftDetail>();

  protected readonly operations = inject(DraftOperations);
  protected readonly removing = signal<string | null>(null);
  protected readonly IMAGE_ACCEPT = IMAGE_ACCEPT;

  protected readonly pictures = computed(() => {
    const detail = this.detail();
    const preview = typeof detail.manifest?.['previewImage'] === 'string' ? normalisePath(detail.manifest['previewImage']) : null;
    return pictureFiles(detail.files).map((file) => ({
      path: file.path,
      url: imageUrl(detail, file.path),
      size: formatBytes(file.size),
      unused: file.unused,
      isPreview: preview === file.path,
      usedBy: file.usedBy.filter((_, i) => file.users[i]?.kind !== 'preview-image').join('; '),
    }));
  });

  protected async add(files: File[]): Promise<void> {
    for (const file of files) {
      const result = await this.operations.run((manifestRevision, id) =>
        themeDraftUpload<{ draft: DraftDetail; path?: string }>(id, 'add-image', file, { manifestRevision }),
      );
      if (!result.ok) return;
    }
  }

  protected setPreviewImage(path: string | null): void {
    void this.operations.run((manifestRevision, id) => themeDraftAction(id, 'set-manifest', { manifestRevision, fields: { previewImage: path } }));
  }

  protected readonly remove = async (): Promise<boolean> => {
    const path = this.removing();
    if (!path) return false;
    const result = await this.operations.run((manifestRevision, id) => themeDraftAction(id, 'remove-file', { manifestRevision, path }));
    return result.ok;
  };
}
