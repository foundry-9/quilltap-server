import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';

import type { FileUploadedResponse } from '@/lib/api/contract/responses/files';
import type { ImageCreatedResponse } from '@/lib/api/contract/responses/images';
import { isVisionImageType, VISION_IMAGE_ACCEPT, VISION_IMAGE_FORMATS } from '@/lib/files/accepted-image-types';
import { buildMountFileRawUrl } from '@/lib/files/mount-file-url';
import { mimeTypeForName } from '@/lib/folder-browser/preview-kind';
import type { LibraryEntry } from '@/lib/library/source';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import type { DescriptionSourceType } from '@/lib/ui/character/ai-wizard';

import { Icon } from '../../../ui/icon';
import { Spinner } from '../../../ui/spinner';
import { ToastService } from '../../../ui/toast.service';
import { avatarPickerChoices } from '../../library/avatar-picker';
import { LibraryPickerModal } from '../../library/library-picker-modal';
import { AiWizardStore } from './ai-wizard-store';

const SOURCE_OPTIONS: ReadonlyArray<{ value: DescriptionSourceType; label: string; description: string }> = [
  {
    value: 'existing',
    label: 'Use existing character data',
    description: 'Derive physical appearance from the description and personality fields',
  },
  {
    value: 'upload',
    label: 'Upload a new image',
    description: 'Upload an image to analyze and generate physical description',
  },
  {
    value: 'gallery',
    label: 'Select from gallery',
    description: "Choose an existing image from the character's gallery",
  },
  {
    value: 'document',
    label: 'Upload a document',
    description: 'Upload a text, Markdown, or PDF file with character details',
  },
  {
    value: 'skip',
    label: 'Skip physical description',
    description: "Don't generate physical descriptions for this character",
  },
];

let nextStepId = 0;

/**
 * Step 2: what the physical description is drawn from.
 */
