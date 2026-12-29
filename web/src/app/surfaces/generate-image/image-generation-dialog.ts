import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';

import { pickProfileId } from '@/lib/profiles/pick';
import { lostPicturesNotice } from '@/lib/image-gen/generation-record';
import type { ImageProfileRow } from '@/lib/query/entity-lists';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import {
  INITIAL_PICTURE_OPTIONS,
  offeredPictureChoices,
  pictureRequestBody,
  previewLinkIds,
  previewsOf,
  type PictureChoiceOptions,
  type PictureContextType,
  type PictureOrientation,
  type PreviewImage,
} from '@/lib/ui/image-generation/picture-choices';

import { injectImageProfiles } from '../../data/profiles';
import { mintDialogId } from '../../ui/dialog-focus';
import { Modal } from '../../ui/modal';
import { ProfileOption } from '../../ui/profile-option';
import { injectImageOptionsSchema } from './image-options-schema';

const NO_PROFILES: ImageProfileRow[] = [];

/** The named choices a picker of the panel offers. */
interface Picker {
  field: 'quality' | 'style' | 'aspectRatio';
  label: string;
  choices: Array<{ value: string; label: string }>;
  value: string;
}

/**
 * The quick Generate Image dialog behind "Generate with AI" (an avatar, a
 * gallery's upload).
 *
 * It generates with one of the user's image profiles, starting on the default
 * one. The route takes that image profile's id; a connection profile names a
 * text model and is refused (#634). Which per-picture choices it offers (size
 * list, quality, style, aspect ratio) is the provider plugin's answer for the
 * profile's model; the dialog never asks a provider's name what it supports.
 *
 * Mount it with `@if`; most callers open it through the root service
 * `ImageGenerationDialogs`, which answers the pictures' link ids.
 */
