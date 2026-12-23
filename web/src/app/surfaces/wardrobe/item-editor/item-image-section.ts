import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { injectMutation, injectQuery, QueryClient } from '@tanstack/angular-query';

import { getErrorMessage } from '@/lib/error-utils';
import { pickProfileId } from '@/lib/profiles/pick';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import type { WardrobeItem } from '@/lib/schemas/wardrobe.types';
import {
  WARDROBE_IMAGE_ACCEPT,
  WARDROBE_IMAGE_MAX_BYTES,
  WARDROBE_IMAGE_TYPES,
  pictureCaption,
  profileLabel,
  type ImageProfileOption,
} from '@/lib/ui/wardrobe/item-image';
import {
  WardrobeImageRequestError,
  deleteWardrobeItemImage,
  generateWardrobeItemImage,
  setCurrentWardrobeItemImage,
  uploadWardrobeItemImage,
  wardrobeImageThumbnailUrl,
  wardrobeImageUrl,
  wardrobeImagesContainerKey,
  wardrobeItemImagesUrl,
  type WardrobeItemImageGenerateResponse,
  type WardrobeItemImageSummary,
  type WardrobeItemImagesResponse,
} from '@/lib/wardrobe/item-images-client';
import type { WardrobeContainer } from '@/lib/wardrobe/wardrobe-container';

import { injectChatSettings } from '../../../data/chat-settings';
import { injectImageProfiles } from '../../../data/profiles';
import { DialogService } from '../../../ui/dialog.service';
import { Icon } from '../../../ui/icon';
import { ToastService } from '../../../ui/toast.service';
import { ItemImageViewer } from '../../item-browser/item-image-viewer';

const NO_IMAGES: WardrobeItemImageSummary[] = [];
const NO_PROFILES: ImageProfileOption[] = [];

/**
 * The pictures of an item that exists: the current one, Generate (with a
 * profile picker) and Upload, a caption saying who drew it, and every picture
 * it has had, each of which can be made current or taken down.
 */
