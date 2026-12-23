import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import { isEstablishedFactAnnouncement, isEstablishedFactSeatLine } from '@/lib/chat/established-fact';
import { assignMentionsToRuns } from '@/lib/chat/mention-markers';
import { isLanternBackgroundRefusal } from '@/lib/ui/salon/concierge-retry';
import { buildInterleavedLayout, resolveReasoningSegments } from '@/lib/ui/salon/intersperse-reasoning';
import type { MentionChipData } from '@/lib/ui/salon/mention-chips';
import { extractTerminalSessionId, getImageAttachments, messageRowRole, resolveMessageDiagramStyle } from '@/lib/ui/salon/message-row';
import type { Message } from '@/lib/ui/salon/types';
import { resolveWhisperTargetLabel } from '@/lib/ui/salon/whisper-visibility';

import { IMAGES_HIDDEN } from '../../ui/avatar';
import { HiddenImageTile } from '../../ui/hidden-image-tile';
import { Icon } from '../../ui/icon';
import { QuillAnimation } from '../../ui/quill-animation';
import { ThinkingBlock } from '../../ui/thinking-block';
import { notPortedSentence } from '../../workspace/doors';
import { TerminalDialogLauncher } from '../terminal/terminal-dialog-launcher';
import { TerminalEmbed } from '../terminal/terminal-embed';
import { DangerCover } from './danger-cover';
import { MessageActionBar } from './message-action-bar';
import { MessageAvatar, type AvatarBadge } from './message-avatar';
import { MessageBody } from './message-body';
import { MessageEditor } from './message-editor';
import { SalonPictures } from './salon-pictures';
import { SalonSession } from './salon-session';
import { injectPiecePorted } from './salon-places';
import { SalonSlot } from './salon-slot';

const NO_MENTIONS: readonly MentionChipData[] = [];

/**
 * One message in the transcript: the port of `MessageRow`. It draws a
 * character's line, the operator's, an established fact's band, an open Staff
 * announcement and a Courier placeholder. A tool call that stands alone is lane
 * L6's row, and `qt-transcript` draws the folded announcements.
 *
 * What it knows beyond its message it reads from {@link SalonSession}, so a row
 * is redrawn only by what it shows. Reasoning is display only: it is drawn
 * from the message and never leaves the page.
 */
