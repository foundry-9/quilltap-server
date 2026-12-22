'use client';

import { useSyncExternalStore } from 'react';
// The poller and its state live in `lib/ui/startup/health-check.ts`, which the
// Angular app shares (5.0 port).
import { getHealthSnapshot, subscribeHealth, type HealthState } from '@/lib/ui/startup/health-check';

/**
 * Shared health-check hook. Fetches /api/health once on mount.
 * Only starts 5-second polling if a 409 (lock conflict or version block)
 * is detected, and stops polling once the problem resolves.
 */
export function useHealthCheck(): HealthState {
  return useSyncExternalStore(subscribeHealth, getHealthSnapshot, getHealthSnapshot);
}
