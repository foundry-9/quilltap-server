'use client';

/**
 * Startup Progress Loading Screen
 *
 * Polls `/api/v1/system/startup-status` every second and renders what the
 * server is currently working on — pretty phase, current label, recent
 * events, and any sub-progress tiers (e.g. "3/4 projects, 224/459 files").
 *
 * This screen stays up — driven by `useStartupPhase` in the app layout — until
 * the post-startup background backfills (vault backfill + mount scan) settle,
 * not merely until the server reports `complete`. The server reaches `complete`
 * and starts serving before those finish, and server-rendered pages read empty
 * data in that window. The gate owner (app-layout) releases and refreshes stale
 * data; this component is purely presentational.
 */

import { useState } from 'react';
import { useQuery, type Query } from '@tanstack/react-query';

// The status's shape, the poll's pace, the gate's stop rule and the phase
// words live in `lib/ui/startup/startup-status.ts`, which the Angular app
// shares (5.0 port).
import {
  POLL_INTERVAL_MS,
  STARTUP_STATUS_URL,
  formatTier,
  gateInterval,
  startupHeadline,
  startupIsSettling,
  type StartupStatus,
} from '@/lib/ui/startup/startup-status';

import { formatRelativeAge } from '@/lib/format-time';
import { ApiFetchError, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { useNow } from '@/hooks/useNow';

/**
 * The one read of the startup status: the gate and the screen are two
 * observers of it, so they share each poll. Each says how often it wants one;
 * a failed poll is not retried early — the next tick is the retry.
 */
function useStartupStatusQuery(refetchInterval: number | false | ((query: Query<StartupStatus>) => number | false)) {
  return useQuery({
    queryKey: queryKeys.system.startupStatus,
    queryFn: ({ signal }) =>
      apiFetch<StartupStatus>(STARTUP_STATUS_URL, { signal, cache: 'no-store' }),
    refetchInterval,
    // Startup goes on whether or not the window is in front.
    refetchIntervalInBackground: true,
    retry: false,
  });
}

export interface StartupGateState {
  /** The server's current coarse startup phase, or null before the first poll. */
  phase: string | null;
  /**
   * Whether the post-startup background backfills (vault backfill + mount
   * scan) have settled. The gate holds the progress screen until this is true,
   * because the server reaches `complete` and starts serving *before* those
   * finish — and server-rendered pages read empty data in that window.
   */
  settled: boolean;
  /**
   * True if we ever observed an unsettled, non-failed poll — i.e. the gate
   * actually had to hold. The layout uses this to decide whether a post-settle
   * reload is needed (the page underneath was server-rendered with mid-settle
   * empty data). Steady-state boots never set this, so they never reload.
   */
  everSettling: boolean;
}

/**
 * Hook: returns the server's startup gate state. Polling continues through the
 * `complete` phase and stops only once the background backfills have settled
 * (or the server has `failed`).
 *
 * Used by the app layout to decide whether to show the StartupProgress screen
 * or the real app — independently of whatever session.status says, since the
 * session endpoint can return 200 well before the server's subsystem work
 * (reconcile, vault backfill, mount-index rescan) actually finishes.
 */
export function useStartupPhase(): StartupGateState {
  const { data } = useStartupStatusQuery(gateInterval);
  const settled = data?.backgroundSettled === true;
  const settling = startupIsSettling(data);
  // Sticky: once a poll has seen the gate hold, it stays seen.
  const [everSettling, setEverSettling] = useState(false);
  if (settling && !everSettling) setEverSettling(true);

  return { phase: data?.phase ?? null, settled, everSettling: everSettling || settling };
}

export function StartupProgress() {
  // The event ages used to advance only as a side effect of the 1 s status
  // poll landing. The shared clock makes them tick on their own, so a stalled
  // step visibly stalls instead of looking freshly finished.
  const nowMs = useNow(1_000);
  // Keep polling for display while the screen is up. The gate owner
  // (app-layout) decides when to release and refreshes stale data; this
  // component is purely presentational.
  const { data, error } = useStartupStatusQuery(POLL_INTERVAL_MS);
  const status = data ?? null;
  const fetchError = error
    ? error instanceof ApiFetchError
      ? `status endpoint returned ${error.status}`
      : error.message
    : null;

  const phase = status?.phase ?? 'pending';
  const isErrored = phase === 'failed';
  // The server reaches `complete` before the background backfills settle;
  // that window has a headline of its own (`startupHeadline`).
  const headline = startupHeadline(status);
  const currentLabel = status?.currentLabel ?? null;
  const subProgress = status?.currentSubProgress;
  const events = status?.recentEvents ?? [];

  return (
    <div className="qt-pretheme-bg flex h-screen items-center justify-center p-6">
      <div className="qt-card qt-pretheme-card flex w-full max-w-xl flex-col gap-4 p-8">
        <div className="flex flex-col gap-1">
          <div className="qt-text-secondary text-xs uppercase tracking-wide">
            Quilltap is starting up
          </div>
          <h1 className={`text-2xl ${isErrored ? 'qt-text-danger' : 'qt-text-primary'}`}>
            {headline}
          </h1>
          {currentLabel && !isErrored && (
            <div className="qt-text-secondary text-base">
              {currentLabel}
            </div>
          )}
          {status?.errorMessage && (
            <div className="qt-text-danger mt-2 text-sm">
              {status.errorMessage}
            </div>
          )}
        </div>

        {subProgress && subProgress.length > 0 && (
          <div className="flex flex-col gap-1 text-sm qt-text-secondary">
            {subProgress.map((tier, i) => (
              <div key={i} className={i === 0 ? '' : 'pl-4'}>
                {formatTier(tier)}
              </div>
            ))}
          </div>
        )}

        {events.length > 0 && (
          <div className="mt-2 border-t qt-border-default pt-3">
            <div className="qt-text-secondary mb-2 text-xs uppercase tracking-wide">
              Recently
            </div>
            <ul className="flex flex-col gap-1 text-sm">
              {events.slice(-5).reverse().map((event, i) => (
                <li
                  key={`${event.ts}-${i}`}
                  className={
                    event.level === 'error'
                      ? 'qt-text-danger'
                      : event.level === 'warn'
                        ? 'qt-text-warning'
                        : 'qt-text-secondary'
                  }
                >
                  <span className="qt-text-secondary mr-2 tabular-nums">
                    {formatRelativeAge(event.ts, nowMs)}
                  </span>
                  {event.prettyLabel}
                  {event.detail && (
                    <span className="qt-text-secondary"> — {event.detail}</span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        {fetchError && !status && (
          <div className="qt-text-secondary animate-pulse text-sm">
            Loading…
          </div>
        )}
      </div>
    </div>
  );
}
