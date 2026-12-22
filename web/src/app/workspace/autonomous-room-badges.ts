import { ChangeDetectionStrategy, Component, computed, inject, signal, type Signal } from '@angular/core';
import { injectMutation, injectQuery, QueryClient } from '@tanstack/angular-query';

import type { AutonomousRoomListResponse, AutonomousRoomRow } from '@/lib/api/contract/responses/system';
import { getErrorMessage } from '@/lib/error-utils';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { RealtimeService } from '../data/realtime.service';
import { Icon } from '../ui/icon';
import { now } from '../ui/now';
import { ToastService } from '../ui/toast.service';

const POLL_INTERVAL_MS = 5_000;
const TICK_INTERVAL_MS = 1_000;

export type AutonomousRoomActionVerb = 'start' | 'pause' | 'stop' | 'resume';

type RunState = NonNullable<AutonomousRoomRow['runState']>;

/**
 * The shared optimistic start/pause/stop/resume write for autonomous rooms:
 * the port of `useAutonomousRoomAction` (`hooks/useAutonomousRoomAction.ts`).
 *
 * The server flips the run state synchronously (start/resume → running,
 * pause → paused, stop → stopped), so the cached run state is patched the
 * instant the button is clicked instead of waiting for the POST and the
 * revalidation round trip, which can lag when the server is busy running a
 * turn. `onMutate` applies the optimistic patch, `onError` rolls back,
 * `onSettled` revalidates.
 *
 * `run(chatId, verb)` is the click handler: it marks that room busy (so its
 * buttons disable) until the POST settles. A failure is logged under
 * `errorLabel`, the state is rolled back, and the server's message is shown
 * in an error toast (#282).
 *
 * Call it in an injection context.
 */
export function injectAutonomousRoomAction(errorLabel: string): {
  run: (chatId: string, verb: AutonomousRoomActionVerb) => Promise<void>;
  busyChatId: Signal<string | null>;
} {
  const queryClient = inject(QueryClient);
  const toast = inject(ToastService);
  const busyChatId = signal<string | null>(null);

  const mutation = injectMutation(() => ({
    mutationFn: async ({ chatId, verb }: { chatId: string; verb: AutonomousRoomActionVerb }) => {
      try {
        await apiFetch(`/api/v1/chats/${chatId}/autonomous-room?action=${verb}`, { method: 'POST' });
      } catch (err) {
        throw new Error(apiErrorMessage(err, `Failed to ${verb}`));
      }
    },
    onMutate: async ({ chatId, verb }: { chatId: string; verb: AutonomousRoomActionVerb }) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.system.autonomousRooms });
      const previous = queryClient.getQueryData<AutonomousRoomListResponse>(queryKeys.system.autonomousRooms);
      const optimisticState: RunState = verb === 'pause' ? 'paused' : verb === 'stop' ? 'stopped' : 'running';
      queryClient.setQueryData<AutonomousRoomListResponse>(queryKeys.system.autonomousRooms, (cur) => ({
        rooms: (cur?.rooms ?? []).map((r) => (r.id === chatId ? { ...r, runState: optimisticState } : r)),
      }));
      return { previous };
    },
    onError: (
      err: Error,
      _vars: { chatId: string; verb: AutonomousRoomActionVerb },
      context: { previous: AutonomousRoomListResponse | undefined } | undefined,
    ) => {
      if (context?.previous !== undefined) {
        queryClient.setQueryData(queryKeys.system.autonomousRooms, context.previous);
      }
      console.error(errorLabel, err);
      toast.error(getErrorMessage(err, errorLabel));
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.system.autonomousRooms });
    },
  }));

  const run = async (chatId: string, verb: AutonomousRoomActionVerb): Promise<void> => {
    busyChatId.set(chatId);
    try {
      await mutation.mutateAsync({ chatId, verb });
    } catch {
      // Already logged in the mutation's onError handler.
    } finally {
      busyChatId.set(null);
    }
  };

  return { run, busyChatId: busyChatId.asReadonly() };
}

function abbreviate(text: string): string {
  return text
    .split(/\s+/)
    .map((word) => word.charAt(0))
    .filter((c) => c.length > 0)
    .join('');
}

function trimZero(s: string): string {
  return s.replace(/\.0$/, '');
}