@Component({
  selector: 'qt-wardrobe-item-pictures',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, ItemImageViewer, NgTemplateOutlet],
  host: { class: 'block' },
  template: `
    <ng-template #spinner>
      <div class="animate-spin rounded-full h-8 w-8 border-b-2 qt-border-primary" role="status" aria-label="Generating a picture"></div>
    </ng-template>

    <ng-template #buttons>
      <div class="flex flex-wrap items-center gap-2">
        <div class="inline-flex">
          <button
            type="button"
            class="qt-button-secondary qt-button-sm rounded-r-none"
            (click)="generate.mutate(null)"
            [disabled]="busy() || noProfiles()"
            [attr.title]="noProfiles() ? 'No image profiles are configured' : 'Paint it with the designated wardrobe profile'"
          ><qt-icon name="sparkles" class="w-4 h-4 mr-1" />{{ generating() ? 'Generating…' : 'Generate' }}</button>
          <button
            type="button"
            class="qt-button-secondary qt-button-sm rounded-l-none border-l qt-border-default px-2"
            (click)="pickerOpen.set(!pickerOpen())"
            [disabled]="busy() || noProfiles()"
            aria-label="Choose an image profile"
            [attr.aria-expanded]="pickerOpen()"
            title="Choose another image profile, just this once"
          ><qt-icon name="chevron-down" class="w-4 h-4" /></button>
        </div>
        <button
          type="button"
          class="qt-button-secondary qt-button-sm"
          (click)="file.click()"
          [disabled]="busy()"
          title="Hang a picture of your own (JPEG, PNG, WebP or GIF; 10 MB at most)"
        ><qt-icon name="upload" class="w-4 h-4 mr-1" />{{ upload.isPending() ? 'Uploading…' : 'Upload' }}</button>
        <input
          #file
          type="file"
          [accept]="accept"
          class="hidden"
          (change)="chooseFile($event)"
          data-testid="wardrobe-item-image-upload-input"
          aria-label="Upload a picture"
        />
      </div>
    </ng-template>

    <section aria-label="Picture" data-testid="wardrobe-item-image-section">
      <span class="qt-label mb-1 block">Picture</span>

      @if (current(); as picture) {
        <div class="relative inline-block">
          <button
            type="button"
            (click)="view(picture.fileId)"
            class="block cursor-zoom-in"
            title="View full size"
            [attr.aria-label]="'View the picture of ' + item().title + ' full size'"
          >
            <img
              [src]="imageUrl(picture.fileId)"
              [alt]="'Picture of ' + item().title"
              class="max-h-[16rem] w-auto rounded border qt-border-default qt-bg-muted"
              data-testid="wardrobe-item-image-current"
            />
          </button>
          @if (generating()) {
            <div class="absolute inset-0 flex items-center justify-center rounded qt-bg-overlay-medium">
              <ng-container [ngTemplateOutlet]="spinner" />
            </div>
          }
        </div>
        <div class="mt-2 flex flex-wrap items-center justify-between gap-2">
          <ng-container [ngTemplateOutlet]="buttons" />
          @if (caption()) {
            <span class="qt-text-xs qt-text-secondary" data-testid="wardrobe-item-image-caption">{{ caption() }}</span>
          }
        </div>
      } @else {
        <div
          class="flex flex-col items-center justify-center gap-3 rounded border-2 border-dashed qt-border-default px-4 py-6 text-center"
          style="min-height: 10rem"
        >
          @if (generating()) {
            <ng-container [ngTemplateOutlet]="spinner" />
            <p class="qt-text-small qt-text-secondary italic">The artist is at the easel…</p>
          } @else {
            <p class="qt-text-small qt-text-secondary italic">{{ query.isLoading() ? 'Fetching the portfolio…' : 'No picture yet' }}</p>
          }
          <ng-container [ngTemplateOutlet]="buttons" />
        </div>
      }

      @if (refusalNotice()) {
        <div role="alert" class="mt-2 rounded border qt-border-warning/50 qt-bg-warning/10 px-3 py-2 qt-text-small qt-text-warning">{{ refusalNotice() }}</div>
      }

      @if (pickerOpen() && !noProfiles()) {
        <div class="mt-2 qt-card py-2 px-3 qt-bg-muted/30 flex flex-wrap items-center gap-2">
          <label [attr.for]="profileFieldId()" class="text-sm qt-text-secondary">Image model</label>
          <select
            [id]="profileFieldId()"
            class="qt-select flex-1 min-w-[12rem]"
            aria-label="Image model"
            (change)="pickedProfileId.set($any($event.target).value || null)"
          >
            @for (profile of profiles(); track profile.id) {
              <option [value]="profile.id" [selected]="profile.id === profileId()">{{ labelOf(profile) }}{{
                profile.id === designatedProfileId() ? ' · designated' : ''
              }}</option>
            }
          </select>
          <button
            type="button"
            class="qt-button-primary qt-button-sm"
            (click)="generate.mutate(profileId())"
            [disabled]="busy() || !profileId()"
          >{{ generating() ? 'Generating…' : 'Generate with this' }}</button>
          <button type="button" class="qt-button-ghost qt-button-sm" (click)="pickerOpen.set(false)">Cancel</button>
        </div>
      }

      @if (images().length > 0) {
        <div class="mt-2">
          <span class="qt-text-xs qt-text-secondary block mb-1">History</span>
          <ul class="flex flex-wrap gap-2" aria-label="Picture history">
            @for (image of images(); track image.fileId) {
              @let isCurrent = image.fileId === currentId();
              <li
                class="group relative rounded overflow-hidden border-2"
                [class]="isCurrent ? 'qt-border-primary' : 'qt-border-default'"
                data-testid="wardrobe-item-image-history-entry"
              >
                <button
                  type="button"
                  (click)="view(image.fileId)"
                  class="block cursor-zoom-in"
                  [attr.title]="image.prompt ?? 'View full size'"
                  [attr.aria-label]="isCurrent ? 'View the current picture full size' : 'View this earlier picture full size'"
                >
                  <img
                    [src]="thumbnailUrl(image.fileId)"
                    [alt]="isCurrent ? 'Current picture' : 'Earlier picture'"
                    class="block w-16 h-16 object-cover qt-bg-muted"
                    loading="lazy"
                  />
                </button>
                <!-- The hover buttons sit over the thumbnail; the empty part of
                     this layer lets clicks through to the view button. -->
                <div
                  class="pointer-events-none absolute inset-0 flex flex-col items-stretch justify-end gap-0.5 p-0.5 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity"
                >
                  @if (!isCurrent) {
                    <button
                      type="button"
                      class="pointer-events-auto qt-button-secondary qt-button-sm !px-1 !py-0 qt-text-xs"
                      (click)="setCurrent.mutate(image.fileId)"
                      [disabled]="busy()"
                      title="Make current"
                    >Make current</button>
                  }
                  <button
                    type="button"
                    class="pointer-events-auto qt-button-secondary qt-button-sm !px-1 !py-0 qt-text-xs qt-text-destructive"
                    (click)="takeDown(image.fileId)"
                    [disabled]="busy()"
                    title="Delete this picture"
                  >Delete</button>
                </div>
              </li>
            }
          </ul>
        </div>
      }

      @if (viewing(); as shown) {
        <qt-item-image-viewer
          kind="wardrobe"
          [itemId]="item().id"
          [itemTitle]="item().title"
          [container]="container()"
          [fileId]="shown.fileId"
          [note]="shown.note"
          [walkable]="images().length > 1"
          [atStart]="shown.index === 0"
          [atEnd]="shown.index === images().length - 1"
          (closed)="viewingIndex.set(null)"
          (previousChosen)="walk(-1)"
          (nextChosen)="walk(1)"
        />
      }
    </section>
  `,
})
export class WardrobeItemPictures {
  readonly item = input.required<WardrobeItem>();
  /** The item's home: the wardrobe its edit route is addressed through. */
  readonly container = input.required<WardrobeContainer>();

