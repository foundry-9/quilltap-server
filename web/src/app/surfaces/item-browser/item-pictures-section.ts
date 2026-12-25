import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { injectQuery, QueryClient, type QueryKey } from '@tanstack/angular-query';

import { ACCEPTED_IMAGE_ACCEPT } from '@/lib/files/accepted-image-types';
import type { ItemKind } from '@/lib/folder-browser/item-kind';
import { apiErrorMessage, apiFetch, ApiFetchError } from '@/lib/query/fetcher';
import type { WardrobeItemImageSummary } from '@/lib/wardrobe/item-images-client';
import type { WardrobeContainer } from '@/lib/wardrobe/wardrobe-container';

import { DialogService } from '../../ui/dialog.service';
import { ToastService } from '../../ui/toast.service';
import { ItemImageViewer } from './item-image-viewer';

/** One picture of an item, as its images route lists it. */
export type ItemPicture = Pick<WardrobeItemImageSummary, 'fileId' | 'thumbnailUrl'> & {
  /** An Inventory instance's: the picture is its archetype's. */
  inherited?: boolean;
};

/** What one kind's pictures section reads, writes and says. Declared once, beside the kind's editor. */
export interface ItemPicturesSpec {
  kind: Exclude<ItemKind, 'wardrobe'>;
  /** The cache key of an item's pictures. */
  imagesKey: (itemId: string) => QueryKey;
  /** The kind's images route, bare for the read or with an `?action=`. */
  imagesUrl: (container: WardrobeContainer, itemId: string, action?: string) => string;
  /** The kind's JSON request helper; rejects with the kind's request error on refusal. */
  request: (url: string, method: string, body?: unknown) => Promise<unknown>;
  /** The queries a picture change refreshes. */
  refreshKeys: (itemId: string) => QueryKey[];
  describeError: (error: unknown, fallback: string) => string;
  /** The Generate button's label while a picture is drawn. */
  generatingLabel: string;
  /** Shown when the item has no picture. */
  emptyText: string;
  /** Shown when the pictures are inherited (an Inventory instance's archetype's). */
  inheritedNote?: string;
  /** The accessible name of a thumbnail's view button. */
  viewLabel: (index: number, itemTitle: string) => string;
  /** The upload button's accessible name, when it has one. */
  uploadLabel?: (itemTitle: string) => string;
  /** Give the heading an id and name the section by it. */
  headingIdPrefix?: string;
  /** Caption the current picture "Current picture" in the viewer. */
  noteCurrent?: boolean;
}

const NO_PICTURES: ItemPicture[] = [];

/**
 * The Pictures section of an Inventory object's, an Atlas entry's or a
 * disguise's editor: upload, generate, choose the current one, delete, and view
 * full screen (Previous / Next walk the pictures). Everything that differs
 * between the kinds is the kind's {@link ItemPicturesSpec}.
 *
 * The wardrobe keeps its own, richer section.
 */
@Component({
  selector: 'qt-item-pictures-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ItemImageViewer],
  host: { class: 'block' },
  template: `
    <section class="space-y-2 border-t qt-border-default pt-3" [attr.aria-labelledby]="headingId()">
      <div class="flex items-center justify-between gap-2">
        <h3 [attr.id]="headingId()" class="text-sm qt-text">Pictures</h3>
        <div class="flex items-center gap-2">
          <!-- A real button opens the chooser, so the keyboard can reach it; the
               input is cleared after each pick so the same file can go up twice (#265). -->
          <button
            type="button"
            class="qt-button-ghost qt-button-sm"
            [disabled]="busy() !== null"
            [attr.aria-label]="spec().uploadLabel?.(itemTitle()) ?? null"
            (click)="file.click()"
          >{{ busy() === 'upload' ? 'Uploading…' : 'Upload…' }}</button>
          <!-- Hidden from everyone and worked by the button beside it. The name
               is for the accessible-names gate, which takes no unnamed input. -->
          <input
            #file
            type="file"
            aria-label="Upload…"
            [accept]="accept"
            class="hidden"
            tabindex="-1"
            aria-hidden="true"
            (change)="choose($event)"
          />
          <button
            type="button"
            class="qt-button-secondary qt-button-sm"
            [disabled]="busy() !== null"
            (click)="act('generate', 'generate', {})"
          >{{ busy() === 'generate' ? spec().generatingLabel : 'Generate' }}</button>
        </div>
      </div>
      @if (inherited() && spec().inheritedNote) {
        <p class="qt-text-xs qt-text-secondary">{{ spec().inheritedNote }}</p>
      }
      @if (query.isLoading()) {
        <div class="qt-text-xs qt-text-secondary">Loading pictures…</div>
      } @else if (images().length === 0) {
        <div class="qt-text-xs qt-text-secondary">{{ spec().emptyText }}</div>
      } @else {
        <ul class="flex flex-wrap gap-2">
          @for (image of images(); track image.fileId; let index = $index) {
            <li class="flex flex-col items-center gap-1">
              <button type="button" (click)="viewing.set(index)" [attr.aria-label]="spec().viewLabel(index, itemTitle())">
                <img
                  [src]="image.thumbnailUrl"
                  alt=""
                  class="w-20 h-20 rounded object-cover border"
                  [class]="image.fileId === current() ? 'qt-border-primary' : 'qt-border-default'"
                />
              </button>
              @if (!image.inherited) {
                <div class="flex gap-1">
                  <button
                    type="button"
                    class="qt-button-ghost qt-button-sm"
                    [disabled]="image.fileId === current() || busy() !== null"
                    (click)="act('current', 'set-current', { linkId: image.fileId })"
                  >{{ image.fileId === current() ? 'Current' : 'Use' }}</button>
                  <button
                    type="button"
                    class="qt-button-ghost qt-button-sm qt-text-destructive"
                    [disabled]="busy() !== null"
                    (click)="remove(image.fileId)"
                  >Delete</button>
                </div>
              }
            </li>
          }
        </ul>
      }
      @if (viewed(); as image) {
        <qt-item-image-viewer
          [kind]="spec().kind"
          [itemId]="itemId()"
          [itemTitle]="itemTitle()"
          [container]="container()"
          [fileId]="image.fileId"
          [note]="spec().noteCurrent && image.fileId === current() ? 'Current picture' : null"
          [walkable]="images().length > 1"
          (closed)="viewing.set(null)"
          (previousChosen)="walk(-1)"
          (nextChosen)="walk(1)"
        />
      }
    </section>
  `,
})
export class ItemPicturesSection {
  readonly spec = input.required<ItemPicturesSpec>();
  readonly container = input.required<WardrobeContainer>();
  readonly itemId = input.required<string>();
  readonly itemTitle = input.required<string>();