@Component({
  selector: 'qt-message-row',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    DangerCover,
    HiddenImageTile,
    Icon,
    MessageActionBar,
    MessageAvatar,
    MessageBody,
    MessageEditor,
    QuillAnimation,
    SalonSlot,
    TerminalDialogLauncher,
    TerminalEmbed,
    ThinkingBlock,
  ],
  host: { class: 'contents' },
  template: `
    <div
      [attr.id]="onBoard() ? null : 'message-' + message().id"
      [attr.data-message-id]="onBoard() ? null : message().id"
      [class]="rowClass()"
      [attr.data-role]="role()"
      [attr.data-staff]="message().systemSender || null"
    >
      @if (message().role === 'ASSISTANT' && avatar() && !factBand() && !onBoard()) {
        <qt-message-avatar [avatar]="avatar()!" [dangerous]="session.isDangerousChat()" [badge]="badge()" />
      }
      <div class="qt-chat-message-body group">
        @if (message().pendingExternalPrompt) {
          <div class="chat-message qt-chat-message-assistant">
            @if (courierPorted) {
              <qt-salon-slot piece="courier" [with]="{ message: message(), characterName: avatar()?.name || 'this character' }" />
            } @else {
              {{ notPorted('A turn carried by the Courier') }}
            }
          </div>
        } @else {
          @if (message().systemSender && !editing() && !onBoard()) {
            <qt-salon-slot piece="announcement-bar" [with]="{ message: message() }" />
          }
          <div [class]="bubbleClass()" [attr.aria-busy]="regenerating() ? true : null">
            @if (editing()) {
              <qt-message-editor [messageId]="message().id" />
            } @else {
              @if (whisperedTo(); as names) {
                <div class="qt-chat-whisper-label">whispered to {{ names }}{{ overheard() ? ' (overheard)' : '' }}</div>
              } @else if (message().isSilentMessage) {
                <div class="qt-chat-silent-label">silent — inner thoughts and actions only</div>
              }
              @if (factLine()) {
                <div class="qt-chat-message-established-fact">Deus Ex Machina — established as fact</div>
              }

              @if (regenerating(); as roll) {
                <div class="qt-chat-regenerating">
                  @if (roll.stage === 'preparing') {
                    <div class="qt-chat-regenerating-original" aria-hidden="true">
                      <qt-message-body [content]="message().content" [patterns]="patterns()" [dialogueDetection]="detection()" [diagramStyle]="diagramStyle()" />
                    </div>
                    <div class="qt-chat-regenerating-plate" role="status" aria-live="polite">
                      <qt-quill-animation size="sm" [label]="null" />
                      <span class="qt-chat-regenerating-plate-text">Regenerating...</span>
                    </div>
                  } @else {
                    @if (session.showThinking()) {
                      <qt-thinking-block
                        [content]="roll.reasoning"
                        [streaming]="true"
                        [collapsedByDefault]="session.thinkingCollapsed()"
                        [renderingPatterns]="patterns()"
                        [dialogueDetection]="detection()"
                      />
                    }
                    <qt-message-body [content]="roll.content" [patterns]="patterns()" [dialogueDetection]="detection()" [diagramStyle]="diagramStyle()" [streaming]="true" />
                    <qt-quill-animation size="sm" class="inline-block ml-2 qt-text-secondary" />
                  }
                </div>
              } @else {
                <qt-danger-cover [mode]="dangerMode()">
                  <ng-template>
                    @if (source()) {
                      <div class="qt-code-block whitespace-pre-wrap break-words overflow-auto max-h-96">{{ message().content }}</div>
                    } @else if (layout(); as split) {
                      @for (part of split.parts; track $index) {
                        @switch (part.kind) {
                          @case ('text') {
                            <qt-message-body
                              [content]="part.text"
                              [patterns]="patterns()"
                              [dialogueDetection]="detection()"
                              [diagramStyle]="diagramStyle()"
                              [mentions]="partMentions()[$index] ?? noMentions"
                            />
                          }
                          @case ('reasoning') {
                            <qt-thinking-block
                              [content]="part.content"
                              [collapsedByDefault]="session.thinkingCollapsed()"
                              [renderingPatterns]="patterns()"
                              [dialogueDetection]="detection()"
                            />
                          }
                          @case ('tools') {
                            <div
                              class="qt-chat-message-tools"
                              [class.qt-chat-message-tools-before-prose]="split.parts[$index + 1]?.kind === 'text'"
                            >
                              @for (tool of part.messages; track tool.id) {
                                @if (toolsPorted) {
                                  <qt-salon-slot piece="tool-message" [with]="{ message: tool, embedded: true }" />
                                } @else {
                                  {{ notPorted("A tool's result") }}
                                }
                              }
                            </div>
                          }
                        }
                      }
                    } @else {
                      <qt-message-body
                        [content]="message().content"
                        [renderedHtml]="message().renderedHtml"
                        [patterns]="patterns()"
                        [dialogueDetection]="detection()"
                        [diagramStyle]="diagramStyle()"
                        [mentions]="mentions()"
                      />
                    }
                  </ng-template>
                </qt-danger-cover>
              }

              @if (terminalSessionId(); as sessionId) {
                <div class="mt-2">
                  @if (onBoard()) {
                    <qt-terminal-dialog-launcher [sessionId]="sessionId" [chatId]="session.chatId()" />
                  } @else {
                    <qt-terminal-embed [sessionId]="sessionId" [chatId]="session.chatId()" />
                  }
                </div>
              }
              @if (refusedBackdrop()) {
                <div class="mt-2">
                  <button type="button" class="qt-button qt-button-secondary qt-button-sm" (click)="session.retryBackground(message().id)">
                    Try uncensored
                  </button>
                </div>
              }
              @if (showDangerBadges()) {
                <qt-salon-slot piece="danger-flags" [with]="{ message: message() }" />
              }
              @if (images().length > 0) {
                <div class="qt-chat-attachment-list">
                  @for (image of images(); track image.id) {
                    <button type="button" class="qt-button qt-chat-attachment-button" (click)="pictures.view(srcOf(image.filepath), image.filename, image.id)">
                      @if (imagesHidden()) {
                        <span class="qt-chat-attachment-image block w-20 h-20"><qt-hidden-image-tile [label]="image.filename" /></span>
                      } @else {
                        <img [src]="srcOf(image.filepath)" [alt]="image.filename" width="80" height="80" class="qt-chat-attachment-image" />
                      }
                      <div class="qt-chat-attachment-overlay"><qt-icon name="zoom-in" /></div>
                    </button>
                  }
                </div>
              }
              @if (trailingTools().length > 0) {
                <div class="qt-chat-message-tools">
                  @for (tool of trailingTools(); track tool.id) {
                    @if (toolsPorted) {
                      <qt-salon-slot piece="tool-message" [with]="{ message: tool, embedded: true }" />
                    } @else {
                      {{ notPorted("A tool's result") }}
                    }
                  }
                </div>
              }
              @if (turnError(); as reason) {
                <!-- The toast has already said it aloud, so no live region here. -->
                <p class="qt-message-turn-error">
                  <qt-icon name="alert-triangle" />
                  <span>The reply went astray: {{ reason }}</span>
                </p>
              }
              <qt-message-action-bar [message]="message()" [disabled]="!!regenerating()" />
            }
          </div>
        }
      </div>
      @if (message().role === 'USER' && avatar()) {
        <qt-message-avatar [avatar]="avatar()!" />
      }
    </div>
  `,
})
export class MessageRow {
  readonly message = input.required<Message>();
  /**
   * `board`: the words of a Call Board entry (L5), whose own header carries the
   * bar and the message's id. No face, and a terminal opens in a dialog.
   */
  readonly presentation = input<'chat' | 'board'>('chat');
  protected readonly onBoard = computed(() => this.presentation() === 'board');