function formatTokens(n: number): string {
  n = Math.max(0, Math.floor(n));
  const K = 1024;
  const M = K * K;
  const G = M * K;
  if (n < K) return String(n);
  if (n < M) {
    const v = n / K;
    return `${v < 10 ? trimZero(v.toFixed(1)) : Math.round(v)}K`;
  }
  if (n < G) {
    const v = n / M;
    return `${v < 10 ? trimZero(v.toFixed(1)) : Math.round(v)}M`;
  }
  const v = n / G;
  return `${v < 10 ? trimZero(v.toFixed(1)) : Math.round(v)}B`;
}

function formatTime(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mm = Math.floor(totalSec / 60);
  const ss = totalSec % 60;
  return `${mm}:${ss.toString().padStart(2, '0')}`;
}

function timeRemainingMs(room: AutonomousRoomRow, nowMs: number): number {
  const max = room.budgetMaxWallClockMs;
  if (!max) return 0;
  if (!room.runStartedAt) return max;
  const start = Date.parse(room.runStartedAt);
  if (Number.isNaN(start)) return max;
  const end = room.runState === 'running' ? nowMs : room.runEndedAt ? Date.parse(room.runEndedAt) : nowMs;
  // Exclude accumulated paused time so the countdown matches the budget check.
  const elapsed = (Number.isNaN(end) ? nowMs : end) - start - (room.runPausedAccumMs ?? 0);
  return Math.max(0, max - Math.max(0, elapsed));
}

type BudgetReadout =
  | { kind: 'tokens'; label: string; used: number; total: number }
  | { kind: 'messages'; label: string; used: number; total: number }
  | { kind: 'time'; label: string; usedMs: number; totalMs: number }
  | null;

function selectBudgetReadout(room: AutonomousRoomRow, nowMs: number): BudgetReadout {
  if (room.budgetMaxTokens != null) {
    const total = room.budgetMaxTokens;
    const used = Math.max(0, room.runTokensConsumed ?? 0);
    const remaining = Math.max(0, total - used);
    return { kind: 'tokens', label: formatTokens(remaining), used, total };
  }
  if (room.budgetMaxTurns != null) {
    const total = room.budgetMaxTurns;
    const used = Math.max(0, room.runTurnsConsumed ?? 0);
    const remaining = Math.max(0, total - used);
    return { kind: 'messages', label: String(remaining), used, total };
  }
  if (room.budgetMaxWallClockMs != null) {
    const total = room.budgetMaxWallClockMs;
    const remainingMs = timeRemainingMs(room, nowMs);
    const usedMs = Math.max(0, total - remainingMs);
    return { kind: 'time', label: formatTime(remainingMs), usedMs, totalMs: total };
  }
  return null;
}

function buildLabel(room: AutonomousRoomRow): string {
  const chat = abbreviate(room.title || 'untitled');
  if (room.projectName) {
    const project = abbreviate(room.projectName);
    if (project) return `${project}:${chat || '?'}`;
  }
  return chat || '?';
}

function buildTooltip(room: AutonomousRoomRow, readout: BudgetReadout): string {
  const projectLine = room.projectName ?? '(no project)';
  const titleLine = room.title || '(untitled autonomous room)';
  const status = room.runState ?? 'idle';
  let limitLine = 'no budget set';
  if (readout?.kind === 'tokens') {
    limitLine = `tokens: ${readout.used.toLocaleString()}/${readout.total.toLocaleString()}`;
  } else if (readout?.kind === 'messages') {
    limitLine = `messages: ${readout.used}/${readout.total}`;
  } else if (readout?.kind === 'time') {
    limitLine = `time: ${formatTime(readout.usedMs)}/${formatTime(readout.totalMs)}`;
  }
  return `${projectLine}\n${titleLine}\n${limitLine}\nstatus: ${status}`;
}

/** One badge as the template draws it. */
interface BadgeView {
  room: AutonomousRoomRow;
  isRunning: boolean;
  label: string;
  readoutLabel: string | null;
  verbLabel: string;
  tooltip: string;
}

