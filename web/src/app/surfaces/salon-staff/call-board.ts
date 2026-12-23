import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal } from '@angular/core';

import { PIP_IMPORTANCE_CLASS, CALL_BOARD_STACK_CAP, capStack, offersWideView, stackImportance } from '@/lib/ui/salon/call-board';
import { renderItemNotices, type RenderItem } from '@/lib/ui/salon/announcement-render-items';
import { getAnnouncementAccentClasses, getAnnouncementSenderName, getSystemKindDisplayLabel } from '@/lib/ui/salon/system-message-labels';
import type { Message } from '@/lib/ui/salon/types';

import { Icon } from '../../ui/icon';
import { Modal } from '../../ui/modal';
import { Tooltip } from '../../ui/tooltip';
import { MessageRow } from '../salon/message-row';
import { SalonSession } from '../salon/salon-session';
import { SalonSlot } from '../salon/salon-slot';
import { AnnouncementBarContents, FoldedMentions } from './announcement-bar';
import { CallBoard } from './call-board-state';

/** The board's sticky header: its title and the button that folds it, or the button alone once folded. */
@Component({
  selector: 'qt-call-board-header',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, Tooltip],
  host: { class: 'contents' },
  template: `
    <div class="qt-call-board-header">
      @if (!board.collapsed()) {
        <h2 class="qt-call-board-title">The Call Board</h2>
      }
      <qt-tooltip [content]="label()">
        <button type="button" class="qt-call-board-toggle" [attr.aria-label]="label()" (click)="board.toggleCollapsed()">
          <qt-icon [name]="board.collapsed() ? 'chevron-left' : 'chevron-right'" class="w-4 h-4" aria-hidden="true" />
        </button>
      </qt-tooltip>
    </div>
  `,
})
export class CallBoardHeader {
  protected readonly board = inject(CallBoard);
  protected readonly label = computed(() => (this.board.collapsed() ? 'Show the Call Board' : 'Fold the Call Board away'));
}

/** One notice: a line that opens its words in place, and a wider view of them where they need it. */
@Component({
  selector: 'qt-call-board-entry',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AnnouncementBarContents, FoldedMentions, Icon, MessageRow, Modal, NgTemplateOutlet, SalonSlot],
  host: { class: 'contents' },
  template: `
    <div
      class="qt-call-board-entry"
      [class.qt-call-board-entry-open]="open()"
      [class.qt-call-board-entry-whisper]="!!message().targetParticipantIds?.length"
    >
      <button
        #header
        type="button"
        class="qt-call-board-entry-header"
        [class]="accent()"
        [id]="'message-' + message().id"
        [attr.data-message-id]="message().id"
        [attr.data-staff]="message().systemSender || null"
        [attr.aria-expanded]="open()"
        [attr.aria-controls]="bodyId()"
        (click)="board.toggleNotice(message().id, header)"
      >
        <qt-announcement-bar-contents [message]="message()" [expanded]="open()" />
      </button>
      @if (!open() && mentioned()) {
        <div class="qt-call-board-entry-mentions"><qt-folded-mentions [messageId]="message().id" /></div>
      }
      @if (open()) {
        <div class="qt-call-board-entry-body" role="region" [id]="bodyId()" [attr.aria-labelledby]="'message-' + message().id">
          @if (offersWide()) {
            <button type="button" class="qt-call-board-entry-wide" (click)="wide.set(true)">
              <qt-icon name="expand" class="w-3 h-3" aria-hidden="true" />
              Open larger
            </button>
          }
          <ng-container [ngTemplateOutlet]="words" />
          @if (wide()) {
            <qt-modal
              [title]="wideTitle()"
              maxWidth="wide"
              dialogClass="qt-call-board-dialog"
              bodyClass="qt-dialog-body-default flex-1 overflow-y-auto qt-call-board-dialog-body"
              [showCloseButton]="true"
              [dirty]="false"
              (closed)="wide.set(false)"
            >
              <div class="qt-call-board-dialog-message"><ng-container [ngTemplateOutlet]="words" /></div>
            </qt-modal>
          }
        </div>
      }
      <ng-template #words>
        <!-- An operator's run of a tool keeps its result as JSON: its card reads it. The header has said whose it is. -->
        @if (message().role === 'TOOL') {
          <qt-salon-slot piece="tool-message" [with]="{ message: message(), embedded: true }" />
        } @else {
          <qt-message-row [message]="message()" presentation="board" />
        }
      </ng-template>
    </div>
  `,
})
export class CallBoardEntry {
  readonly message = input.required<Message>();

