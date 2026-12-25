import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import { getErrorMessage } from '@/lib/error-utils';
import { fetchJson } from '@/lib/fetch-helpers';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { WARDROBE_IMAGE_ACCEPT, WARDROBE_IMAGE_MAX_BYTES, WARDROBE_IMAGE_TYPES } from '@/lib/ui/wardrobe/item-image';
import { importProposal } from '@/lib/ui/wardrobe/proposal-import';
import {
  EMPTY_OUTFIT,
  summarizeReview,
  toOutfitDraft,
  toReviewItems,
  type OutfitDraft,
  type ReviewItem,
} from '@/lib/ui/wardrobe/proposal-review';
import { clientUuid } from '@/lib/utils/client-uuid';
import { linkWardrobeItemImage, uploadWardrobeItemImage } from '@/lib/wardrobe/item-images-client';
import type { ProposedOutfit, ProposedWardrobeItem } from '@/lib/wardrobe/proposal/types';
import type { WardrobeContainer } from '@/lib/wardrobe/wardrobe-container';

import { ActivateOnKey } from '../../ui/activate-on-key';
import { FormActions } from '../../ui/form-actions';
import { Icon } from '../../ui/icon';
import { Modal, ModalFooter } from '../../ui/modal';
import { ToastService } from '../../ui/toast.service';
import { ProposalReview } from './proposal-review';

type Stage = 'upload' | 'analyzing' | 'review';

interface VisionProfileOption {
  id: string;
  name: string;
  provider: string;
  modelName: string;
}

interface VisionProfiles {
  profiles: VisionProfileOption[];
  /** What the analysis uses when nothing is chosen; null when no profile can see. */
  defaultProfileId: string | null;
}

const NO_PROFILES: VisionProfileOption[] = [];
/** A file as a data URL. */
function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error('Failed to read file'));
    reader.readAsDataURL(file);
  });
}

/**
 * Import from Image: a reference photograph, read by a vision model, becomes
 * wardrobe items.
 *
 * Choose the picture (and the model, and hints), wait while it is read, then
 * review: edit or drop each piece, and bundle them into an outfit. Unless
 * declined, the photograph itself is each piece's first picture; it goes up
 * once, with the first piece, and the rest link it. A failed attachment never
 * aborts the import.
 */