/**
 * Compact handles in the page toolbar, one per autonomous chat that is
 * currently idle, paused, or running: the port of `AutonomousRoomBadges`
 * (`components/layout/autonomous-room-badges.tsx`). Each badge abbreviates the
 * chat title (and the parent project, if any), shows a single
 * budget-remaining readout, and exposes an inline play/pause button.
 *
 * The list is pushed by the `autonomousRooms` topic; the 5 s poll is the
 * fallback for a dropped socket. A shared 1 s clock (`now`) refreshes the time
 * readout between reads for running, time-budgeted rooms: that readout drifts
 * because the *client's* clock advances, so it never involves the server.
 *
 * @example
 * <qt-autonomous-room-badges />
 */
@Component({
  selector: 'qt-autonomous-room-badges',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  template: `
    @if (badges().length > 0) {
      <div class="qt-autonomous-badge-group">
        @for (badge of badges(); track badge.room.id) {
          <div
            class="qt-autonomous-badge"
            [class.qt-autonomous-badge-running]="badge.isRunning"
            [class.qt-autonomous-badge-idle]="!badge.isRunning"
            [attr.title]="badge.tooltip"
          >
            <a [attr.href]="'/salon/' + badge.room.id" class="qt-autonomous-badge-link">
              <span>{{ badge.label }}</span>
              @if (badge.readoutLabel !== null) {
                <span>{{ badge.readoutLabel }}</span>
              }
            </a>
            <button
              type="button"
              class="qt-autonomous-badge-button"
              (click)="toggle(badge.room, $event)"
              [disabled]="busyChatId() === badge.room.id"
              [attr.aria-label]="badge.verbLabel + ' ' + badge.label"
              [attr.title]="badge.verbLabel"
            >
              @if (badge.isRunning) {
                <qt-icon name="pause" class="w-2.5 h-2.5" />
              } @else {
                <qt-icon name="play" class="w-2.5 h-2.5" />
              }
            </button>
          </div>
        }
      </div>
    }
  `,
})
export class AutonomousRoomBadges {
  private readonly realtime = inject(RealtimeService);

  private readonly list = injectQuery(() => ({
    queryKey: queryKeys.system.autonomousRooms,
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      apiFetch<AutonomousRoomListResponse>('/api/v1/system/autonomous-rooms', { signal, cache: 'no-store' }),
    // Pushed by the `autonomousRooms` topic; the 5 s poll is the fallback
    // for a dropped socket.
    refetchInterval: this.realtime.refetchInterval(POLL_INTERVAL_MS),
  }));

  // Optimistic toggle: patch the cached run state immediately, roll back on
  // error, revalidate on settle.
  private readonly action = injectAutonomousRoomAction('Autonomous-room badge action failed');
  protected readonly busyChatId = this.action.busyChatId;

  private readonly rooms = computed(() =>
    (this.list.data()?.rooms ?? []).filter(
      (r) => r.runState === 'idle' || r.runState === 'running' || r.runState === 'paused',
    ),
  );

  private readonly hasTimeBudgetedRunning = computed(() =>
    this.rooms().some((r) => r.runState === 'running' && r.budgetMaxWallClockMs != null),
  );

  // Only a running, time-budgeted room needs a second hand; everything else
  // reads a frozen snapshot and costs no redraws at all.
  private readonly nowMs = now(TICK_INTERVAL_MS, this.hasTimeBudgetedRunning);

  protected readonly badges = computed<BadgeView[]>(() => {
    const nowMs = this.nowMs();
    return this.rooms().map((room) => {
      const isRunning = room.runState === 'running';
      const readout = selectBudgetReadout(room, nowMs);
      return {
        room,
        isRunning,
        label: buildLabel(room),
        readoutLabel: readout ? readout.label : null,
        verbLabel: isRunning ? 'Pause' : room.runState === 'paused' ? 'Resume' : 'Start',
        tooltip: buildTooltip(room, readout),
      };
    });
  });

  protected async toggle(room: AutonomousRoomRow, event: Event): Promise<void> {
    event.preventDefault();
    event.stopPropagation();
    const isRunning = room.runState === 'running';
    const verb: 'pause' | 'resume' | 'start' = isRunning ? 'pause' : room.runState === 'paused' ? 'resume' : 'start';
    // The server flips the run state synchronously (start/resume → running,
    // pause → paused), so it is reflected optimistically the instant the
    // button is clicked instead of waiting for the POST and the revalidation
    // round trip, which can lag when the server is busy running a turn.
    await this.action.run(room.id, verb);
  }
}
