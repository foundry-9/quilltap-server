import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import { buildStreamingParts } from '@/lib/ui/salon/message-row';
import type { StreamingToolBatch } from '@/lib/ui/salon/stream-helpers';
import type { CharacterData } from '@/lib/ui/salon/types';

import { QuillAnimation } from '../../ui/quill-animation';
import { ThinkingBlock } from '../../ui/thinking-block';
import { notPortedSentence } from '../../workspace/doors';
import { MessageAvatar } from './message-avatar';
import { MessageBody } from './message-body';
import { SalonSession } from './salon-session';
import { injectPiecePorted } from './salon-places';
import { SalonSlot } from './salon-slot';

/**
 * A reply being awaited or arriving: the port of `StreamingMessage`. The tool
 * calls sit in the prose where each was made; the thinking leads.
 */
@Component({
  selector: 'qt-streaming-message',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageAvatar, MessageBody, QuillAnimation, SalonSlot, ThinkingBlock],
  host: { class: 'contents' },
  template: `
    <div class="qt-chat-message-row qt-chat-message-row-assistant" data-role="assistant">
      @if (session.showAvatars()) {
        <qt-message-avatar [avatar]="face()" [dangerous]="session.isDangerousChat()" />
      }
      <div class="qt-chat-message-body">
        @if (!arriving()) {
          <div class="qt-text-secondary"><qt-quill-animation size="lg" /></div>
        } @else {
          <div class="qt-chat-message-streaming flex-1 min-w-0 px-4 py-3 rounded-lg qt-bg-card border qt-border-default qt-text">
            <qt-thinking-block
              [content]="reasoning()"
              [streaming]="true"
              [collapsedByDefault]="session.thinkingCollapsed()"
              [renderingPatterns]="patterns()"
              [dialogueDetection]="detection()"
            />
            @for (part of parts(); track $index) {
              @if (part.kind === 'tools') {
                @if (toolsPorted) {
                  <qt-salon-slot piece="pending-tool-calls" [with]="{ calls: part.batch.calls, beforeProse: proseFollows($index) }" />
                } @else {
                  <p class="qt-text-xs qt-text-secondary">{{ notPorted('What a tool is doing') }}</p>
                }
              } @else if (part.text || $last) {
                <qt-message-body [content]="part.text" [patterns]="patterns()" [dialogueDetection]="detection()" [streaming]="true" />
                @if ($last) {
                  @if (!part.text && $index > 0) {
                    <div class="mt-3"><qt-quill-animation size="sm" class="ml-2 qt-text-secondary" /></div>
                  } @else {
                    <qt-quill-animation size="sm" class="inline-block ml-2 qt-text-secondary" />
                  }
                }
              }
            }
          </div>
        }
      </div>
    </div>
  `,
})
export class StreamingMessage {
  readonly character = input<CharacterData>();
  readonly content = input('');
  /** Prose has begun to arrive; until then the quill alone. */
  readonly arriving = input(false);
  /** Display only; empty when the chat hides thinking. */
  readonly reasoning = input('');
  readonly batches = input<StreamingToolBatch[]>([]);

  protected readonly session = inject(SalonSession);
  protected readonly notPorted = notPortedSentence;
  protected readonly toolsPorted = injectPiecePorted('pending-tool-calls');
  protected readonly patterns = computed(() => this.session.template()?.renderingPatterns);
  protected readonly detection = computed(() => this.session.template()?.dialogueDetection);
  protected readonly parts = computed(() => buildStreamingParts(this.content(), this.batches()));
  protected readonly face = computed(() => {
    const character = this.character();
    return {
      name: character?.name || 'AI',
      title: null,
      avatarUrl: character?.avatarUrl ?? null,
      defaultImage: character?.defaultImage ?? null,
      placeholder: character?.disguisePlaceholder,
    };
  });

  protected proseFollows(index: number): boolean {
    const next = this.parts()[index + 1];
    return next?.kind === 'text' && next.text.length > 0;
  }
}
