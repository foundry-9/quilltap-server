import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';

import type { AutonomousRoomListResponse, AutonomousRoomRow } from '@/lib/api/contract/responses/system';
import { ROOM_VERB_LABEL, badgeClass, formatTimestamp, primaryRoomVerb, summarizeBudget } from '@/lib/chat/autonomous-room-readout';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { STATE_LABEL, describeRunStateMessage } from '@/lib/ui/salon/room-run-state';

import { RealtimeService } from '../../../data/realtime.service';
import { injectAutonomousRoomAction } from '../../../workspace/autonomous-room-badges';
import { SettingsCardPart } from '../shared/settings-card-part';
import { injectQuery } from '@tanstack/angular-query';

/** The poll's pace while the realtime socket is down. */
const ROOMS_POLL_INTERVAL_MS = 5_000;

/** A scheduled room always shows; any other while it is idle, running or paused. */
function isListed(room: AutonomousRoomRow): boolean {
  return Boolean(room.scheduleCron) || room.runState === 'idle' || room.runState === 'running' || room.runState === 'paused';
}

function asRow(room: AutonomousRoomRow) {
  const state = room.runState ?? 'idle';
  const verb = primaryRoomVerb(state);
  return {
    room,
    state,
    label: STATE_LABEL[state] ?? state,
    verb,
    verbLabel: ROOM_VERB_LABEL[verb ?? 'start'],
    badge: badgeClass(state),
    budget: summarizeBudget(room),
    reason: describeRunStateMessage(room.runStateMessage),
  };
}

/**
 * The Autonomous Room Schedules card: every scheduled room, and every other one
 * that is idle, running or paused, with its budget and its Start, Stop and Edit.
 * The editor is lane L2's (`EditEnclaveModal`).
 */
@Component({
  selector: 'qt-autonomous-room-schedules-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SettingsCardPart],
  host: { class: 'block' },
  template: `
    @if (query.isLoading()) {
      <div class="qt-text-secondary">Loading autonomous rooms…</div>
    } @else if (query.error()) {
      <div class="qt-alert-error">Failed to load autonomous rooms.</div>
    } @else if (rooms().length === 0) {
      <div class="qt-text-small qt-text-muted">
        No active autonomous rooms. Cron-scheduled rooms always appear here; ad-hoc rooms appear while idle, running, or paused.
      </div>
    } @else {
      <div class="space-y-3">
        @for (row of rooms(); track row.room.id) {
          @let room = row.room;
          <div class="border qt-border-default rounded p-3">
            <div class="flex items-start justify-between gap-3">
              <div class="flex-1 min-w-0">
                <div class="flex items-center gap-2 flex-wrap">
                  <a [href]="'/salon/' + room.id" class="font-medium qt-text hover:underline truncate">{{
                    room.title || '(untitled autonomous room)'
                  }}</a>
                  <span class="qt-badge text-xs" [class]="row.badge">{{ row.label }}</span>
                  @if (room.scheduleCron) {
                    <span class="qt-badge qt-badge-auto text-xs">cron: {{ room.scheduleCron }}</span>
                  } @else {
                    <span class="qt-badge qt-badge-manual text-xs">manual</span>
                  }
                </div>
                <div class="qt-text-small mt-1">
                  <span>Last run: {{ timeOf(room.scheduleLastRunAt) }}</span>
                  <span class="mx-2">·</span>
                  <span>Next run: {{ timeOf(room.scheduleNextRunAt) }}</span>
                </div>
                <div class="qt-text-small">{{ row.budget }}</div>
                @if (row.reason; as reason) {
                  <div class="qt-text-small qt-text-muted italic mt-1">{{ reason }}</div>
                }
              </div>

              <div class="flex flex-col gap-1 shrink-0">
                <button
                  type="button"
                  class="qt-button-secondary text-xs px-2 py-1"
                  [disabled]="action.busyChatId() === room.id || !row.verb"
                  (click)="row.verb && action.run(room.id, row.verb)"
                >
                  {{ row.verbLabel }}
                </button>
                <button
                  type="button"
                  class="qt-button-secondary text-xs px-2 py-1"
                  [disabled]="action.busyChatId() === room.id || row.state === 'stopped'"
                  (click)="action.run(room.id, 'stop')"
                >
                  Stop
                </button>
                <button
                  type="button"
                  class="qt-button-secondary text-xs px-2 py-1"
                  title="Edit this enclave’s schedule, budget, and visibility"
                  [disabled]="action.busyChatId() === room.id"
                  (click)="edited.set({ chatId: room.id, currentTitle: room.title })"
                >
                  Edit
                </button>
              </div>
            </div>
          </div>
        }
      </div>
    }
    @if (edited(); as room) {
      <qt-settings-card-part
        part="enclaveEditor"
        [inputs]="room"
        [outputs]="['closed', 'saved']"
        (said)="finishEdit($event.name)"
      />
    }
  `,
})
export class AutonomousRoomSchedulesCard {
  private readonly realtime = inject(RealtimeService);
  protected readonly query = injectQuery(() => ({
    queryKey: queryKeys.system.autonomousRooms,
    queryFn: ({ signal: abort }: { signal: AbortSignal }) =>
      apiFetch<AutonomousRoomListResponse>('/api/v1/system/autonomous-rooms', { signal: abort }),
    // The `autonomousRooms` topic keeps the list; the timer stands in while the socket is down.
    refetchInterval: this.realtime.refetchInterval(ROOMS_POLL_INTERVAL_MS),
  }));
  /** Start, pause, resume and stop, shown at once and shared with the toolbar's badges. */
  protected readonly action = injectAutonomousRoomAction('Autonomous-room action failed');
  /** The room whose editor is open, as the editor's inputs. */
  protected readonly edited = signal<{ chatId: string; currentTitle: string } | null>(null);
  protected readonly timeOf = formatTimestamp;

  protected readonly rooms = computed(() => (this.query.data()?.rooms ?? []).filter(isListed).map(asRow));

  protected finishEdit(outcome: string): void {
    this.edited.set(null);
    if (outcome === 'saved') void this.query.refetch();
  }
}
