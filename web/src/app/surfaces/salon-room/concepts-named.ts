import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';

import { requestMessageReveal } from '@/lib/chat/message-navigation';
import { foldName } from '@/lib/utils/fold-name';

import { IMAGES_HIDDEN } from '../../ui/avatar';
import { Glyph } from '../../ui/glyph';
import { Icon } from '../../ui/icon';
import { Tooltip, TooltipContent } from '../../ui/tooltip';
import { AbsentCharacterCardView, AtlasCardView } from '../salon/mention-chip';
import { SalonSession } from '../salon/salon-session';

const REVEAL_HINT = 'click to go to its first mention';

/** A labelled list of concepts; nothing when it is empty. */
@Component({
  selector: 'qt-concept-group',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    @if (count() > 0) {
      <section class="qt-chat-concepts-group" [attr.aria-label]="label()">
        <div class="qt-chat-concepts-group-label" aria-hidden="true">{{ label() }}</div>
        <ul class="qt-chat-concepts-list"><ng-content /></ul>
      </section>
    }
  `,
})
export class ConceptGroup {
  readonly label = input.required<string>();
  readonly count = input.required<number>();
}

/**
 * Everybody not here and everything in the Atlas that the chat has named, in
 * the order first named: the chips of the transcript, gathered. Each shows the
 * chip's card on hover and goes to the first mention on a click.
 */
@Component({
  selector: 'qt-concepts-named',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AbsentCharacterCardView, AtlasCardView, ConceptGroup, Glyph, Icon, Tooltip, TooltipContent],
  host: { class: 'qt-chat-concepts' },
  template: `
    <qt-concept-group label="Characters not here" [count]="people().length">
      @for (one of people(); track one.mention.characterId) {
        <li>
          <qt-tooltip class="qt-chat-concepts-anchor" [delay]="250">
            <button type="button" class="qt-chat-concepts-item" [attr.aria-label]="one.mention.card.name + ': go to where it is first named'" (click)="go(one.mention.messageId)">
              @if (imagesHidden() ? null : one.mention.avatarUrl; as portrait) {
                <img class="qt-chat-concepts-thumb" [src]="portrait" alt="" />
              } @else {
                <span class="qt-chat-concepts-thumb qt-chat-concepts-thumb-empty" aria-hidden="true"><qt-icon name="user" class="w-4 h-4" /></span>
              }
              <span class="qt-chat-concepts-text">
                <span class="qt-chat-concepts-name">{{ one.mention.card.name }}</span>
                @if (one.term) {
                  <span class="qt-chat-concepts-term">as “{{ one.term }}”</span>
                }
                @if (one.mention.disguisedAs; as mask) {
                  <span class="qt-chat-concepts-term">present, disguised as {{ mask }}</span>
                }
              </span>
            </button>
            <ng-template qtTooltipContent><qt-absent-character-card-view [card]="one.mention.card" [hint]="hint" /></ng-template>
          </qt-tooltip>
        </li>
      }
    </qt-concept-group>
    <qt-concept-group label="From the Atlas" [count]="things().length">
      @for (one of things(); track one.mention.entryId) {
        @let card = one.mention.card;
        <li>
          <qt-tooltip class="qt-chat-concepts-anchor" [delay]="250">
            <button type="button" class="qt-chat-concepts-item" [attr.aria-label]="card.name + ': go to where it is first named'" (click)="go(one.mention.messageId)">
              <!-- A small place: an entry's glyph leads where it has one. -->
              @if (card.emoji || card.svg) {
                <span class="qt-chat-concepts-thumb qt-chat-concepts-thumb-empty" aria-hidden="true"><qt-glyph [svg]="card.svg" [emoji]="card.emoji" size="inherit" /></span>
              } @else if (card.imageFileId && !imagesHidden()) {
                <img class="qt-chat-concepts-thumb" [src]="'/api/v1/files/' + card.imageFileId + '?action=thumbnail'" alt="" />
              } @else {
                <span class="qt-chat-concepts-thumb qt-chat-concepts-thumb-empty" aria-hidden="true"><qt-icon name="atlas" class="w-4 h-4" /></span>
              }
              <span class="qt-chat-concepts-text">
                <span class="qt-chat-concepts-name">{{ card.name }}</span>
                @if (one.term) {
                  <span class="qt-chat-concepts-term">as “{{ one.term }}”</span>
                }
              </span>
            </button>
            <ng-template qtTooltipContent><qt-atlas-card-view [card]="card" [hint]="hint" /></ng-template>
          </qt-tooltip>
        </li>
      }
    </qt-concept-group>
  `,
})
export class ConceptsNamed {
  /** A mention has been asked for: a drawer lying over the chat makes way. */
  readonly revealed = output<void>();

  private readonly session = inject(SalonSession);
  protected readonly imagesHidden = inject(IMAGES_HIDDEN);
  protected readonly hint = REVEAL_HINT;
  protected readonly people = computed(() =>
    this.session.mentions.absent().map((mention) => ({ mention, term: this.termOf(mention.text, mention.card.name) })),
  );
  protected readonly things = computed(() =>
    this.session.mentions.atlas().map((mention) => ({ mention, term: this.termOf(mention.text, mention.card.name) })),
  );

  /** The word it was named by, where that is not its name. */
  private termOf(text: string, name: string): string | null {
    return foldName(text) === foldName(name) ? null : text;
  }

  protected go(messageId: string): void {
    requestMessageReveal(this.session.chatId(), messageId);
    this.revealed.emit();
  }
}
