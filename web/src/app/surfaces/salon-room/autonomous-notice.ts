import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import type { AutonomousRoomListResponse } from '@/lib/api/contract/responses/system';
import { ROOM_VERB_LABEL, primaryRoomVerb } from '@/lib/chat/autonomous-room-readout';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { STATE_LABEL, describeRunStateMessage } from '@/lib/ui/salon/room-run-state';

import { RealtimeService } from '../../data/realtime.service';
import { injectAutonomousRoomAction } from '../../workspace/autonomous-room-badges';
import { SalonDialogs } from '../salon/salon-dialogs';
import { SalonSession } from '../salon/salon-session';
import { SeatTaker } from './seat-taker';

/** The list's pace while the realtime socket is down, as the badges'. */
const ROOMS_POLL_INTERVAL_MS = 5_000;

/**
 * In the composer's place in an autonomous room, where nobody waits for the
 * operator (#670): the run's controls, which are the toolbar badge's and the
 * Settings card's own; a note to the cast, an announcement, a picture; the
 * room's settings; and stepping onto the stage, which makes the room an
 * ordinary chat. The port of `AutonomousRoomComposerNotice` and
 * `useRoomRunControls`.
 */
@Component({
  selector: 'qt-autonomous-notice',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SeatTaker],
  host: { class: 'contents' },
  template: `
    <div class="qt-chat-composer" data-testid="autonomous-room-composer-notice">
      <div class="qt-chat-composer-content">
        <div role="note" class="rounded-lg border qt-border-default qt-bg-card p-4 space-y-3">
          <div class="flex flex-wrap items-center gap-2">
            <p class="qt-label">An autonomous room — the company converses without you</p>
            <span class="qt-badge text-xs" data-testid="autonomous-room-run-state">{{ label() }}</span>
          </div>
          <p class="qt-body-sm qt-text-secondary">
            Nobody here waits upon your word, so there is no pen at your elbow. You may start or halt the proceedings, leave the cast a note,
            or step onto the stage yourself, though the room is then an ordinary chat for good.
          </p>
          @if (reason(); as words) {
            <p class="qt-body-sm qt-text-muted italic">{{ words }}</p>
          }
          <div class="flex flex-wrap items-center gap-2">
            <button type="button" class="qt-button qt-button-primary qt-button-sm" [disabled]="running() || !verb()" (click)="run(verb())">
              {{ verbLabel() }}
            </button>
            <button type="button" class="qt-button qt-button-secondary qt-button-sm" [disabled]="running() || state() === 'stopped'" (click)="run('stop')">
              Stop
            </button>
            <button type="button" class="qt-button qt-button-secondary qt-button-sm" (click)="session.editingEnclave.set(true)">Edit Enclave</button>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <button type="button" class="qt-button qt-button-secondary qt-button-sm" [disabled]="busy()" (click)="dialogs.open('inform')">
              Inform the cast
            </button>
            <button type="button" class="qt-button qt-button-secondary qt-button-sm" [disabled]="busy()" (click)="dialogs.open('insert-announcement')">
              Insert announcement
            </button>
            <button type="button" class="qt-button qt-button-secondary qt-button-sm" [disabled]="busy()" (click)="session.generateImageOpen.set(true)">
              Generate image
            </button>
          </div>
          @if (session.llmParticipants().length > 0) {
            <div class="flex flex-wrap items-center gap-2"><qt-seat-taker [disabled]="busy()" /></div>
          }
        </div>
      </div>
    </div>
  `,
})
export class AutonomousNotice {
  protected readonly session = inject(SalonSession);
  protected readonly dialogs = inject(SalonDialogs);
  private readonly realtime = inject(RealtimeService);
  private readonly rooms = injectQuery(() => ({
    queryKey: queryKeys.system.autonomousRooms,
    queryFn: ({ signal }: { signal: AbortSignal }) => apiFetch<AutonomousRoomListResponse>('/api/v1/system/autonomous-rooms', { signal }),
    refetchInterval: this.realtime.refetchInterval(ROOMS_POLL_INTERVAL_MS),
  }));
  private readonly action = injectAutonomousRoomAction('Autonomous-room action failed');

  private readonly row = computed(() => this.rooms.data()?.rooms.find((room) => room.id === this.session.chatId()));
  /** The shared list's word; the chat's own stands in until the list is read. */
  protected readonly state = computed(() => (this.row() ?? this.session.chat())?.runState ?? 'idle');
  protected readonly label = computed(() => STATE_LABEL[this.state()]);
  protected readonly reason = computed(() => describeRunStateMessage(this.row()?.runStateMessage));
  protected readonly verb = computed(() => primaryRoomVerb(this.state()));
  protected readonly verbLabel = computed(() => ROOM_VERB_LABEL[this.verb() ?? 'start']);
  protected readonly running = computed(() => this.action.busyChatId() === this.session.chatId());
  protected readonly busy = computed(() => this.session.streams.responding() || this.session.streams.sending());

  protected run(verb: ReturnType<typeof primaryRoomVerb> | 'stop'): void {
    if (verb) void this.action.run(this.session.chatId(), verb);
  }
}