@Component({
  selector: 'qt-import-from-image-modal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ActivateOnKey, FormActions, Icon, Modal, ModalFooter, ProposalReview],
  host: { class: 'contents' },
  template: `
    <qt-modal
      title="Import from Image"
      [showCloseButton]="true"
      maxWidth="wide"
      [dirty]="dirty()"
      [busy]="importing()"
      bodyClass="qt-dialog-body-default space-y-4 flex-1 overflow-y-auto"
      footerClass="qt-dialog-footer-default flex-shrink-0"
      (closed)="closed.emit()"
    >
      @if (error()) {
        <div role="alert" class="qt-alert-error rounded px-3 py-2 text-sm">{{ error() }}</div>
      }

      @if (stage() !== 'review') {
        @if (preview(); as picture) {
          <div class="relative">
            <img
              [src]="picture"
              alt="Selected reference image"
              class="w-full max-h-64 object-contain rounded border qt-border-default"
            />
            @if (stage() === 'upload') {
              <button
                type="button"
                (click)="removePicture()"
                class="absolute top-2 right-2 qt-button-secondary qt-button-sm !px-2"
                title="Remove image"
                aria-label="Remove image"
              ><qt-icon name="close" class="w-4 h-4" /></button>
            }
          </div>
        } @else {
          <div
            (drop)="onDrop($event)"
            (dragover)="hold($event)"
            (click)="chooser.click()"
            qtActivateOnKey
            role="button"
            tabindex="0"
            aria-label="Choose an image: drop one here or press to browse"
            class="border-2 border-dashed qt-border-default rounded-lg p-8 text-center cursor-pointer hover:qt-border-primary transition-colors"
          >
            <qt-icon name="image" class="w-12 h-12 mx-auto qt-text-secondary mb-3" />
            <p class="text-sm qt-text mb-1">Drop an image here or click to browse</p>
            <p class="text-xs qt-text-secondary">JPEG, PNG, WebP, or GIF up to 10 MB</p>
          </div>
        }
        <!-- Worked by the button above; the name is for the accessible-names gate. -->
        <input #chooser type="file" aria-label="Choose an image" [accept]="accept" (change)="onChosen($event)" class="hidden" />

        <div>
          <label [attr.for]="id + '-vision-profile'" class="qt-label mb-1">Reading the photograph</label>
          <select
            [id]="id + '-vision-profile'"
            (change)="chosenProfileId.set($any($event.target).value || null)"
            [disabled]="stage() === 'analyzing' || vision.isLoading() || profiles().length === 0"
            class="qt-select text-sm w-full"
          >
            @if (vision.isLoading()) {
              <option value="">Consulting the roster of keen-eyed models…</option>
            } @else {
              @for (profile of profiles(); track profile.id) {
                <option [value]="profile.id" [selected]="profile.id === profileId()">{{ profile.name }} ({{ profile.provider }} • {{ profile.modelName }}){{
                  profile.id === vision.data()?.defaultProfileId ? ' — the usual choice' : ''
                }}</option>
              } @empty {
                <option value="">No profile can see pictures</option>
              }
            }
          </select>
          <p class="text-xs qt-text-secondary mt-1">
            Only profiles whose model reads images and whose provider will actually deliver one are listed.
          </p>
        </div>

        <div>
          <label for="wardrobe-image-guidance" class="qt-label mb-1">Hints for the AI (optional)</label>
          <textarea
            id="wardrobe-image-guidance"
            [value]="guidance()"
            (input)="guidance.set($any($event.target).value)"
            rows="2"
            maxlength="2000"
            [disabled]="stage() === 'analyzing'"
            placeholder='Anything specific to focus on or avoid? e.g., "the woman on the left", "ignore the background", "this is a medieval setting"'
            class="qt-textarea text-sm"
          ></textarea>
        </div>

        @if (stage() === 'analyzing') {
          <div class="flex items-center gap-3 px-3 py-2 rounded qt-bg-muted">
            <svg class="w-5 h-5 animate-spin qt-text-primary" viewBox="0 0 24 24" fill="none">
              <circle cx="12" cy="12" r="10" stroke="currentColor" stroke-width="3" class="opacity-25" />
              <path d="M12 2a10 10 0 0110 10" stroke="currentColor" stroke-width="3" stroke-linecap="round" class="opacity-75" />
            </svg>
            <span class="text-sm qt-text-secondary">Scanning image for clothing and accessories...</span>
          </div>
        }
      } @else {
        @if (preview(); as picture) {
          <div class="flex items-start gap-3">
            <img
              [src]="picture"
              alt="Reference image"
              class="w-20 h-20 object-cover rounded border qt-border-default flex-shrink-0"
            />
            <div class="flex-1 min-w-0">
              <p class="text-sm qt-text">{{ items().length }} item{{ items().length !== 1 ? 's' : '' }} identified</p>
              @if (analyzedBy()) {
                <p class="text-xs qt-text-secondary mt-1">Read by {{ analyzedBy() }}</p>
              }
              <p class="text-xs qt-text-secondary mt-1">Edit any field below before importing. Deselect items you don't want.</p>
            </div>
            <button type="button" (click)="startAgain()" class="qt-button-secondary qt-button-sm flex-shrink-0">Re-analyze</button>
          </div>
        }

        <label class="flex items-start gap-3 cursor-pointer px-3 py-2 rounded qt-bg-muted">
          <input
            type="checkbox"
            [checked]="keepPhotograph()"
            (change)="keepPhotograph.set($any($event.target).checked)"
            class="qt-checkbox mt-0.5"
          />
          <span class="flex-1 min-w-0">
            <span class="text-sm qt-text block">The photograph will be kept as each piece's first picture</span>
            <span class="text-xs qt-text-secondary block mt-0.5">Pressed into every garment's album, and the outfit's too. Untick it to leave the albums blank.</span>
          </span>
        </label>

        <qt-proposal-review
          [items]="items()"
          (itemsChanged)="items.set($event)"
          [outfit]="outfit()"
          (outfitChanged)="outfit.set($event)"
        />
      }

      <ng-container qtModalFooter>
        @switch (stage()) {
          @case ('upload') {
            <qt-form-actions
              submitLabel="Analyze Image"
              cancelLabel="Cancel"
              [disabled]="!file()"
              (cancelled)="closed.emit()"
              (submitted)="analyze()"
            />
          }
          @case ('analyzing') {
            <qt-form-actions submitLabel="Analyzing..." cancelLabel="Cancel" loading disabled />
          }
          @case ('review') {
            <qt-form-actions
              [submitLabel]="importLabel()"
              cancelLabel="Cancel"
              [loading]="importing()"
              [disabled]="summary().selectedCount === 0 || summary().outfitTitleMissing"
              (cancelled)="closed.emit()"
              (submitted)="import()"
            />
          }
        }
      </ng-container>
    </qt-modal>
  `,
})
export class ImportFromImageModal {
  readonly characterId = input.required<string>();

