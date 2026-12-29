/**
 * The marker that says the memories a wake stripped before 5.1 have been
 * repaired, `woken_memories_repaired_v1`, and the turn each repair waits for.
 *
 * The marker is cleared by whatever makes a repair due: a Replace restore whose
 * archive does not carry it (`lib/startup/repair-woken-memories.ts`), and a
 * wake (`rehydrateCharacter`), whose character the earlier pass left out. It is
 * set only by a repair that failed at nothing and that nothing overtook. So a
 * repair that is stopped, or fails, is made again by the next start.
 *
 * @module characters/woken-memory-marker
 */

import { logger } from '@/lib/logger';
import {
  deleteInstanceSettingSync,
  readInstanceSettingTextSync,
  writeInstanceSettingTextSync,
} from '@/lib/instance-settings/raw-sync';
import { createKeyedLock } from '@/lib/utils/keyed-lock';
import { processSingleton } from '@/lib/utils/process-singleton';

/** The setting's key in `instance_settings`. */
export const WOKEN_MEMORY_MARKER = 'woken_memories_repaired_v1';

const oneRepairAtATime = createKeyedLock('characters.wokenMemories');

/** How often the marker was cleared: a repair may not set it if it was cleared since. */
const marker = processSingleton('characters.wokenMemoryMarker', () => ({ cleared: 0 }));

/** Whether every memory a wake had stripped was repaired. */
export const isWokenMemoryRepairRecorded = (): boolean => readInstanceSettingTextSync(WOKEN_MEMORY_MARKER) === 'true';

/** A repair made due by {@link makeWokenMemoryRepairDue}. */
export interface DueWokenMemoryRepair {
  /** The marker was set, so the rest of the instance is done and this repair alone is owed. */
  wasRecorded: boolean;
  /** False when the database is not open. */
  cleared: boolean;
  /** Which clearing this was. */
  turn: number;
}

/**
 * Clear the marker.
 *
 * @throws when it cannot be read or deleted.
 */
export function makeWokenMemoryRepairDue(): DueWokenMemoryRepair {
  const wasRecorded = isWokenMemoryRepairRecorded();
  marker.cleared++;
  const cleared = deleteInstanceSettingSync(WOKEN_MEMORY_MARKER);
  logger.debug('The memories of woken characters are due a repair', { wasRecorded, cleared });
  return { wasRecorded, cleared, turn: marker.cleared };
}

/**
 * Make a repair once any that is running has finished, and set the marker when
 * it speaks for the whole instance. `due` is given for a repair of less than
 * that: it sets the marker only if the marker was set before it. Two wakes at
 * once leave it to the next start, which looks at every bundle again.
 *
 * `repair` answers null when there was nothing to do.
 */
export function runWokenMemoryRepair<T extends { failed: number }>(
  repair: () => Promise<T | null>,
  due?: DueWokenMemoryRepair,
): Promise<T | null> {
  return oneRepairAtATime('instance', async () => {
    const turn = due?.turn ?? marker.cleared;
    const result = await repair();
    if (!result) return null;
    const recorded = result.failed === 0 && marker.cleared === turn && (due?.wasRecorded ?? true);
    if (recorded) writeInstanceSettingTextSync(WOKEN_MEMORY_MARKER, 'true');
    logger.debug('A repair of woken memories ended', { ...result, recorded });
    return result;
  });
}
