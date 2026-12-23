import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';
import { apiErrorMessage } from '@/lib/query/fetcher';

import { DialogService } from '../../ui/dialog.service';
import { Icon } from '../../ui/icon';
import { ToastService } from '../../ui/toast.service';
import { StoredFileDelete } from './stored-file-delete';

/**
 * What stands where a picture's bytes are gone, with a button that removes
 * the dangling reference: the port of `DeletedImagePlaceholder`
 * (`components/images/DeletedImagePlaceholder.tsx`).
 *
 * `placeholderClass` holding `!p-2` is the compact form (a thumbnail); one
 * holding `w-full` or `h-full` fills its box and ignores `width` and `height`.
 */
@Component({
  selector: 'qt-deleted-image-placeholder',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'contents' },
  template: `
    <div
      class="flex flex-col items-center justify-center qt-bg-muted border-2 border-dashed border-muted-foreground rounded-lg"
      [class]="(compact() ? 'p-1 ' : 'p-6 ') + placeholderClass()"
      [style.width.px]="sized() ? width() : null"
      [style.height.px]="sized() ? height() : null"
    >
      <qt-icon name="image" [class]="'qt-text-secondary ' + (compact() ? 'w-6 h-6 mb-1' : 'w-12 h-12 mb-2')" />
      <p [class]="'qt-text font-medium text-center ' + (compact() ? 'text-[10px] mb-0.5' : 'text-sm mb-2')">Image Deleted</p>
      @if (!compact()) {
        <p class="qt-text-xs text-center mb-4 break-words max-w-full">{{ filename() }}</p>
      }
      <button
        type="button"
        class="qt-bg-destructive hover:qt-bg-destructive/90 qt-text-on-destructive rounded transition-colors"
        [class]="compact() ? 'px-1.5 py-0.5 text-[9px]' : 'px-3 py-1 text-xs'"
        (click)="removeReference()"
      >Remove</button>
    </div>
  `,
})
export class DeletedImagePlaceholder {
  readonly imageId = input.required<string>();
  readonly filename = input.required<string>();
  /**
   * Remove the dangling reference some other way than the generic
   * `DELETE /api/v1/images/{id}`: a picture that belongs to a record (a
   * wardrobe item's history) is removed through that record's own route, so
   * its links and pointers go with it. Throw to report failure.
   */
  readonly remove = input<(() => Promise<void>) | undefined>();
  readonly width = input(400);
  readonly height = input(300);
  readonly placeholderClass = input('');

  /** The reference is gone. */
  readonly cleanedUp = output<void>();

  private readonly dialogs = inject(DialogService);
  private readonly toasts = inject(ToastService);
  private readonly deletes = inject(StoredFileDelete);

  protected readonly sized = computed(() => !this.placeholderClass().includes('w-full') && !this.placeholderClass().includes('h-full'));
  protected readonly compact = computed(() => this.placeholderClass().includes('!p-2'));

  protected async removeReference(): Promise<void> {
    const confirmed = await this.dialogs.confirm({
      body: 'This image file has been deleted. Remove this reference from the database? It cannot be undone.',
      confirmLabel: 'Remove reference',
      tone: 'danger',
    });
    if (!confirmed) return;
    try {
      const remove = this.remove();
      if (remove) {
        await remove();
      } else {
        // The confirmation above already asked to clear the references, so
        // what still uses the picture is let go of without a second question.
        await this.deletes.request(`/api/v1/images/${this.imageId()}`, this.filename(), { expectedUses: () => true });
      }
      this.cleanedUp.emit();
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, getErrorMessage(error, 'Failed to remove image reference')));
    }
  }
}
