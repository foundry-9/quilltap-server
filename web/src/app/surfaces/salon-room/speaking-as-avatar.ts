import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import { getAvatarSrc } from '@/lib/ui/avatar';
import { disguisedFace } from '@/lib/ui/disguises/ledger-overlay';
import { voiceRehearsalTitle } from '@/lib/ui/salon/impersonation-voice';

import { IMAGES_HIDDEN } from '../../ui/avatar';
import { Icon } from '../../ui/icon';
import { Tooltip } from '../../ui/tooltip';
import { SalonSession } from '../salon/salon-session';
import { VoiceRehearsal } from './voice-rehearsal';

/**
 * The character whose voice a typed line will carry, beside the message box:
 * bright while the operator may type, near dark while a reply is on its way.
 * In its corner, the toggle that posts the next line as established fact (Deus
 * Ex Machina), which stays legible in the dark. The port of `SpeakingAsAvatar`.
 */
@Component({
  selector: 'qt-speaking-portrait',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, Tooltip],
  host: { class: 'contents' },
  template: `
    @if (seat(); as seat) {
      <!-- The box carries the 4:5 shape as the composer's flex item. With no picture its width would come
           from an initial, so it is given the width a picture has at full height (4/5 of max-h-40): a narrower floor
           left the slot narrower than the box drawn in it, which then lay over the tools beside it. -->
      <div class="relative flex self-stretch aspect-[4/5] max-h-40 flex-shrink-0" [class.min-w-32]="!seat.picture">
        <qt-tooltip class="w-full h-full" [content]="tip()">
          <div
            class="qt-speaking-as-avatar relative w-full h-full overflow-hidden qt-bg-muted flex items-center justify-center transition-[filter,opacity] duration-200"
            [class]="canType() ? 'opacity-100' : 'opacity-60 brightness-50'"
            style="border-radius: var(--radius-md)"
            role="img"
            [attr.aria-label]="'Speaking as ' + seat.name + (canType() ? '' : ', waiting for the room')"
          >
            @if (seat.picture) {
              <img [src]="seat.picture" alt="" class="w-full h-full object-cover" />
            } @else {
              <span class="font-bold qt-text-secondary text-lg">{{ seat.name.charAt(0).toUpperCase() }}</span>
            }
            @if (voice.cue()) {
              <span
                class="absolute bottom-0.5 right-0.5 qt-bg-muted qt-text-secondary p-0.5 flex items-center justify-center"
                style="border-radius: var(--radius-sm)"
                aria-hidden="true"
              >
                <qt-icon name="thinking" class="w-3 h-3" />
              </span>
            }
          </div>
        </qt-tooltip>
        <div class="absolute bottom-1 left-1">
          <qt-tooltip
            [content]="
              factArmed()
                ? 'Deus Ex Machina is armed — your next line descends from the rafters as established fact. Click to stand it down.'
                : 'Deus Ex Machina — post your next line as established fact (or type /deus)'
            "
          >
            <!-- The caret stays in the editor: arming is a mode, not a place to go. -->
            <button
              type="button"
              class="qt-chat-established-fact-toggle"
              aria-label="Deus Ex Machina"
              [attr.aria-pressed]="factArmed()"
              [disabled]="disabled()"
              (mousedown)="$event.preventDefault()"
              (click)="toggleFact()()"
            >
              <qt-icon name="deus-ex-machina" class="w-4 h-4" />
            </button>
          </qt-tooltip>
        </div>
      </div>
    }
  `,
})
export class SpeakingAsAvatar {
  readonly factArmed = input.required<boolean>();
  readonly disabled = input.required<boolean>();
  readonly toggleFact = input.required<() => void>();

  private readonly session = inject(SalonSession);
  protected readonly voice = inject(VoiceRehearsal);
  private readonly imagesHidden = inject(IMAGES_HIDDEN);

  /** The seat as the room sees it: a disguise's name and face, while one is worn. */
  protected readonly seat = computed(() => {
    const seat = this.session.speakingSeat();
    if (!seat?.character) return null;
    const disguise = this.session.disguises().disguiseAt(seat.id);
    const face = disguise ? disguisedFace(disguise) : seat.character;
    return { name: face.name, picture: this.imagesHidden() ? null : getAvatarSrc(face) };
  });
  protected readonly canType = computed(() => !this.disabled() && !this.session.streams.responding());
  protected readonly tip = computed(() => {
    const name = this.seat()?.name ?? '';
    const cue = this.voice.cue();
    if (cue) return voiceRehearsalTitle(cue, name, 'portrait');
    return this.canType() ? `Speaking as ${name}` : `Speaking as ${name} — waiting for the room`;
  });
}