  readonly closed = output<void>();
  readonly imported = output<void>();

  private readonly toasts = inject(ToastService);
  protected readonly id = clientUuid();
  protected readonly accept = WARDROBE_IMAGE_ACCEPT;

  protected readonly stage = signal<Stage>('upload');
  protected readonly file = signal<File | null>(null);
  /** The picture as a data URL, to show. */
  protected readonly preview = signal<string | null>(null);
  protected readonly guidance = signal('');
  protected readonly error = signal<string | null>(null);
  protected readonly items = signal<ReviewItem[]>([]);
  protected readonly outfit = signal<OutfitDraft>(EMPTY_OUTFIT);
  protected readonly keepPhotograph = signal(true);
  /** Which model read the photograph. */
  protected readonly analyzedBy = signal<string | null>(null);
  protected readonly importing = signal(false);
  /** A picture or a hint was given. A review always has its picture, so it is covered too. */
  protected readonly dirty = computed(() => this.file() !== null || this.guidance().trim() !== '');

  protected readonly vision = injectQuery(() => ({
    queryKey: queryKeys.wardrobe.visionProfiles,
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      apiFetch<VisionProfiles>('/api/v1/wardrobe?action=analyze-image', { signal }),
  }));
  protected readonly profiles = computed(() => this.vision.data()?.profiles ?? NO_PROFILES);
  /** The operator's pick; null means whatever the server would choose. */
  protected readonly chosenProfileId = signal<string | null>(null);
  protected readonly profileId = computed(() => this.chosenProfileId() ?? this.vision.data()?.defaultProfileId ?? '');

  protected readonly summary = computed(() => summarizeReview(this.items(), this.outfit()));
  protected readonly importLabel = computed(() => {
    const { selectedCount, willCreateOutfit } = this.summary();
    return `Import ${selectedCount} Item${selectedCount !== 1 ? 's' : ''}${willCreateOutfit ? ' + Outfit' : ''}`;
  });

  // ---- choosing the picture --------------------------------------------------

  protected onChosen(event: Event): void {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (file) void this.choose(file);
  }

  protected onDrop(event: DragEvent): void {
    this.hold(event);
    const file = event.dataTransfer?.files[0];
    if (file) void this.choose(file);
  }

  protected hold(event: Event): void {
    event.preventDefault();
    event.stopPropagation();
  }

  protected removePicture(): void {
    this.file.set(null);
    this.preview.set(null);
  }

  private async choose(file: File): Promise<void> {
    if (!WARDROBE_IMAGE_TYPES.has(file.type)) {
      this.toasts.error('Unsupported file type. Use JPEG, PNG, WebP, or GIF.');
      return;
    }
    if (file.size > WARDROBE_IMAGE_MAX_BYTES) {
      this.toasts.error('Image is too large. Maximum file size is 10 MB.');
      return;
    }
    this.file.set(file);
    this.error.set(null);
    // A picture that cannot be shown is reported when it is read for the model.
    const picture = await readAsDataUrl(file).catch(() => null);
    if (picture && this.file() === file) this.preview.set(picture);
  }

  // ---- having it read ----------------------------------------------------------