@Component({
  selector: 'qt-image-generation-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, ProfileOption],
  host: { class: 'contents' },
  template: `
    <qt-modal
      title="Generate Image"
      maxWidth="2xl"
      dialogClass="mx-4"
      [busy]="generating()"
      [dirty]="promptTyped()"
      bodyClass="flex-1 overflow-y-auto"
      (closed)="closed.emit(null)"
    >
      <form (submit)="submit($event)">
        <div class="px-6 py-4 space-y-6">
          <div>
            <label [attr.for]="id + '-profile'" class="qt-label mb-2">Image Profile</label>
            @if (profilesQuery.isLoading()) {
              <div class="qt-text-small">Loading image profiles...</div>
            } @else if (profilesError()) {
              <div class="qt-alert-error"><p class="qt-text-small">{{ profilesError() }}</p></div>
            } @else if (profiles().length === 0) {
              <div class="qt-alert-warning">
                <p class="text-sm">
                  The easel stands bare: no image profile has yet been engaged to paint. Commission one
                  under Settings, in the Connections group&apos;s Providers card, and the brushes will be
                  at your disposal.
                </p>
              </div>
            } @else {
              <select #picker [id]="id + '-profile'" class="qt-select" (change)="pickedProfileId.set(picker.value)">
                @for (profile of profiles(); track profile.id) {
                  <option
                    qtProfileOption
                    [profile]="profile"
                    [label]="profile.name + ' (' + profile.modelName + ')' + (profile.isDefault ? ' [Default]' : '')"
                    [selected]="profile.id === profileId()"
                  ></option>
                }
              </select>
            }
          </div>

          <div>
            <label [attr.for]="id + '-prompt'" class="qt-label mb-2">Prompt</label>
            <textarea
              #promptBox
              [id]="id + '-prompt'"
              placeholder="Describe the image you want to generate..."
              rows="4"
              maxlength="4000"
              class="qt-textarea resize-none"
              [value]="prompt()"
              (input)="prompt.set(promptBox.value)"
            ></textarea>
            <p class="mt-1 qt-text-xs">{{ prompt().length }}/4000 characters</p>
          </div>

          @if (profile()) {
            <div class="qt-panel space-y-4">
              <h3 class="text-sm font-semibold qt-text-primary">Generation Options</h3>

              <div class="grid grid-cols-2 gap-4">
                <div>
                  <label [attr.for]="id + '-n'" class="block qt-text-xs qt-text-primary mb-1">Number of Images</label>
                  <select #counter [id]="id + '-n'" class="qt-select" (change)="choose({ n: +counter.value })">
                    @for (n of counts; track n) {
                      <option [value]="n" [selected]="n === (options().n || 1)">{{ n }}</option>
                    }
                  </select>
                </div>

                <!-- A fixed shape replaces the size picker. -->
                @if (orientation()) {
                  <div>
                    <span class="block qt-text-xs qt-text-primary mb-1">Shape</span>
                    <p class="qt-text-small">{{ shape() }}</p>
                  </div>
                } @else {
                  <div>
                    <label [attr.for]="id + '-size'" class="block qt-text-xs qt-text-primary mb-1">Size</label>
                    <select #sizer [id]="id + '-size'" class="qt-select" (change)="choose({ size: sizer.value })">
                      @for (choice of offered().sizeChoices; track choice.value) {
                        <option [value]="choice.value" [selected]="choice.value === offered().size">{{ choice.label }}</option>
                      }
                    </select>
                  </div>
                }
              </div>

              <!-- The plugin's quality and style choices for this model, then its
                   aspect ratios, when it takes one and no shape is fixed. -->
              @for (row of pickers(); track row.name) {
                <div [class]="row.rowClass">
                  @for (choiceOf of row.pickers; track choiceOf.field) {
                    <div>
                      <label [attr.for]="id + '-' + choiceOf.field" class="block qt-text-xs qt-text-primary mb-1">{{ choiceOf.label }}</label>
                      <select #chooser [id]="id + '-' + choiceOf.field" class="qt-select" (change)="chooseNamed(choiceOf.field, chooser.value)">
                        @for (choice of choiceOf.choices; track choice.value) {
                          <option [value]="choice.value" [selected]="choice.value === choiceOf.value">{{ choice.label }}</option>
                        }
                      </select>
                    </div>
                  }
                </div>
              }
            </div>
          }

          @if (contextType() && contextId()) {
            <div class="qt-alert-info">
              <p class="text-sm">Generated images will be automatically tagged with this {{ contextType()!.toLowerCase() }}.</p>
            </div>
          }

          @if (previews().length > 0) {
            <div>
              <h3 class="text-sm font-semibold qt-text-primary mb-3">Generated Images</h3>
              <div class="grid grid-cols-2 gap-3">
                @for (picture of previews(); track picture.id) {
                  <div class="qt-card">
                    <img [src]="picture.data" alt="Generated" class="w-full h-48 object-cover qt-bg-muted rounded" />
                    @if (picture.revisedPrompt) {
                      <div class="px-3 py-2 border-t qt-border-default mt-2">
                        <p class="qt-text-xs"><span class="font-semibold">Revised:</span> {{ picture.revisedPrompt }}</p>
                      </div>
                    }
                  </div>
                }
              </div>
            </div>
          }

          @if (lost(); as notice) {
            <div class="qt-alert-warning" role="status"><p class="qt-text-small">{{ notice }}</p></div>
          }

          @if (error(); as message) {
            <div class="qt-alert-error"><p class="qt-text-small">{{ message }}</p></div>
          }
        </div>

        <div class="qt-dialog-footer qt-dialog-footer-default sticky bottom-0">
          <button type="button" class="qt-button qt-button-secondary" [disabled]="generating()" (click)="closed.emit(null)">Cancel</button>
          @if (previews().length > 0) {
            <button type="button" class="qt-button qt-button-primary" (click)="done()">Done</button>
          } @else {
            <button type="submit" class="qt-button qt-button-primary" [disabled]="generating() || !profileId()">
              {{ generating() ? 'Generating...' : 'Generate' }}
            </button>
          }
        </div>
      </form>
    </qt-modal>
  `,
})
export class ImageGenerationDialog {
  /** What the pictures are for; they are tagged with it. */
  readonly contextType = input<PictureContextType>();
  readonly contextId = input<string>();
  /**
   * Draw in this shape instead of offering size and aspect-ratio pickers. The
   * server resolves it onto whatever the provider supports; avatars pass
   * `portrait`.
   */
  readonly orientation = input<PictureOrientation>();

  /** The dialog closes: the pictures' link ids when the user keeps them, else null. */
  readonly closed = output<string[] | null>();

