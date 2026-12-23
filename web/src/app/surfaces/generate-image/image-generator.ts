// `lib/download-utils.ts` reads the Electron shell's bridge (`window.quilltap`),
// whose type is a global declaration.
/// <reference path="../../../../../types/quilltap-bridge.d.ts" />

import { NgComponentOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  InjectionToken,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
  type Type,
} from '@angular/core';

import { downloadFetchedFile } from '@/lib/download-utils';
import { getErrorMessage } from '@/lib/error-utils';
import type { ImageProfileRow } from '@/lib/query/entity-lists';
import type { ParticipantStatus } from '@/lib/schemas/chat.types';
import { isParticipantPresent, userSeatOf } from '@/lib/schemas/participant-seats';
import { insertAtCursor, type GeneratedImageFile } from '@/lib/ui/image-generation/requests';

import { injectImageProfiles } from '../../data/profiles';
import { mintDialogId } from '../../ui/dialog-focus';
import { Icon } from '../../ui/icon';
import { ImageProfilePicker } from '../../ui/image-profile-picker';
import { Spinner } from '../../ui/spinner';
import { ToastService } from '../../ui/toast.service';
import { NotPortedNotice } from '../../workspace/doors';
import { CharacterSearch } from './character-search';
import { GenerationAttemptLog } from './generation-attempt-log';
import { GenerationOptionsPanel } from './generation-options-panel';
import type { GenerationSession } from './generation-session';

/** A chat seat, as the Salon hands it over. */
export interface GeneratorParticipant {
  id: string;
  type: 'CHARACTER';
  controlledBy?: 'llm' | 'user';
  /** Seats removed from (or absent in) the chat are not offered (#632). */
  status?: ParticipantStatus;
  character?: { id: string; name: string } | null;
}

/** The chat the generator works in, when it is the Salon's dialog. */
export interface GeneratorChat {
  chatId: string;
  participants: GeneratorParticipant[];
  /** Seats the user is impersonating: one may be the user's seat for `{{me}}`. */
  impersonatingParticipantIds?: readonly string[] | null;
}

/** What the picture viewer is handed: the props the generator gives React's `ImageModal`, as one value. */
export interface PictureModalView {
  src: string;
  filename: string;
  close: () => void;
}

/**
 * The full-screen picture with its Download, Copy, Share and Close buttons
 * (`components/chat/ImageModal.tsx`, lane L3): a component with one input,
 * `view`, a {@link PictureModalView}. Absent until that lane provides it; the
 * generator then says it is not ported.
 */
export const PICTURE_MODAL = new InjectionToken<Type<unknown>>('qt picture modal');

const NO_PROFILES: ImageProfileRow[] = [];

const SCENE_PLACEHOLDER =
  'Say what the picture should show; the scene supplies who is there, what they wear and where they are.\n\nExamples:\n- The two of them at the window, seen from outside, at dusk\n- {{me}} alone on the stair, looking back';
const PROMPT_PLACEHOLDER =
  'Describe the image you want to generate. Use {{placeholders}} for characters, the ones you play included.\n\nExamples:\n- {{me}} in a forest clearing at sunset\n- {{Alice}} and {{me}} having coffee together\n- A serene mountain landscape';

/**
 * The one "type a prompt, get pictures" surface (#593): the port of
 * `ImageGenerator` (`components/images/generator/ImageGenerator.tsx`).
 *
 * The Generate Image tab draws it with no chat; the Salon's Generate Image
 * dialog draws it with the chat, which adds the `{{me}}` and cast buttons,
 * "Use the scene" (#594), and a tick box on each picture to keep it. Either
 * way it is a session: generate as often as wanted, changing the profile, its
 * options (#592) and the prompt between tries, and every attempt stays in the
 * log below (#595).
 *
 * The session is the caller's (`injectGenerationSession`), so the dialog's
 * footer can read the ticked pictures.
 */