@Component({
  selector: 'qt-ai-wizard-source-step',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, LibraryPickerModal, Spinner],
  host: { class: 'block space-y-6' },
  template: `
    <div>
      <h3 class="qt-heading-4 qt-text mb-2">Physical Description Source</h3>
      <p class="text-sm qt-text-secondary">Choose how to generate physical descriptions for image generation.</p>
    </div>

    <div class="space-y-3">
      @for (option of options; track option.value) {
        <label
          class="flex items-start gap-3 p-4 rounded-lg border cursor-pointer transition-colors"
          [class]="wizard.source() === option.value ? 'qt-border-primary qt-bg-primary/5' : 'qt-border-default hover:qt-border-muted-foreground/50'"
        >
          <input
            type="radio"
            class="mt-1"
            [name]="id + '-source'"
            [value]="option.value"
            [checked]="wizard.source() === option.value"
            (change)="wizard.chooseSource(option.value)"
          />
          <div>
            <div class="font-medium qt-text">{{ option.label }}</div>
            <div class="text-sm qt-text-secondary">{{ option.description }}</div>
          </div>
        </label>
      }
    </div>

    @if (wizard.source() === 'upload') {
      <div class="border qt-border-default rounded-lg p-4 qt-bg-muted/20 space-y-4">
        <h4 class="font-medium qt-text">Upload Image</h4>
        @if (wizard.uploadedImage(); as image) {
          <div class="space-y-3">
            <div class="relative w-32 h-32 rounded-lg overflow-hidden border qt-border-default">
              <img [src]="image.shown" alt="Uploaded" class="w-full h-full object-cover" />
            </div>
            <button type="button" class="text-sm qt-text-destructive hover:underline" (click)="wizard.uploadedImage.set(null)">Remove image</button>
          </div>
        } @else {
          <div>
            <input
              #imageInput
              type="file"
              class="sr-only"
              [accept]="imageAccept"
              [id]="id + '-image'"
              [disabled]="uploadingImage()"
              (change)="uploadImage(imageInput)"
            />
            <label
              [attr.for]="id + '-image'"
              class="flex flex-col items-center justify-center w-full h-32 border-2 border-dashed rounded-lg cursor-pointer transition-colors"
              [class]="dropClass(uploadingImage())"
            >
              @if (uploadingImage()) {
                <div class="flex items-center gap-2 qt-text-secondary">
                  <qt-spinner svgClass="w-5 h-5" />
                  <span>Uploading...</span>
                </div>
              } @else {
                <qt-icon name="image" class="w-8 h-8 qt-text-secondary mb-2" />
                <span class="text-sm qt-text-secondary">Click to upload image</span>
                <span class="text-xs qt-text-secondary mt-1">{{ imageFormats }}</span>
              }
            </label>
          </div>
        }
        @if (imageError(); as message) {
          <p class="text-sm qt-text-destructive">{{ message }}</p>
        }
      </div>
    }

    @if (wizard.source() === 'gallery') {
      <div class="border qt-border-default rounded-lg p-4 qt-bg-muted/20 space-y-4">
        <h4 class="font-medium qt-text">Select from Gallery</h4>
        @if (wizard.galleryImage(); as image) {
          <div class="space-y-3">
            <div class="relative w-32 h-32 rounded-lg overflow-hidden border qt-border-default">
              <img [src]="image.shown" alt="Selected" class="w-full h-full object-cover" />
            </div>
            <button type="button" class="qt-button-secondary text-sm" (click)="browsing.set(true)">Change selection</button>
          </div>
        } @else {
          <button type="button" class="qt-button-secondary" (click)="browsing.set(true)">Browse Gallery</button>
        }
        <!-- Over the wizard: a character's album and rolls and All photos, or All photos alone for one not saved yet. -->
        <qt-library-picker-modal
          [open]="browsing()"
          title="Select Image"
          [choices]="galleryChoices()"
          (picked)="pickFromGallery($event)"
          (closed)="browsing.set(false)"
        />
      </div>
    }

    @if (wizard.source() === 'document') {
      <div class="border qt-border-default rounded-lg p-4 qt-bg-muted/20 space-y-4">
        <h4 class="font-medium qt-text">Upload Document</h4>
        @if (wizard.uploadedDocument(); as paper) {
          <div class="space-y-3">
            <div class="flex items-center gap-3 p-3 rounded-lg border qt-border-default qt-bg-default">
              <qt-icon name="file" class="w-8 h-8 qt-text-secondary flex-shrink-0" />
              <div class="flex-1 min-w-0">
                <div class="font-medium qt-text truncate">{{ paper.shown }}</div>
                <div class="text-sm qt-text-secondary">Document uploaded</div>
              </div>
            </div>
            <button type="button" class="text-sm qt-text-destructive hover:underline" (click)="wizard.uploadedDocument.set(null)">
              Remove document
            </button>
          </div>
        } @else {
          <div>
            <input
              #documentInput
              type="file"
              class="sr-only"
              accept=".txt,.md,.markdown,.pdf,text/plain,text/markdown,application/pdf"
              [id]="id + '-document'"
              [disabled]="uploadingDocument()"
              (change)="uploadDocument(documentInput)"
            />
            <label
              [attr.for]="id + '-document'"
              class="flex flex-col items-center justify-center w-full h-32 border-2 border-dashed rounded-lg cursor-pointer transition-colors"
              [class]="dropClass(uploadingDocument())"
            >
              @if (uploadingDocument()) {
                <div class="flex items-center gap-2 qt-text-secondary">
                  <qt-spinner svgClass="w-5 h-5" />
                  <span>Uploading...</span>
                </div>
              } @else {
                <qt-icon name="file" class="w-8 h-8 qt-text-secondary mb-2" />
                <span class="text-sm qt-text-secondary">Click to upload document</span>
                <span class="text-xs qt-text-secondary mt-1">Text, Markdown, or PDF</span>
              }
            </label>
          </div>
        }
        @if (documentError(); as message) {
          <p class="text-sm qt-text-destructive">{{ message }}</p>
        }
      </div>
    }

    @if (wizard.needsVisionProfile()) {
      <div class="p-4 rounded-lg border qt-border-warning/50 qt-bg-warning/10 space-y-3">
        <div class="flex items-start gap-2">
          <qt-icon name="alert-triangle" class="w-5 h-5 qt-text-warning mt-0.5 flex-shrink-0" />
          <div>
            <h4 class="font-medium qt-text">Vision Profile Required</h4>
            <p class="text-sm qt-text-secondary">
              Your selected AI model cannot process images. Please select a vision-capable model to analyze the image.
            </p>
          </div>
        </div>
        @if (wizard.visionProfiles().length > 0) {
          <div>
            <label [attr.for]="id + '-vision'" class="qt-label">Vision Profile *</label>
            <select #vision [id]="id + '-vision'" class="qt-select" (change)="wizard.visionProfileId.set(vision.value)">
              <option value="" [selected]="!wizard.visionProfileId()">Select a vision-capable profile...</option>
              @for (profile of wizard.visionProfiles(); track profile.id) {
                <option [value]="profile.id" [selected]="profile.id === wizard.visionProfileId()">
                  {{ profile.name }} ({{ profile.provider }} - {{ profile.modelName }})
                </option>
              }
            </select>
          </div>
        } @else {
          <p class="text-sm qt-text-destructive">
            No vision-capable profiles available. Please create a profile with OpenAI, Anthropic, Google, or Grok.
          </p>
        }
      </div>
    }
  `,
})
export class AiWizardSourceStep {
  protected readonly wizard = inject(AiWizardStore);
  private readonly toasts = inject(ToastService);
  protected readonly id = `qt-ai-wizard-source-${++nextStepId}`;
  protected readonly options = SOURCE_OPTIONS;
  /** What the upload takes, less SVG: the picture goes on to a vision model, and none can be sent one (#1089). */
  protected readonly imageAccept = VISION_IMAGE_ACCEPT;
  protected readonly imageFormats = VISION_IMAGE_FORMATS;