  /** The current picture changed, so the lists can refresh. */
  readonly imageChanged = output<void>();

  private readonly queryClient = inject(QueryClient);
  private readonly toasts = inject(ToastService);
  private readonly dialogs = inject(DialogService);

  protected readonly accept = WARDROBE_IMAGE_ACCEPT;
  protected readonly imageUrl = wardrobeImageUrl;
  protected readonly thumbnailUrl = wardrobeImageThumbnailUrl;
  protected readonly labelOf = profileLabel;

  protected readonly pickerOpen = signal(false);
  protected readonly pickedProfileId = signal<string | null>(null);
  protected readonly refusalNotice = signal<string | null>(null);
  // The last generation's answer: the only place the profile's name and the
  // reroute are known, so the caption uses it while that picture is current.
  private readonly lastGeneration = signal<WardrobeItemImageGenerateResponse | null>(null);

  protected readonly query = injectQuery(() => {
    const itemId = this.item().id;
    const container = this.container();
    // eslint-disable-next-line @tanstack/query/exhaustive-deps -- the container is in the key, serialized
    return {
      queryKey: queryKeys.wardrobe.images(itemId, wardrobeImagesContainerKey(container)),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        apiFetch<WardrobeItemImagesResponse>(wardrobeItemImagesUrl(itemId, container), { signal }),
    };
  });
  protected readonly images = computed(() => this.query.data()?.images ?? NO_IMAGES);
  protected readonly currentId = computed(() => this.query.data()?.current ?? this.item().imageFileId ?? null);
  protected readonly current = computed(
    () => this.images().find((image) => image.fileId === this.currentId()) ?? null,
  );
  protected readonly caption = computed(() =>
    pictureCaption(this.current(), this.lastGeneration(), this.container().scope !== 'character'),
  );

  private readonly profileList = injectImageProfiles<ImageProfileOption>();
  protected readonly profiles = computed(() => this.profileList.data() ?? NO_PROFILES);
  protected readonly noProfiles = computed(() => this.profiles().length === 0);
  private readonly designated = injectChatSettings((settings) => settings.wardrobeImageSettings?.imageProfileId ?? null);
  protected readonly designatedProfileId = computed(() => this.designated.data() ?? null);
  // Until the operator picks, the picker shows the designated profile, or the default.
  protected readonly profileId = computed(
    () =>
      this.pickedProfileId() ??
      pickProfileId(this.profiles(), { preferredId: this.designatedProfileId(), lastResort: 'first' }),
  );
  protected readonly profileFieldId = computed(() => `wardrobe-item-image-profile-${this.item().id}`);

  protected readonly viewingIndex = signal<number | null>(null);
  protected readonly viewing = computed(() => {
    const index = this.viewingIndex();
    const images = this.images();
    const image = index === null ? undefined : images[index];
    if (index === null || !image) return null;
    const which = image.fileId === this.currentId() ? 'Current picture' : 'Earlier picture';
    return { index, fileId: image.fileId, note: images.length > 1 ? `${which} · ${index + 1} of ${images.length}` : which };
  });