@Component({
  selector: 'qt-image-generator',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CharacterSearch, GenerationAttemptLog, GenerationOptionsPanel, Icon, ImageProfilePicker, NgComponentOutlet, Spinner],
  host: { class: 'block space-y-4' },
  template: `
    <div class="space-y-4">
      <div>
        <div class="qt-label mb-2">Image Profile</div>
        <qt-image-profile-picker [value]="profileId()" (chosen)="changeProfile($event)" preselectDefault />
      </div>

      @if (profile(); as chosen) {
        <qt-generation-options-panel [profile]="chosen" [overrides]="overrides()" (overridesChanged)="overrides.set($event)" />
      }

      <div class="flex flex-col sm:flex-row gap-4">
        <div class="sm:w-48 flex-shrink-0 space-y-2">
          <div class="qt-text-small font-medium">Quick Insert</div>

          @if (userSeat()?.character; as mine) {
            <button
              type="button"
              class="w-full px-3 py-2 text-left text-sm qt-bg-primary/10 hover:qt-bg-primary/20 qt-text-brand rounded border qt-border-primary/30 transition-colors"
              (click)="insertPlaceholder('me')"
            >
              <div class="font-medium">{{ mine.name }}</div>
              <div class="text-xs opacity-75">{{ mePlaceholder }}</div>
            </button>
          }

          @for (seat of cast(); track seat.id) {
            <button
              type="button"
              class="w-full px-3 py-2 text-left text-sm qt-bg-accent hover:qt-bg-accent/80 qt-text-on-accent rounded border qt-border-accent transition-colors"
              (click)="insertPlaceholder(seat.name)"
            >
              <div class="font-medium truncate">{{ seat.name }}</div>
              <div class="text-xs opacity-75">{{ seat.placeholder }}</div>
            </button>
          }

          <!-- Every character, for placeholder insertion. Outside a chat there
               are no "me" or cast buttons: those placeholders would resolve to
               nobody (#631). -->
          <qt-character-search #search (chosen)="insertPlaceholder($event)" />
        </div>

        <div class="flex-1 space-y-2">
          <label [attr.for]="fieldId + '-prompt'" class="qt-label mb-2">{{
            sceneAsked() ? 'Your instructions for the scene' : 'Image Prompt'
          }}</label>
          <textarea
            #promptBox
            [id]="fieldId + '-prompt'"
            class="qt-textarea h-40"
            [placeholder]="promptPlaceholder()"
            [value]="prompt()"
            (input)="prompt.set(promptBox.value)"
          ></textarea>
          @if (chat()) {
            <label class="flex items-start gap-2 qt-text-small">
              <input #scene type="checkbox" class="qt-checkbox mt-0.5" [checked]="useScene()" (change)="useScene.set(scene.checked)" />
              <span>
                <span class="font-medium">Use the scene</span>
                <span class="block qt-text-xs qt-text-secondary">
                  Build the picture from the chat as it stands — who is here, what each is wearing, where they are —
                  with your prompt as the instructions. {{ anyPlaceholder }} still pin a figure.
                </span>
              </span>
            </label>
          } @else {
            <div class="qt-text-xs qt-text-secondary">
              Search on the left, or type {{ namePlaceholder }}, to insert a character&apos;s description
            </div>
          }
        </div>
      </div>

      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="flex items-center gap-2">
          <label [attr.for]="fieldId + '-count'" class="text-sm qt-text-secondary">Images:</label>
          <select #counter [id]="fieldId + '-count'" class="qt-select w-20" (change)="count.set(+counter.value)">
            @for (n of counts; track n) {
              <option [value]="n" [selected]="n === count()">{{ n }}</option>
            }
          </select>
        </div>
        <button type="button" class="qt-button qt-button-primary" [disabled]="!canGenerate()" (click)="generate()">
          @if (session().isRunning()) {
            <qt-spinner svgClass="h-4 w-4" />
            Generating...
          } @else {
            <qt-icon name="image" class="w-4 h-4" />
            {{ session().attempts().length > 0 ? 'Generate Again' : 'Generate Image' }}
          }
        </button>
      </div>
    </div>

    <section aria-label="Generated pictures" class="space-y-2">
      <h3 class="qt-heading-4">Attempts{{ session().attempts().length > 0 ? ' (' + session().attempts().length + ')' : '' }}</h3>
      <qt-generation-attempt-log
        [attempts]="session().attempts()"
        [selectable]="!!chat()"
        [selected]="session().selected()"
        [emptyMessage]="
          chat()
            ? 'Nothing painted yet. Every attempt will wait here; tick the ones worth keeping.'
            : 'Nothing painted yet. Enter a prompt and press Generate.'
        "
        (selectionToggled)="session().toggleSelected($event)"
        (viewed)="view($event)"
        (downloaded)="download($event)"
      />
    </section>

    @if (preview(); as picture) {
      @if (pictureModal) {
        <ng-container [ngComponentOutlet]="pictureModal" [ngComponentOutletInputs]="{ view: picture }" />
      }
    }
  `,
})
export class ImageGenerator {
  readonly session = input.required<GenerationSession>();
  readonly chat = input<GeneratorChat>();
  /**
   * Whether the prompt holds typed text, each time that changes, so a dialog
   * drawing the generator can guard it with `dirty` (#682).
   */
  readonly promptTypedChanged = output<boolean>();

