/**
 * The start-up status the progress screen and the start-up gate read from
 * `GET /api/v1/system/startup-status`: its shape, how often it is polled,
 * when the gate stops polling, and the words for each phase. Shared by React's
 * `StartupProgress` (`components/loading/StartupProgress.tsx`) and the Angular
 * app's start-up gate (5.0 port).
 *
 * @module lib/ui/startup/startup-status
 */

import type { Query } from '@tanstack/query-core'

/** The one address of the start-up status read. */
export const STARTUP_STATUS_URL = '/api/v1/system/startup-status'

export type ProgressTier = { current: number; total: number; unit: string };

export interface StartupEvent {
  ts: number;
  phase: string;
  rawLabel: string;
  prettyLabel: string;
  detail?: string;
  level: 'info' | 'warn' | 'error';
  progress?: ProgressTier[];
}

export interface StartupStatus {
  phase: string;
  isReady: boolean;
  backgroundSettled: boolean;
  isLockedMode: boolean;
  startedAt: number;
  readyAt: number | null;
  errorMessage: string | null;
  currentLabel: string | null;
  currentRawLabel: string | null;
  currentSubProgress: ProgressTier[] | null;
  recentEvents: StartupEvent[];
}

export const POLL_INTERVAL_MS = 1000;

/** Stop once the app is displayable: the backfills have settled, or startup failed. */
export function gateInterval(query: Query<StartupStatus>): number | false {
  const data = query.state.data;
  if (data && (data.backgroundSettled === true || data.phase === 'failed')) return false;
  return POLL_INTERVAL_MS;
}

const PHASE_HEADLINE: Record<string, string> = {
  pending: 'Just getting our bearings',
  locked: 'Awaiting your passphrase',
  migrations: 'Bringing the records up to date',
  seeding: 'Setting out the initial furnishings',
  'plugin-updates': 'Polishing the plugin brass',
  plugins: 'Mustering the plugins',
  'file-storage': 'Reconciling the file ledger',
  complete: 'At your service',
  failed: 'Something has gone amiss',
};

export function phaseHeadline(phase: string): string {
  return PHASE_HEADLINE[phase] ?? 'Working on something';
}

export function formatTier(t: ProgressTier): string {
  return t.total > 0 ? `${t.current}/${t.total} ${t.unit}` : `${t.current} ${t.unit}`;
}

/** Whether the gate is holding: a poll has answered, unsettled and not failed. */
export function startupIsSettling(data: StartupStatus | undefined): boolean {
  return !!data && data.backgroundSettled !== true && data.phase !== 'failed'
}

/**
 * The screen's headline. The server reaches `complete` before the background
 * backfills settle; that window has a headline of its own rather than
 * "At your service".
 */
export function startupHeadline(status: StartupStatus | null): string {
  const phase = status?.phase ?? 'pending'
  if (phase === 'failed') return phaseHeadline('failed')
  if (phase === 'complete' && status?.backgroundSettled === false) return 'Settling everything into place'
  return phaseHeadline(phase)
}