  protected readonly id = mintDialogId();
  protected readonly counts = [1, 2, 3, 4, 5];
  protected readonly prompt = signal('');
  /** Escape asks before it is thrown away; Cancel still closes at once. */
  protected readonly promptTyped = computed(() => this.prompt().trim() !== '');
  /** Null until the user picks one: the default image profile, else the first. */
  protected readonly pickedProfileId = signal<string | null>(null);
  protected readonly generating = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly previews = signal<PreviewImage[]>([]);
  /** Said beside the pictures when some of them were lost. */
  protected readonly lost = signal<string | null>(null);
  protected readonly options = signal<PictureChoiceOptions>(INITIAL_PICTURE_OPTIONS);

  protected readonly profilesQuery = injectImageProfiles<ImageProfileRow>();
  protected readonly profiles = computed(() => this.profilesQuery.data() ?? NO_PROFILES);
  protected readonly profilesError = computed(() => {
    const error = this.profilesQuery.error();
    return error ? error.message || 'Failed to load image profiles' : null;
  });
  protected readonly profileId = computed(
    () => this.pickedProfileId() ?? pickProfileId(this.profiles(), { lastResort: 'first' }) ?? '',
  );
  protected readonly profile = computed(() => this.profiles().find((profile) => profile.id === this.profileId()));

  private readonly optionsSchema = injectImageOptionsSchema(() => ({
    provider: this.profile()?.provider,
    modelName: this.profile()?.modelName,
  }));
  protected readonly offered = computed(() =>
    offeredPictureChoices(
      this.optionsSchema.data()?.optionsSchema ?? null,
      this.profile()?.modelName,
      this.options(),
      this.orientation(),
    ),
  );
  protected readonly pickers = computed(() => {
    const offered = this.offered();
    const pair: Picker[] = [];
    if (offered.offersQuality) pair.push({ field: 'quality', label: 'Quality', choices: offered.qualityChoices, value: offered.quality });
    if (offered.offersStyle) pair.push({ field: 'style', label: 'Style', choices: offered.styleChoices, value: offered.style });
    const aspect: Picker[] = offered.offersAspectRatio
      ? [{ field: 'aspectRatio', label: 'Aspect Ratio', choices: offered.aspectChoices, value: offered.aspectRatio }]
      : [];
    return [
      { name: 'pair', rowClass: 'grid grid-cols-2 gap-4', pickers: pair },
      { name: 'aspect', rowClass: '', pickers: aspect },
    ].filter((row) => row.pickers.length > 0);
  });
  protected readonly shape = computed(() => {
    const orientation = this.orientation();
    if (orientation === 'portrait') return 'Portrait — taller than wide, as befits a likeness';
    return orientation === 'landscape' ? 'Landscape — wider than tall' : 'Square';
  });

  protected choose(change: PictureChoiceOptions): void {
    this.options.update((options) => ({ ...options, ...change }));
  }

  protected chooseNamed(field: Picker['field'], value: string): void {
    this.choose({ [field]: value });
  }

  protected async submit(event: Event): Promise<void> {
    event.preventDefault();
    this.error.set(null);
    this.previews.set([]);
    this.lost.set(null);
    if (!this.promptTyped()) {
      this.error.set('Please enter a prompt');
      return;
    }
    if (!this.profileId()) {
      this.error.set('Please select an image profile');
      return;
    }

    this.generating.set(true);
    try {
      const answer = await apiFetch<{ data: Parameters<typeof previewsOf>[0]; failed?: number }>('/api/v1/images?action=generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          pictureRequestBody({
            prompt: this.prompt(),
            profileId: this.profileId(),
            contextType: this.contextType(),
            contextId: this.contextId(),
            orientation: this.orientation(),
            count: this.options().n,
            choices: this.offered(),
          }),
        ),
      });
      this.previews.set(previewsOf(answer.data));
      this.lost.set(answer.failed ? lostPicturesNotice(answer.failed) : null);
    } catch (error) {
      this.error.set(apiErrorMessage(error, 'Failed to generate images'));
    } finally {
      this.generating.set(false);
    }
  }

  protected done(): void {
    this.closed.emit(previewLinkIds(this.previews()));
  }
}