  protected readonly uploadingImage = signal(false);
  protected readonly imageError = signal<string | null>(null);
  protected readonly uploadingDocument = signal(false);
  protected readonly documentError = signal<string | null>(null);
  protected readonly browsing = signal(false);
  protected readonly galleryChoices = computed(() => avatarPickerChoices(this.wizard.characterId()));

  protected dropClass(uploading: boolean): string {
    return uploading
      ? 'qt-border-default qt-bg-muted/50 cursor-not-allowed'
      : 'qt-border-default hover:qt-border-primary hover:qt-bg-primary/5';
  }

  protected async uploadImage(input: HTMLInputElement): Promise<void> {
    const form = formOf(input);
    if (!form) return;
    this.uploadingImage.set(true);
    this.imageError.set(null);
    try {
      const { data } = await apiFetch<ImageCreatedResponse>('/api/v1/images', { method: 'POST', body: form });
      this.wizard.uploadedImage.set({ id: data.id, shown: data.url || `/api/v1/files/${data.id}` });
    } catch (error) {
      this.imageError.set(apiErrorMessage(error, 'Failed to upload image'));
    } finally {
      this.uploadingImage.set(false);
      input.value = '';
    }
  }

  protected async uploadDocument(input: HTMLInputElement): Promise<void> {
    const form = formOf(input);
    if (!form) return;
    const { name } = form.get('file') as File;
    this.uploadingDocument.set(true);
    this.documentError.set(null);
    try {
      const { data } = await apiFetch<FileUploadedResponse>('/api/v1/files?action=upload', { method: 'POST', body: form });
      this.wizard.uploadedDocument.set({ id: data.id, shown: name });
    } catch (error) {
      this.documentError.set(apiErrorMessage(error, 'Failed to upload document'));
    } finally {
      this.uploadingDocument.set(false);
      input.value = '';
    }
  }

  /** A picture no vision model can be sent (an SVG, good enough for an avatar) is refused, and the picker stays open. */
  protected pickFromGallery(entry: LibraryEntry): void {
    if (!isVisionImageType(storedImageType(entry))) {
      this.toasts.error(`No vision model can be shown a picture of that sort. Do choose a ${VISION_IMAGE_FORMATS} instead.`);
      return;
    }
    this.wizard.galleryImage.set({ id: entry.id, shown: buildMountFileRawUrl(entry.mountPointId, entry.relativePath) });
    this.browsing.set(false);
  }
}

/** The type of a gallery picture as stored: its stored name's, since `originalMimeType` is what it was before conversion. */
function storedImageType(entry: LibraryEntry): string {
  const byName = mimeTypeForName(entry.fileName);
  return byName.startsWith('image/') ? byName : (entry.originalMimeType ?? byName);
}

/** The file chosen in `input`, as an upload's form; null when none was. */
function formOf(input: HTMLInputElement): FormData | null {
  const file = input.files?.[0];
  if (!file) return null;
  const form = new FormData();
  form.append('file', file);
  return form;
}