  protected readonly session = inject(SalonSession);
  protected readonly pictures = inject(SalonPictures);
  protected readonly imagesHidden = inject(IMAGES_HIDDEN);
  protected readonly notPorted = notPortedSentence;
  protected readonly toolsPorted = injectPiecePorted('tool-message');
  protected readonly courierPorted = injectPiecePorted('courier');
  protected readonly noMentions = NO_MENTIONS;

  protected readonly role = computed(() => messageRowRole(this.message()));
  protected readonly factLine = computed(() => isEstablishedFactSeatLine(this.message()));
  protected readonly factBand = computed(() => isEstablishedFactAnnouncement(this.message()));
  protected readonly avatar = computed(() => (this.session.showAvatars() ? this.session.avatarOf(this.message()) : null));
  protected readonly badge = computed<AvatarBadge>(() => {
    const { provider, modelName, routeTrail } = this.message();
    return { provider, modelName, routeTrail };
  });
  protected readonly patterns = computed(() => this.session.template()?.renderingPatterns);
  protected readonly detection = computed(() => this.session.template()?.dialogueDetection);
  protected readonly diagramStyle = computed(() => resolveMessageDiagramStyle(this.message(), this.session.participantData()));

  protected readonly rowClass = computed(() =>
    [
      'qt-chat-message-row',
      this.message().role === 'USER' ? 'qt-chat-message-row-user' : 'qt-chat-message-row-assistant',
      this.factBand() ? 'qt-chat-established-fact-row' : '',
      this.message().pendingExternalPrompt ? 'qt-chat-message-row-courier' : '',
    ]
      .filter(Boolean)
      .join(' '),
  );
  protected readonly bubbleClass = computed(() =>
    [
      'chat-message',
      this.message().role === 'USER' ? 'qt-chat-message-user' : 'qt-chat-message-assistant',
      this.message().targetParticipantIds?.length ? 'qt-chat-message-whisper' : '',
      this.overheard() ? 'qt-chat-message-whisper-overheard' : '',
      this.message().isSilentMessage ? 'qt-chat-message-silent' : '',
      this.factBand() ? 'qt-chat-established-fact-band' : '',
      this.regenerating() ? 'qt-chat-message-regenerating' : '',
    ]
      .filter(Boolean)
      .join(' '),
  );

  protected readonly overheard = computed(() => this.session.isOverheard(this.message()));
  protected readonly whisperedTo = computed(() =>
    (this.message().targetParticipantIds ?? [])
      .map((id) => resolveWhisperTargetLabel(id, this.session.participantNames(), this.session.chat()?.user?.id))
      .join(', '),
  );

  protected readonly editing = computed(() => this.session.actions.editingId() === this.message().id);
  protected readonly source = computed(() => this.session.actions.sourceViews().has(this.message().id));
  protected readonly regenerating = computed(() => {
    const roll = this.session.regeneration.state();
    return roll?.messageId === this.message().id ? roll : null;
  });

  // "Not Dangerous" lifts the cover; the chips stay, as the record.
  protected readonly dangerMode = computed(() =>
    this.message().dangerFlags?.some((flag) => !flag.userOverridden)
      ? (this.session.conciergeDisplay()?.mode ?? 'SHOW')
      : 'SHOW',
  );
  protected readonly showDangerBadges = computed(
    () => !!this.message().dangerFlags?.length && this.session.conciergeDisplay()?.showWarningBadges !== false,
  );
  protected readonly refusedBackdrop = computed(
    () => this.session.canTryUncensored() && isLanternBackgroundRefusal(this.message()),
  );

  protected readonly mentions = computed(() => this.session.mentions.byMessage().get(this.message().id) ?? NO_MENTIONS);
  /** The prose split where each tool call and each thought came, or null when there is neither. */
  protected readonly layout = computed(() => {
    if (this.source()) return null;
    const message = this.message();
    const tools = message.attachedToolMessages ?? [];
    const reasoning = this.session.showThinking() ? resolveReasoningSegments(message) : [];
    return tools.length > 0 || reasoning.length > 0 ? buildInterleavedLayout(message.content, tools, reasoning) : null;
  });
  protected readonly partMentions = computed(() => {
    const layout = this.layout();
    return layout
      ? assignMentionsToRuns(
          layout.parts.map((part) => (part.kind === 'text' ? part.text : null)),
          this.mentions(),
        )
      : [];
  });
  protected readonly trailingTools = computed(() =>
    this.source() ? (this.message().attachedToolMessages ?? []) : (this.layout()?.trailingTools ?? []),
  );

  protected readonly terminalSessionId = computed(() => {
    const { systemSender, systemKind, content } = this.message();
    return systemSender === 'ariel' && systemKind === 'session-opened' ? extractTerminalSessionId(content) : null;
  });
  protected readonly images = computed(() => getImageAttachments(this.message()));
  protected readonly turnError = computed(() => {
    const error = this.session.streams.turnError();
    return error && this.session.actions.canResend(this.message().id) ? error.message : null;
  });

  protected srcOf(filepath: string): string {
    return filepath.startsWith('/') ? filepath : `/${filepath}`;
  }
}