  protected readonly generate = injectMutation(() => ({
    mutationFn: (profileId: string | null) => generateWardrobeItemImage(this.item().id, this.container(), profileId),
    onMutate: () => this.refusalNotice.set(null),
    onSuccess: async (result: WardrobeItemImageGenerateResponse) => {
      this.lastGeneration.set(result);
      this.pickerOpen.set(false);
      this.toasts.success(
        result.rerouted ? 'The portrait is hung — drawn at the uncensored desk' : 'The portrait is hung',
      );
      await this.afterChange();
    },
    onError: (error: Error) => {
      if (error instanceof WardrobeImageRequestError && error.status === 422 && error.refusal?.refused !== false) {
        const last = error.refusal?.trail?.at(-1);
        const why = last?.detail ? ` (${last.detail})` : '';
        this.refusalNotice.set(`${last?.profileName ?? 'The artist'} declined to paint it${why}. Try another profile.`);
        this.pickerOpen.set(true);
        return;
      }
      this.toasts.error(getErrorMessage(error, 'Failed to generate a picture'));
    },
  }));
  protected readonly upload = injectMutation(() => ({
    mutationFn: (file: File) => uploadWardrobeItemImage(this.item().id, this.container(), file, 'uploaded'),
    onSuccess: async () => {
      this.lastGeneration.set(null);
      this.refusalNotice.set(null);
      this.toasts.success('Picture hung');
      await this.afterChange();
    },
    onError: (error: Error) => this.toasts.error(getErrorMessage(error, 'Failed to upload the picture')),
  }));
  protected readonly setCurrent = injectMutation(() => ({
    mutationFn: (fileId: string) => setCurrentWardrobeItemImage(this.item().id, this.container(), fileId),
    onSuccess: () => this.afterChange(),
    onError: (error: Error) => this.toasts.error(getErrorMessage(error, 'Failed to change the picture')),
  }));
  private readonly deletion = injectMutation(() => ({
    mutationFn: (fileId: string) => deleteWardrobeItemImage(this.item().id, this.container(), fileId),
    onSuccess: async () => {
      this.toasts.success('Picture taken down');
      await this.afterChange();
    },
    onError: (error: Error) => this.toasts.error(getErrorMessage(error, 'Failed to delete the picture')),
  }));

  protected readonly generating = this.generate.isPending;
  protected readonly busy = computed(
    () => this.generating() || this.upload.isPending() || this.setCurrent.isPending() || this.deletion.isPending(),
  );

  protected view(fileId: string): void {
    const index = this.images().findIndex((image) => image.fileId === fileId);
    if (index >= 0) this.viewingIndex.set(index);
  }

  protected walk(step: number): void {
    this.viewingIndex.update((index) => (index === null ? null : index + step));
  }

  protected chooseFile(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    // Reset so choosing the same file again still fires a change.
    input.value = '';
    if (!file) return;
    if (!WARDROBE_IMAGE_TYPES.has(file.type)) {
      this.toasts.error('Only JPEG, PNG, WebP or GIF pictures may be hung');
      return;
    }
    if (file.size > WARDROBE_IMAGE_MAX_BYTES) {
      this.toasts.error('That picture weighs more than 10 MB; the easel will not bear it');
      return;
    }
    this.upload.mutate(file);
  }

  protected async takeDown(fileId: string): Promise<void> {
    const confirmed = await this.dialogs.confirm({
      body: 'Take this picture down for good? It cannot be rehung.',
      confirmLabel: 'Delete picture',
      tone: 'danger',
    });
    if (confirmed) this.deletion.mutate(fileId);
  }

  /** After any change to the pictures: refresh the history, and every list that shows the current one. */
  private async afterChange(): Promise<void> {
    await this.queryClient.invalidateQueries({ queryKey: queryKeys.wardrobe.images(this.item().id) });
    void this.queryClient.invalidateQueries({ queryKey: queryKeys.wardrobe.all });
    this.imageChanged.emit();
  }
}

/**
 * The item editor's Picture section, directly under the title. A new item has
 * no id to hang a picture on, so for one it only says so. The port of
 * `WardrobeItemImageSection`
 * (`components/wardrobe/wardrobe-item-editor/WardrobeItemImageSection.tsx`).
 */
@Component({
  selector: 'qt-wardrobe-item-image-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [WardrobeItemPictures],
  host: { class: 'block' },
  template: `
    @if (sitter(); as at) {
      <qt-wardrobe-item-pictures [item]="at.item" [container]="at.container" (imageChanged)="imageChanged.emit()" />
    } @else {
      <section aria-label="Picture" data-testid="wardrobe-item-image-section">
        <span class="qt-label mb-1 block">Picture</span>
        <div
          class="flex items-center justify-center rounded border-2 border-dashed qt-border-default px-4 py-6 text-center"
          data-testid="wardrobe-item-image-inert"
        >
          <p class="qt-text-small qt-text-secondary italic">Save the item first; then it may sit for its portrait.</p>
        </div>
      </section>
    }
  `,
})
export class WardrobeItemImageSection {
  /** The item being edited; null while a new one is made. */
  readonly item = input.required<WardrobeItem | null>();
  readonly container = input.required<WardrobeContainer | null>();
  readonly imageChanged = output<void>();

  protected readonly sitter = computed(() => {
    const item = this.item();
    const container = this.container();
    return item && container ? { item, container } : null;
  });
}
