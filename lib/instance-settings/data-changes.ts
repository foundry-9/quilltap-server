/**
 * How often this process has seen the whole instance's data change: a restore
 * or Delete All Data (`applyStateFacts`, `state-facts.ts`, its one writer).
 *
 * A one-time pass that read the old data may not record the new as done. It asks
 * {@link dataChangeCheck} when it begins, and records itself only if that still
 * answers true at the end.
 *
 * @module instance-settings/data-changes
 */

import { processSingleton } from '@/lib/utils/process-singleton';

const changes = processSingleton('instanceSettings.dataChanges', () => ({ count: 0 }));

/** The data is another from here on. */
export function noteDataChange(): void {
  changes.count++;
}

/** Whether the data is still what it was when this was called. */
export function dataChangeCheck(): () => boolean {
  const begun = changes.count;
  return () => changes.count === begun;
}