  protected async analyze(): Promise<void> {
    const file = this.file();
    if (!file) return;
    const profileId = this.profileId();
    this.stage.set('analyzing');
    this.error.set(null);
    try {
      const image = (await readAsDataUrl(file)).split(',')[1];
      const result = await fetchJson<{
        proposedItems: ProposedWardrobeItem[];
        proposedOutfit: ProposedOutfit | null;
        provider: string;
        model: string;
      }>('/api/v1/wardrobe?action=analyze-image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          image,
          mimeType: file.type,
          guidance: this.guidance().trim() || undefined,
          profileId: profileId || undefined,
        }),
      });
      if (!result.ok || !result.data) throw new Error(result.error || 'Analysis failed');
      const { proposedItems, proposedOutfit, provider, model } = result.data;
      if (proposedItems.length === 0) {
        this.error.set(
          'No clothing items were identified in this image. Try a different image or add guidance notes.',
        );
        this.stage.set('upload');
        return;
      }
      const reader = this.profiles().find((profile) => profile.id === profileId);
      this.analyzedBy.set(
        reader ? `${reader.name} (${reader.provider} • ${reader.modelName})` : `${provider} • ${model}`,
      );
      this.items.set(toReviewItems(proposedItems));
      this.outfit.set(toOutfitDraft(proposedOutfit, proposedItems.length));
      this.stage.set('review');
    } catch (error) {
      this.error.set(getErrorMessage(error, 'Analysis failed'));
      this.stage.set('upload');
    }
  }

  protected startAgain(): void {
    this.stage.set('upload');
    this.items.set([]);
    this.outfit.set(EMPTY_OUTFIT);
    this.error.set(null);
  }

  // ---- making the pieces ---------------------------------------------------------

  protected async import(): Promise<void> {
    const pieces = this.items().filter((item) => item.selected);
    if (pieces.length === 0) return;
    // Every piece is made in the character's own wardrobe.
    const container: WardrobeContainer = { scope: 'character', id: this.characterId() };
    const outfit = this.summary().willCreateOutfit ? this.outfit() : null;
    const photograph = this.keepPhotograph() ? this.file() : null;
    let photographFileId: string | null = null;
    let pictureFailures = 0;

    // The bytes go up once, with the first piece; every later one links that
    // picture. Never throws: the garment stands without it.
    const attachPhotograph = async (itemId: string, title: string): Promise<void> => {
      if (!photograph) return;
      try {
        if (photographFileId) {
          await linkWardrobeItemImage(itemId, container, photographFileId);
        } else {
          const { image } = await uploadWardrobeItemImage(itemId, container, photograph, 'imported');
          photographFileId = image.fileId;
        }
      } catch (error) {
        pictureFailures += 1;
        console.warn('[ImportFromImageModal] Failed to attach the photograph to item:', title, getErrorMessage(error));
      }
    };

    this.importing.set(true);
    try {
      const result = await importProposal(
        { container, logLabel: 'ImportFromImageModal' },
        { pieces, outfit, afterCreate: (item, title) => attachPhotograph(item.id, title) },
      );
      const count = result.created.length;
      if (count === 0) {
        this.toasts.error('Failed to import wardrobe items');
        return;
      }
      this.toasts.success(
        count === 1 ? '1 wardrobe item imported from image' : `${count} wardrobe items imported from image`,
      );
      if (result.outfitOutcome === 'created') {
        this.toasts.success(`Outfit "${this.outfit().title.trim()}" assembled from ${count} pieces`);
      } else if (result.outfitOutcome === 'failed') {
        this.toasts.error('The pieces were imported, but the outfit could not be assembled');
      } else if (result.outfitOutcome === 'too-few') {
        this.toasts.error('Too few pieces were imported to assemble an outfit');
      }
      if (pictureFailures > 0) {
        this.toasts.warning(
          pictureFailures === 1
            ? 'One piece arrived without its photograph; the darkroom mislaid it. You may attach it by hand.'
            : `${pictureFailures} pieces arrived without their photograph; the darkroom mislaid them. You may attach it by hand.`,
        );
      }
      this.imported.emit();
      this.closed.emit();
    } catch {
      this.toasts.error('Failed to import wardrobe items');
    } finally {
      this.importing.set(false);
    }
  }
}