  private readonly queryClient = inject(QueryClient);
  private readonly dialogs = inject(DialogService);
  private readonly toasts = inject(ToastService);

  protected readonly accept = ACCEPTED_IMAGE_ACCEPT;

  protected readonly query = injectQuery(() => {
    const spec = this.spec();
    const container = this.container();
    const itemId = this.itemId();
    // eslint-disable-next-line @tanstack/query/exhaustive-deps -- container is left out: an item id names one item in one tier, so itemId alone keys its pictures
    return {
      queryKey: spec.imagesKey(itemId),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        apiFetch<{ current: string | null; images: ItemPicture[] }>(spec.imagesUrl(container, itemId), { signal }),
    };
  });
  protected readonly images = computed(() => this.query.data()?.images ?? NO_PICTURES);
  protected readonly current = computed(() => this.query.data()?.current ?? null);
  protected readonly inherited = computed(() => this.images().some((image) => image.inherited));
  protected readonly headingId = computed(() => {
    const prefix = this.spec().headingIdPrefix;
    return prefix ? `${prefix}-${this.itemId()}` : null;
  });

  /** What is being done, so its button can say so; null at rest. */
  protected readonly busy = signal<string | null>(null);
  protected readonly viewing = signal<number | null>(null);
  protected readonly viewed = computed(() => {
    const index = this.viewing();
    return index === null ? undefined : this.images()[index];
  });

  protected walk(step: number): void {
    const count = this.images().length;
    this.viewing.update((index) => (index === null ? null : (index + step + count) % count));
  }

  protected choose(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    void this.run('upload', async () => {
      const form = new FormData();
      form.set('file', file);
      try {
        await apiFetch(this.spec().imagesUrl(this.container(), this.itemId(), 'upload'), { method: 'POST', body: form });
      } catch (error) {
        // The server's sentence, never the fetcher's own words.
        throw error instanceof ApiFetchError ? new Error(apiErrorMessage(error, 'Upload failed')) : error;
      }
    });
  }

  protected act(label: string, action: string, body: Record<string, unknown>): void {
    const spec = this.spec();
    void this.run(label, () => spec.request(spec.imagesUrl(this.container(), this.itemId(), action), 'POST', body));
  }

  // A deleted picture is gone for good (a generated one would have to be
  // drawn, and paid for, again), so ask first, as the Wardrobe does (#311).
  protected async remove(fileId: string): Promise<void> {
    const confirmed = await this.dialogs.confirm({
      body: 'Take this picture down for good? It cannot be rehung.',
      confirmLabel: 'Delete picture',
      tone: 'danger',
    });
    if (confirmed) this.act('delete', 'delete-image', { linkId: fileId });
  }

  private async run(label: string, act: () => Promise<unknown>): Promise<void> {
    const spec = this.spec();
    const itemId = this.itemId();
    this.busy.set(label);
    try {
      await act();
      await Promise.all(spec.refreshKeys(itemId).map((queryKey) => this.queryClient.invalidateQueries({ queryKey })));
    } catch (error) {
      this.toasts.error(spec.describeError(error, 'The picture would not oblige'));
    } finally {
      this.busy.set(null);
    }
  }
}
