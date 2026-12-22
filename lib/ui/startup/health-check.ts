/**
 * The shared health check: one poller for every reader. Fetches `/api/health`
 * once when the first reader subscribes; only a 409 (an instance-lock
 * conflict or a version block) starts 5-second polling, which stops once the
 * problem resolves.
 *
 * Shared by React's `useHealthCheck` (`hooks/useHealthCheck.ts`, through
 * `useSyncExternalStore`) and the Angular app's start-up gates (5.0 port).
 *
 * @module lib/ui/startup/health-check
 */

import type { InstanceLockConflict } from '@/lib/startup/startup-stops.types'

export interface HealthState {
  lockConflict: InstanceLockConflict | null;
  versionBlock: VersionBlock | null;
}

export interface VersionBlock {
  currentVersion: string;
  highestVersion: string;
}

// Module-level singleton so every component shares one poller
let state: HealthState = { lockConflict: null, versionBlock: null };
let listeners = new Set<() => void>();
let pollingInterval: ReturnType<typeof setInterval> | null = null;
let subscriberCount = 0;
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
  listeners.add(listener);
  subscriberCount++;

  // Start the health check on first subscriber
  if (subscriberCount === 1) {
    startChecking();
  }

  return () => {
    listeners.delete(listener);
    subscriberCount--;
    if (subscriberCount === 0) {
      stopPolling();
      initialCheckDone = false;
    }
  };
}

async function checkHealth() {
  try {
    const res = await fetch('/api/health');

    if (res.status === 409) {
      const data = await res.json();
      setState({
        lockConflict: data.lockConflict ?? null,
        versionBlock: data.versionBlock ?? null,
      });
      // Problem detected — ensure we're polling to detect resolution
      ensurePolling();
    } else {
      const hadProblem = state.lockConflict || state.versionBlock;
      setState({ lockConflict: null, versionBlock: null });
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
  if (!pollingInterval) {
    pollingInterval = setInterval(checkHealth, 5000);
  }
}

function stopPolling() {
  if (pollingInterval) {
    clearInterval(pollingInterval);
    pollingInterval = null;
  }
}
