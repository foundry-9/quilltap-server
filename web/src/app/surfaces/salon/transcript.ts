import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterNextRender,
  afterRenderEffect,
  computed,
  inject,
  viewChild,
  viewChildren,
} from '@angular/core';

import { renderItemMessageIds } from '@/lib/ui/salon/announcement-render-items';

import { Icon } from '../../ui/icon';
import { CallBoardCell, CallBoardHeader } from '../salon-staff/call-board';
import { CallBoard } from '../salon-staff/call-board-state';
import { notPortedSentence } from '../../workspace/doors';
import { AutoScroll } from './auto-scroll';
import { MessageRow } from './message-row';
import { SalonSession } from './salon-session';
import { injectPiecePorted } from './salon-places';
import { SalonSlot } from './salon-slot';
import { StreamingMessage } from './streaming-message';
import { rowTransform, rowVirtualizer } from './transcript-virtualizer';

/**
 * The transcript: the port of `VirtualizedMessageList`. Only the rows near the
 * view are in the page. The reply still arriving is drawn after them, outside
 * the virtual list, so its growth never re-measures a row.
 *
 * The Call Board (L5) lays announcements beside the lines they precede when
 * the chat is 960 pixels wide or more: each row then has the board's cell
 * before its own. The row's own part keeps its element whichever way it is
 * laid out, so a line being edited is not taken away by a change of width.
 */
@Component({
  selector: 'qt-transcript',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CallBoardCell, CallBoardHeader, Icon, MessageRow, SalonSlot, StreamingMessage],
  host: { class: 'contents' },
  template: `
    <div #viewport class="qt-chat-messages-viewport">
      <!-- One keeper of the place (AutoScroll): the browser's own anchoring is off. -->
      <div #scroller class="qt-chat-messages" style="overflow-anchor: none" [class]="board.scrollerClass()">
        @if (board.on()) {
          <qt-call-board-header />
        }
        <div class="qt-chat-messages-list">
          <div #sizer class="relative w-full" [style.height.px]="virtualizer.totalSize()">
            @for (row of rows(); track row.item.id) {
              <div
                #rowElement
                class="absolute top-0 left-0 w-full"
                [class.qt-call-board-row]="board.on()"
                [attr.data-index]="row.index"
                [style.transform]="transformOf(row.start)"
              >
                @if (board.on()) {
                  <qt-call-board-cell [item]="row.item" />
                }
                <div [class]="board.on() ? 'qt-call-board-row-main' : 'contents'">
                @switch (row.item.kind) {
                  @case ('message') {
                    <!-- On the Call Board, a close that ended on a notice beside this line stands above it. -->
                    <qt-salon-slot piece="scene-dividers" [with]="{ message: row.item.message, place: 'before' }" />
                    @if (row.item.message.role === 'TOOL') {
                      @if (toolsPorted) {
                        <qt-salon-slot piece="tool-message" [with]="{ message: row.item.message, embedded: false }" />
                      } @else {
                        <p class="qt-chat-message-row qt-text-xs qt-text-secondary">{{ notPorted("A tool's result") }}</p>
                      }
                    } @else {
                      <qt-message-row [message]="row.item.message" />
                    }
                    <qt-salon-slot piece="scene-dividers" [with]="{ message: row.item.message, place: 'after' }" />
                  }
                  @case ('announcement-group') {
                    @if (announcementsPorted) {
                      <qt-salon-slot piece="announcement-group" [with]="{ messages: messagesOf(row.item) }" />
                    } @else {
                      <!-- Where nobody provides the chips (a spec), each announcement is drawn in full, so none is lost. -->
                      @for (member of row.item.members; track member.message.id) {
                        @if (toolsPorted && member.message.role === 'TOOL') {
                          <qt-salon-slot piece="tool-message" [with]="{ message: member.message, embedded: false }" />
                        } @else {
                          <qt-message-row [message]="member.message" />
                        }
                      }
                    }
                    @for (member of row.item.members; track member.message.id) {
                      <qt-salon-slot piece="scene-dividers" [with]="{ message: member.message, place: 'after' }" />
                    }
                  }
                  @case ('notice-tail') {
                    <!-- Notices no line follows yet are beside this row, which has no line of its own. -->
                    @for (notice of row.item.notices; track notice.message.id) {
                      <qt-salon-slot piece="scene-dividers" [with]="{ message: notice.message, place: 'after' }" />
                    }
                  }
                  @case ('green-room') {
                    <qt-salon-slot piece="green-room" [with]="{ room: row.item.room }" />
                  }
                }
                </div>
              </div>
            }
          </div>

          <!-- Outside the rows, a reply still arriving keeps the messages' own width. -->
          <div #tail [class]="board.on() ? 'qt-call-board-row' : ''">
            @if (board.on()) {
              <div class="qt-call-board-cell"></div>
            }
            <div class="space-y-4" [class]="board.on() ? 'qt-call-board-row-main' : ''">
              @if (streams.responding()) {
                <qt-streaming-message
                  [character]="session.respondingCharacter()"
                  [content]="streams.streamingContent()"
                  [arriving]="streams.streaming()"
                  [reasoning]="session.showThinking() ? streams.streamingReasoning() : ''"
                  [batches]="session.tools.batches()"
                />
              }
              @for (stream of streams.concurrentStreams(); track stream.participantId) {
                <qt-streaming-message
                  [character]="session.shownCharacter(stream.participantId)"
                  [content]="stream.content"
                  [arriving]="stream.content.length > 0"
                />
              }
              <div></div>
            </div>
          </div>
        </div>
      </div>

      @if (scroll.settled() && !scroll.atBottom()) {
        <button
          type="button"
          class="qt-chat-scroll-to-bottom"
          aria-label="Jump to latest message"
          title="Jump to latest message"
          (click)="scroll.toBottom()"
        >
          <qt-icon name="chevron-down" class="w-5 h-5" aria-hidden="true" />
        </button>
      }
    </div>
  `,
})
export class Transcript {
  protected readonly session = inject(SalonSession);
  protected readonly streams = this.session.streams;
  protected readonly scroll = inject(AutoScroll);
  protected readonly board = inject(CallBoard);
  protected readonly notPorted = notPortedSentence;
  protected readonly toolsPorted = injectPiecePorted('tool-message');
  protected readonly announcementsPorted = injectPiecePorted('announcement-group');