  protected readonly board = inject(CallBoard);
  private readonly session = inject(SalonSession);
  protected readonly open = computed(() => this.board.openNoticeId() === this.message().id);
  /** The wider view goes with the entry: one closed from inside it does not come back with it. */
  protected readonly wide = linkedSignal({ source: this.open, computation: () => false });
  protected readonly bodyId = computed(() => `call-board-body-${this.message().id}`);
  protected readonly accent = computed(() => getAnnouncementAccentClasses(this.message()));
  protected readonly mentioned = computed(() => this.session.mentions.byMessage().has(this.message().id));
  protected readonly offersWide = computed(() => offersWideView(this.message()));
  protected readonly wideTitle = computed(
    () =>
      `${getAnnouncementSenderName(this.message(), this.session.announcerNames())} — ${getSystemKindDisplayLabel(this.message()) || 'announcement'}`,
  );
}

/**
 * The board's part of one row: the notices that came before the row's message
 * (or after the last one), a count of them while the board is folded, or
 * nothing. It comes before the message in the page, so they are read in order.
 */
@Component({
  selector: 'qt-call-board-cell',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CallBoardEntry],
  host: { class: 'contents' },
  template: `
    @if (notices().length === 0) {
      <div class="qt-call-board-cell"></div>
    } @else if (board.collapsed()) {
      <div class="qt-call-board-cell">
        <button #pip type="button" [class]="'qt-call-board-pip ' + pipClass()" [attr.aria-label]="pipLabel()" (click)="board.showAt(pip)">{{ notices().length }}</button>
      </div>
    } @else {
      <div class="qt-call-board-cell">
        <div class="qt-call-board-stack" role="group" [attr.aria-label]="stackLabel()">
          @for (notice of stack().shown; track notice.message.id) {
            <qt-call-board-entry [message]="notice.message" />
          }
          @if (long()) {
            <button #more type="button" class="qt-call-board-more" [attr.aria-expanded]="uncapped()" (click)="board.toggleUncapped(item().id, more)">{{ uncapped() ? 'Show fewer' : 'and ' + stack().hidden + ' more' }}</button>
          }
        </div>
      </div>
    }
  `,
})
export class CallBoardCell {
  readonly item = input.required<RenderItem>();

  protected readonly board = inject(CallBoard);
  private readonly session = inject(SalonSession);
  protected readonly notices = computed(() => renderItemNotices(this.item()));
  protected readonly uncapped = computed(() => this.board.uncapped().has(this.item().id));
  protected readonly stack = computed(() => capStack(this.notices(), this.uncapped()));
  protected readonly long = computed(() => this.notices().length > CALL_BOARD_STACK_CAP + 1);
  protected readonly pipClass = computed(() => PIP_IMPORTANCE_CLASS[stackImportance(this.notices().map((notice) => notice.message))]);

  /** Whose message the notices precede; null after the last one. */
  private readonly before = computed(() => {
    const item = this.item();
    if (item.kind !== 'message') return null;
    const { message } = item;
    if (message.systemSender) return getAnnouncementSenderName(message, this.session.announcerNames());
    if (message.role === 'TOOL') return 'the tool';
    return this.session.avatarOf(message)?.name ?? (message.role === 'USER' ? 'the operator' : 'the next speaker');
  });
  protected readonly stackLabel = computed(() => {
    const name = this.before();
    return name ? `Announcements before ${name}’s message` : 'Latest announcements';
  });
  protected readonly pipLabel = computed(() => {
    const count = this.notices().length;
    const name = this.before();
    const where = name ? `before ${name}’s message` : 'at the end of the chat';
    return `${count} ${count === 1 ? 'announcement' : 'announcements'} ${where}. Show the Call Board.`;
  });
}
