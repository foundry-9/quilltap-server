import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, signal, viewChild } from '@angular/core';

import { disguisedFace } from '@/lib/ui/disguises/ledger-overlay';

import { Avatar } from '../../ui/avatar';
import { clickOutside } from '../../ui/click-outside';
import { Icon } from '../../ui/icon';
import { SalonSession } from '../salon/salon-session';
import { RoomSeats } from './room-seats';

/** Which of the operator's characters the next line is spoken by, over the composer when they play several. */
@Component({
  selector: 'qt-speaker-selector',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Avatar, Icon],
  host: { class: 'contents' },
  template: `
    <div class="qt-chat-speaker-selector px-4 py-2 border-t qt-border-default">
      <div #menu class="relative">
        <button
          type="button"
          class="flex items-center gap-2 px-3 py-2 rounded-lg transition-colors"
          [class]="disabled() ? 'opacity-50 cursor-not-allowed' : 'qt-button qt-button-secondary hover:qt-bg-muted'"
          [disabled]="disabled()"
          [attr.aria-expanded]="open()"
          aria-haspopup="listbox"
          (click)="open.set(!open())"
        >
          @if (active(); as character) {
            <qt-avatar [name]="character.name" [src]="character.character" size="xs" styleOverride="RECTANGULAR" />
            <span class="qt-label">Speaking as {{ character.name }}</span>
          } @else {
            <span class="text-sm">Select speaker...</span>
          }
          <qt-icon name="chevron-down" class="w-4 h-4 transition-transform" [class.rotate-180]="open()" />
        </button>
        @if (open()) {
          <div class="absolute bottom-full left-0 mb-1 w-64 max-h-64 overflow-y-auto qt-card qt-shadow-lg rounded-lg border z-50" role="listbox" aria-label="Who speaks your next line">
            <div class="py-1">
              @for (character of characters(); track character.participantId) {
                @let chosen = character.participantId === session.activeTypingParticipantId();
                <button
                  type="button"
                  role="option"
                  class="w-full flex items-center gap-3 px-3 py-2 text-left transition-colors"
                  [class]="chosen ? 'qt-bg-primary/10 qt-text-brand' : 'hover:qt-bg-muted'"
                  [attr.aria-selected]="chosen"
                  (click)="choose(character.participantId)"
                >
                  <qt-avatar [name]="character.name" [src]="character.character" size="xs" styleOverride="RECTANGULAR" />
                  <span class="flex-1 font-medium truncate">{{ character.name }}</span>
                  @if (chosen) {
                    <qt-icon name="check" class="w-4 h-4" />
                  }
                </button>
              }
            </div>
          </div>
        }
      </div>
    </div>
  `,
})
export class SpeakerSelector {
  protected readonly session = inject(SalonSession);
  private readonly seats = inject(RoomSeats);
  private readonly menu = viewChild<ElementRef<HTMLElement>>('menu');
  protected readonly open = signal(false);
  protected readonly disabled = this.session.streams.responding;

  /** A disguised seat reads "Disguise (Wearer)" here, with the disguise's face. */
  protected readonly characters = computed(() => {
    const disguises = this.session.disguises();
    return this.session.controlledCharacters().map((character) => {
      const disguise = disguises.disguiseAt(character.participantId);
      if (!disguise) return character;
      const { defaultImage, avatarUrl } = disguisedFace(disguise);
      return { ...character, name: disguises.operatorLabel(character.participantId, character.name), character: { defaultImage, avatarUrl } };
    });
  });
  protected readonly active = computed(() =>
    this.characters().find((c) => c.participantId === this.session.activeTypingParticipantId()),
  );

  constructor() {
    clickOutside({ element: () => this.menu()?.nativeElement, enabled: this.open, onClickOutside: () => this.open.set(false) });
  }

  protected choose(participantId: string): void {
    this.open.set(false);
    if (participantId !== this.session.activeTypingParticipantId()) void this.seats.speakAs(participantId);
  }
}
