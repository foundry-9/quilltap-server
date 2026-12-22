import { DestroyRef, inject, signal, type Signal } from '@angular/core';

import { getHealthSnapshot, subscribeHealth, type HealthState } from '@/lib/ui/startup/health-check';

export type { HealthState, VersionBlock } from '@/lib/ui/startup/health-check';

/**
 * What `/api/health` says stopped start-up, if anything: the port of
 * `useHealthCheck` (`hooks/useHealthCheck.ts`). The poller is
 * `lib/ui/startup/health-check.ts`, shared with React: one for every reader,
 * asking once and polling only while a problem stands.
 *
 * Call it in an injection context; the subscription goes with the injector.
 */
export function injectHealth(): Signal<HealthState> {
  const state = signal(getHealthSnapshot());
  const unsubscribe = subscribeHealth(() => state.set(getHealthSnapshot()));
  inject(DestroyRef).onDestroy(unsubscribe);
  return state.asReadonly();
}