  protected readonly fieldId = mintDialogId();
  protected readonly counts = [1, 2, 3, 4];
  protected readonly mePlaceholder = '{{me}}';
  protected readonly namePlaceholder = '{{name}}';
  protected readonly anyPlaceholder = '{{Placeholders}}';

  protected readonly profileId = signal<string | null>(null);
  protected readonly prompt = signal('');
  protected readonly count = signal(1);
  protected readonly overrides = signal<Record<string, unknown>>({});
  protected readonly useScene = signal(false);
  protected readonly preview = signal<PictureModalView | null>(null);

  private readonly promptBox = viewChild.required<ElementRef<HTMLTextAreaElement>>('promptBox');
  private readonly search = viewChild.required<CharacterSearch>('search');
  private readonly profilesQuery = injectImageProfiles<ImageProfileRow>();
  private readonly toasts = inject(ToastService);
  private readonly notPorted = inject(NotPortedNotice);
  protected readonly pictureModal = inject(PICTURE_MODAL, { optional: true });

  protected readonly profile = computed(
    () => (this.profilesQuery.data() ?? NO_PROFILES).find((profile) => profile.id === this.profileId()) ?? null,
  );
  protected readonly sceneAsked = computed(() => Boolean(this.chat()) && this.useScene());
  protected readonly promptPlaceholder = computed(() => (this.sceneAsked() ? SCENE_PLACEHOLDER : PROMPT_PLACEHOLDER));
  private readonly promptTyped = computed(() => this.prompt().trim() !== '');
  protected readonly canGenerate = computed(() => Boolean(this.profile()) && this.promptTyped() && !this.session().isRunning());

  /**
   * The seat the server expands `{{me}}` to (`userSeatOf`, the rule its route
   * uses), so a removed seat is never offered by name (#632).
   */
  protected readonly userSeat = computed(() => {
    const chat = this.chat();
    return chat ? userSeatOf(chat.participants, chat.impersonatingParticipantIds) : undefined;
  });
  /** Quick buttons for the other seats still in the chat. */
  protected readonly cast = computed(() =>
    (this.chat()?.participants ?? []).flatMap((seat) =>
      seat.type === 'CHARACTER' &&
      isParticipantPresent(seat.status ?? 'active') &&
      seat.controlledBy !== 'user' &&
      seat.id !== this.userSeat()?.id &&
      seat.character
        ? [{ id: seat.id, name: seat.character.name, placeholder: `{{${seat.character.name}}}` }]
        : [],
    ),
  );

  constructor() {
    effect(() => this.promptTypedChanged.emit(this.promptTyped()));
  }

  /** A new profile starts from its own saved options. */
  protected changeProfile(next: string | null): void {
    this.profileId.set(next);
    this.overrides.set({});
  }

  protected insertPlaceholder(text: string): void {
    const box = this.promptBox().nativeElement;
    const next = insertAtCursor(box, text);
    // Written now, not at the next render: the caret is placed on a timer that may come first.
    box.value = next;
    this.prompt.set(next);
    this.search().reset();
  }

  protected generate(): void {
    const profile = this.profile();
    if (!profile) {
      this.toasts.error('Please select an image profile');
      return;
    }
    if (!this.promptTyped()) {
      this.toasts.error('Please enter a prompt');
      return;
    }
    void this.session().generate({
      profileId: profile.id,
      profileName: profile.name,
      provider: profile.provider,
      model: profile.modelName,
      prompt: this.prompt().trim(),
      count: this.count(),
      options: this.overrides(),
      useScene: this.sceneAsked(),
      chatId: this.chat()?.chatId,
    });
  }

  protected view(image: GeneratedImageFile): void {
    if (!this.pictureModal) {
      this.notPorted.say('The full-screen picture viewer');
      return;
    }
    this.preview.set({ src: image.filepath, filename: image.filename, close: () => this.preview.set(null) });
  }

  protected async download(image: GeneratedImageFile): Promise<void> {
    try {
      await downloadFetchedFile(image.filepath, image.filename || 'generated-image.png');
    } catch (error) {
      console.error('Failed to download generated image:', { error: getErrorMessage(error) });
      this.toasts.error('Failed to download image');
    }
  }
}
