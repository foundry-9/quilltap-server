import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import { atlasTierLabel, type AbsentMentionChip, type AtlasMentionChip, type MentionChipData } from '@/lib/ui/salon/mention-chips';

import { MarkdownView } from '../../editor/markdown/markdown-view';
import { ActivateOnKey } from '../../ui/activate-on-key';
import { IMAGES_HIDDEN } from '../../ui/avatar';
import { Glyph } from '../../ui/glyph';
import { Tooltip, TooltipContent } from '../../ui/tooltip';

/** An Atlas entry's card: the popup of a thing's chip, and of an entry in the sidebar's "Concepts Named" (L4). */
@Component({
  selector: 'qt-atlas-card-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Glyph, MarkdownView],
  host: { class: 'contents' },
  template: `
    <div class="qt-tooltip-body">
      <div class="qt-tooltip-title inline-flex items-center gap-1">
        <qt-glyph [svg]="card().svg" [emoji]="card().emoji" size="inherit" />
        {{ card().name }}
      </div>
      @if (imagesHidden() ? null : card().imageFileId; as fileId) {
        <img class="qt-tooltip-image" [src]="'/api/v1/files/' + fileId + '?action=thumbnail'" [alt]="'A picture of ' + card().name" />
      }
      @if (card().aliases.length > 0) {
        <div class="qt-tooltip-section">
          <div class="qt-tooltip-section-label">Also called</div>
          <div>{{ card().aliases.join(', ') }}</div>
        </div>
      }
      @if (card().graphicPrompt; as prompt) {
        <div class="qt-tooltip-section">
          <div class="qt-tooltip-section-label">Appearance</div>
          <div class="qt-tooltip-quote">{{ prompt }}</div>
        </div>
      }
      @if (card().knowledge; as knowledge) {
        <div class="qt-tooltip-section qt-tooltip-markdown">
          <div class="qt-tooltip-section-label">What is known</div>
          <qt-markdown-view [content]="knowledge" />
        </div>
      }
      <div class="qt-tooltip-hint">From the Atlas · {{ tier() }} · {{ hint() }}</div>
    </div>
  `,
})
export class AtlasCardView {
  readonly card = input.required<AtlasMentionChip['card']>();
  readonly hint = input('click to pin');
  protected readonly imagesHidden = inject(IMAGES_HIDDEN);
  protected readonly tier = computed(() => atlasTierLabel(this.card().origin));
}

/** An absent character's card: the popup of a person's chip, and of a character in "Concepts Named" (L4). */
@Component({
  selector: 'qt-absent-character-card-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <div class="qt-tooltip-body">
      <div class="qt-tooltip-title">{{ card().name }}</div>
      @if (card().aliases.length > 0) {
        <div class="qt-tooltip-section">
          <div class="qt-tooltip-section-label">Also known as</div>
          <div>{{ card().aliases.join(', ') }}</div>
        </div>
      }
      @if (card().facts.length > 0) {
        <div class="qt-tooltip-section">
          @for (fact of card().facts; track fact) {
            <div>{{ fact }}</div>
          }
        </div>
      }
      @if (card().pronouns; as pronouns) {
        <div class="qt-tooltip-section">
          <div class="qt-tooltip-section-label">Pronouns</div>
          <div>{{ pronouns }}</div>
        </div>
      }
      @if (card().body; as body) {
        <div class="qt-tooltip-section">
          <div class="qt-tooltip-quote">{{ body }}</div>
        </div>
      }
      <div class="qt-tooltip-hint">Not in this conversation · {{ hint() }}</div>
    </div>
  `,
})
export class AbsentCharacterCardView {
  readonly card = input.required<AbsentMentionChip['card']>();
  readonly hint = input('click to pin');
}

/** A name in a message that is a chip, with the card of who or what it names on hover. */
@Component({
  selector: 'qt-mention-chip',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AbsentCharacterCardView, ActivateOnKey, AtlasCardView, Tooltip, TooltipContent],
  host: { class: 'contents' },
  template: `<qt-tooltip interactive pinnable [delay]="250"
      ><span
        [class]="thing() ? 'qt-mention-chip qt-mention-chip-thing' : 'qt-mention-chip'"
        tabindex="0"
        role="button"
        qtActivateOnKey
        [attr.aria-label]="name()"
        >{{ text() }}</span
      ><ng-template qtTooltipContent>
        @if (thing(); as entry) {
          <qt-atlas-card-view [card]="entry.card" />
        } @else if (person(); as absent) {
          <qt-absent-character-card-view [card]="absent.card" />
        }
      </ng-template></qt-tooltip
    >`,
})
export class MentionChip {
  readonly mention = input.required<MentionChipData>();
  /** The name as it is written in the message. */
  readonly text = input.required<string>();
  protected readonly thing = computed(() => {
    const mention = this.mention();
    return mention.kind === 'thing' ? mention : null;
  });
  protected readonly person = computed(() => {
    const mention = this.mention();
    return mention.kind === 'thing' ? null : mention;
  });
  protected readonly name = computed(() => {
    const { kind, card } = this.mention();
    return kind === 'thing' ? `${card.name}, from the Atlas` : `${card.name}, not in this conversation`;
  });
}
