import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';
import { ApiFetchError, apiErrorMessage } from '@/lib/query/fetcher';

import { DialogService } from '../../ui/dialog.service';
import { Icon } from '../../ui/icon';
import { ToastService } from '../../ui/toast.service';
import { StoredFileDelete } from './stored-file-delete';

/** Whether the server says it no longer has what `src` names. No answer, or any other answer, is not that. */
async function serverSaysGone(src: string, signal: AbortSignal): Promise<boolean> {
  const answer = await fetch(src, { method: 'HEAD', cache: 'no-store', signal });
  return answer.status === 404 || answer.status === 410;
}

/**
 * What stands where a picture did not load. A failed load alone does not say
 * why, so it asks the server for the picture first. Only when the server says
 * the file is gone does it say so and offer to remove the dangling reference;
 * otherwise it offers to try again.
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
      class="flex flex-col items-center justify-center qt-bg-muted border-2 border-dashed qt-border-muted-foreground rounded-lg"
      [class]="(compact() ? 'p-1 ' : 'p-6 ') + placeholderClass()"
      [style.width.px]="sized() ? width() : null"
      [style.height.px]="sized() ? height() : null"
    >
      <qt-icon name="image" [class]="'qt-text-secondary ' + (compact() ? 'w-6 h-6 mb-1' : 'w-12 h-12 mb-2')" />
      <p [class]="'qt-text font-medium text-center ' + (compact() ? 'text-[10px] mb-0.5' : 'text-sm mb-2')" role="status">{{ heading() }}</p>
      @if (!compact()) {
        <p class="qt-text-xs text-center mb-4 break-words max-w-full">{{ filename() }}</p>
        @if (state() === 'unloaded') {
          <p class="qt-text-xs text-center mb-4 max-w-full">The picture failed to arrive just now. Nothing has been deleted.</p>
        }
      }
      @switch (state()) {
        @case ('gone') {
          <button
            type="button"
            class="qt-bg-destructive hover:qt-bg-destructive/90 qt-text-on-destructive rounded transition-colors"
            [class]="buttonSize()"
            (click)="removeReference()"
          >Remove</button>
        }
        @case ('unloaded') {
          <button
            type="button"
            class="qt-bg-primary hover:qt-bg-primary/90 qt-text-on-primary rounded transition-colors"
            [class]="buttonSize()"
            (click)="retried.emit()"
          >Try again</button>
        }
      }
    </div>
  `,
})
export class DeletedImagePlaceholder {
  readonly imageId = input.required<string>();
  readonly filename = input.required<string>();
  /** The address that did not load. */
  readonly src = input.required<string>();
  /**
   * Remove the dangling reference some other way than the generic
   * `DELETE /api/v1/images/{id}`: a picture that belongs to a record (a
   * wardrobe item's history) is removed through that record's own route, so
   * its links and pointers go with it. Throw to report failure; answer
   * `'kept'` when the person said no after all.
   */
  readonly remove = input<(() => Promise<'deleted' | 'kept' | void>) | undefined>();
  readonly width = input(400);
  readonly height = input(300);
  readonly placeholderClass = input('');

  /** The reference is gone. */
  readonly cleanedUp = output<void>();
  /** Draw the picture again: the file is there, or nobody could say. */
  readonly retried = output<void>();

  private readonly dialogs = inject(DialogService);
  private readonly toasts = inject(ToastService);
  private readonly deletes = inject(StoredFileDelete);

  protected readonly sized = computed(() => !this.placeholderClass().includes('w-full') && !this.placeholderClass().includes('h-full'));
  protected readonly compact = computed(() => this.placeholderClass().includes('!p-2'));
  protected readonly buttonSize = computed(() => (this.compact() ? 'px-1.5 py-0.5 text-[9px]' : 'px-3 py-1 text-xs'));

  protected readonly state = signal<'asking' | 'gone' | 'unloaded'>('asking');
  protected readonly heading = computed(
    () => ({ asking: 'Making Enquiries…', gone: 'Image Deleted', unloaded: 'Image Not Loaded' })[this.state()],
  );

  constructor() {
    effect((onCleanup) => {
      const src = this.src();
      const asked = new AbortController();
      onCleanup(() => asked.abort());
      this.state.set('asking');
      serverSaysGone(src, asked.signal).then(
        (gone) => {
          if (!asked.signal.aborted) this.state.set(gone ? 'gone' : 'unloaded');
        },
        (error: unknown) => {
          if (asked.signal.aborted) return;
          console.warn('Could not ask after a picture that did not load', { src, error: getErrorMessage(error) });
          this.state.set('unloaded');
        },
      );
    });
  }

  protected async removeReference(): Promise<void> {
    const confirmed = await this.dialogs.confirm({
      body: 'This image file has been deleted. Remove this reference from the database? It cannot be undone.',
      confirmLabel: 'Remove reference',
      tone: 'danger',
    });
    if (!confirmed) return;
    const remove = this.remove();
    try {
      // What still uses the picture is listed in a second question before it is let go of.
      const outcome = await (remove ? remove() : this.deletes.request(`/api/v1/images/${this.imageId()}`, this.filename()));
      if (outcome !== 'kept') this.cleanedUp.emit();
    } catch (error) {
      // The server holds nothing under this id, so there is no reference left to remove (#973).
      // Only the generic delete says so by a 404: a record's own route may mean the record.
      if (!remove && error instanceof ApiFetchError && error.status === 404) {
        console.debug('[DeletedImagePlaceholder] The reference was already gone', { imageId: this.imageId() });
        this.cleanedUp.emit();
        return;
      }
      this.toasts.error(apiErrorMessage(error, getErrorMessage(error, 'Failed to remove image reference')));
    }
  }
}
