/**
 * The shared health check: one poller for every reader. Fetches `/api/health`
 * once when the first reader subscribes. A 409 (an instance-lock conflict, a
 * version block, or a missing or empty file of the instance) starts 5-second
 * polling, and so does a 503 from a server still starting; it stops once the
 * server is up or its start-up has failed.
 *
 * @module lib/ui/startup/health-check
 */

import type { InstanceLockConflict, StartupFileProblem } from '@/lib/startup/startup-stops.types'

export interface HealthState {
  lockConflict: InstanceLockConflict | null;
  versionBlock: VersionBlock | null;
  fileProblem: StartupFileProblem | null;
}

export interface VersionBlock {
  currentVersion: string;
  highestVersion: string;
}

// Module-level singleton so every component shares one poller
const NO_PROBLEM: HealthState = { lockConflict: null, versionBlock: null, fileProblem: null };
let state: HealthState = NO_PROBLEM;
const listeners = new Set<() => void>();
let pollingInterval: ReturnType<typeof setInterval> | null = null;
let initialCheckDone = false;

function notify() {
  for (const listener of listeners) listener();
}

function setState(next: HealthState) {
  state = next;
  notify();
}

export function getHealthSnapshot(): HealthState {
  return state;
}

export function subscribeHealth(listener: () => void): () => void {
  // A reader of its own, so one function subscribed twice is two readers.
  const reader = () => listener();
  listeners.add(reader);

  // Start the health check on first subscriber
  if (listeners.size === 1) {
    startChecking();
  }

  return () => {
    // Leaving twice counts once.
    if (listeners.delete(reader) && listeners.size === 0) {
      stopPolling();
      initialCheckDone = false;
    }
  };
}

/**
 * Whether a 503 is from a server that is on its way up: its own answer with a
 * start-up phase that may still change, or one that is not its own (a proxy's).
 * A running server that reports something degraded names no phase.
 */
async function isStillStarting(res: Response): Promise<boolean> {
  try {
    const { startupPhase } = (await res.json()) as { startupPhase?: string };
    return startupPhase !== undefined && startupPhase !== 'failed';
  } catch {
    return true;
  }
}

async function checkHealth() {
  try {
    const res = await fetch('/api/health');

    if (res.status === 409) {
      const data = await res.json();
      setState({
        lockConflict: data.lockConflict ?? null,
        versionBlock: data.versionBlock ?? null,
        fileProblem: data.fileProblem ?? null,
      });
      // Problem detected — ensure we're polling to detect resolution
      ensurePolling();
    } else if (res.status === 503 && (await isStillStarting(res))) {
      // After an unlock the page is there before start-up has run, and it may
      // still stop for good: ask on until it is settled.
      setState(NO_PROBLEM);
      ensurePolling();
    } else {
      const hadProblem = state.lockConflict || state.versionBlock || state.fileProblem;
      setState(NO_PROBLEM);
      // No problem — stop polling (the initial check is enough)
      if (!hadProblem) {
        stopPolling();
      }
      // If we just resolved a problem, keep polling one more cycle
      // to confirm, then the next clean check will stop it
    }
  } catch {
    // Server not responding — don't change state
  }
}

function startChecking() {
  if (!initialCheckDone) {
    initialCheckDone = true;
    checkHealth();
  }
}

function ensurePolling() {
  // The last reader may have left while the request was out.
  if (!pollingInterval && listeners.size > 0) {
    pollingInterval = setInterval(checkHealth, 5000);
  }
}

function stopPolling() {
  if (pollingInterval) {
    clearInterval(pollingInterval);
    pollingInterval = null;
  }
}