  private readonly viewport = viewChild.required<ElementRef<HTMLElement>>('viewport');
  private readonly scroller = viewChild.required<ElementRef<HTMLElement>>('scroller');
  private readonly sizer = viewChild.required<ElementRef<HTMLElement>>('sizer');
  private readonly tail = viewChild.required<ElementRef<HTMLElement>>('tail');
  private readonly rowElements = viewChildren<ElementRef<HTMLElement>>('rowElement');

  protected readonly virtualizer = rowVirtualizer({
    scroller: () => this.scroller().nativeElement,
    keys: computed(() => this.session.renderItems().map((item) => item.id)),
    rowElements: () => this.rowElements().map((row) => row.nativeElement),
    sizer: () => this.sizer().nativeElement,
    placed: () => this.scroll.keep(),
  });
  protected readonly transformOf = rowTransform;

  /**
   * By key, not by place: when the rows change (a width that brings the Call
   * Board, a line put in above), the places are the old ones until they are
   * worked out again, and a row must not be drawn as another's meanwhile.
   */
  protected readonly rows = computed(() => {
    const items = new Map(this.session.renderItems().map((item) => [item.id, item]));
    return this.virtualizer.rows().flatMap((row) => {
      const item = items.get(String(row.key));
      return item ? [{ index: row.index, start: row.start, item }] : [];
    });
  });

  protected readonly messagesOf = (item: { members: Array<{ message: import('@/lib/ui/salon/types').Message }> }) =>
    item.members.map((member) => member.message);

  constructor() {
    afterNextRender(() => this.board.watch(this.viewport().nativeElement));
    this.scroll.connect({
      container: () => this.scroller().nativeElement,
      tail: () => this.tail().nativeElement,
      rowsBetween: (from, to) => {
        const above = this.aboveRows();
        return this.virtualizer.rowsBetween(from - above, to - above).map(({ key, start, size }) => ({ key: String(key), start: start + above, size }));
      },
      rowOf: (key) => {
        const row = this.virtualizer.rowOf(key);
        return row && { key, start: row.start + this.aboveRows(), size: row.size };
      },
      messageCount: () => this.session.renderMessages().length,
      newestOwn: () => this.session.renderMessages().filter((message) => message.role === 'USER' && !message.systemSender).at(-1)?.id,
      newestIsNote: () => !!this.session.renderMessages().at(-1)?.systemSender,
      loading: this.session.data.loading,
      responding: this.streams.responding,
      followReplies: () => this.session.settings()?.autoScrollOnResponseComplete ?? false,
    });
    // After each drawing that moves something, and not only the last of several:
    // a reply goes from under the rows before its own row is there, and the
    // browser brings the view up in between, which no reader asked for.
    afterRenderEffect(() => {
      this.virtualizer.rows();
      this.virtualizer.totalSize();
      this.streams.responding();
      this.streams.streamingContent();
      this.streams.concurrentStreams();
      this.board.scrollerClass();
      this.scroll.keep();
    });
  }

  /** What stands over the rows in the scroller: its padding, or the Call Board's header. */
  private aboveRows(): number {
    const scroller = this.scroller().nativeElement;
    return this.sizer().nativeElement.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
  }

  /** The scroller, for a search to highlight in. */
  element(): HTMLElement {
    return this.scroller().nativeElement;
  }

  /** Bring the row that holds a message into the drawn window. False when no row does. */
  scrollToMessage(messageId: string): boolean {
    const index = this.session.renderItems().findIndex((item) => renderItemMessageIds(item).includes(messageId));
    if (index < 0) return false;
    this.scroll.leaveFor();
    this.virtualizer.scrollToIndex(index, { align: 'center' });
    return true;
  }

  scrollToEnd(): void {
    this.scroll.toBottom();
  }
}
