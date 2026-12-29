/**
 * Memories a wake once stripped, put right once per instance.
 *
 * Until 5.1 a character woken from its archive got its memories back without
 * their chat, project and subject, and dated by the wake. The archive bundle
 * stays on disk after a wake and still holds the right values:
 * `repairWokenMemories` (`lib/characters/archive-service.ts`) copies them back.
 *
 * Gated by a flag in `instance_settings`, because every bundle on disk has to be
 * decrypted to know whose it is. A Replace restore can bring stripped memories
 * and their bundle back, so unless the archive carries the flag the restore
 * clears it ({@link requireWokenMemoryRepair}) and starts the pass once
 * everything is written ({@link repairWokenMemoriesAfterRestore}). Import as New
 * Data gives every row a new id, which no bundle knows, so there is nothing to
 * repair from. A character woken after the pass is seen to by the wake itself,
 * which clears the flag until its own repair has succeeded
 * (`lib/characters/woken-memory-marker.ts`).
 *
 * @module startup/repair-woken-memories
 */

import { createServiceLogger } from '@/lib/logging/create-logger';
import { repairWokenMemories, type WokenMemoryRepairResult } from '@/lib/characters/archive-service';
import {
  isWokenMemoryRepairRecorded,
  makeWokenMemoryRepairDue,
  runWokenMemoryRepair,
  WOKEN_MEMORY_MARKER,
} from '@/lib/characters/woken-memory-marker';
import type { RawInstanceSettingRow } from '@/lib/instance-settings/raw-sync';
import { runDetached } from '@/lib/process/stoppable-runs';

const logger = createServiceLogger('Startup:WokenMemories');

/**
 * After a Replace restore: the flag speaks for the memories the instance had.
 * Unless the archive says that its own were done, clears it, so the pass is due
 * again. Answers whether it was cleared: where it was not set, the pass has yet
 * to be recorded, and the next start runs it.
 *
 * @throws when the flag cannot be deleted.
 */
export function requireWokenMemoryRepair(archivedSettings: readonly RawInstanceSettingRow[]): boolean {
  if (archivedSettings.some((row) => row.key === WOKEN_MEMORY_MARKER && row.value === 'true')) {
    logger.debug('The restored memories were already repaired where they came from');
    return false;
  }
  return makeWokenMemoryRepairDue().cleared;
}

/** Start the pass a restore made due, behind its answer. A failure leaves the flag unset, so the next start tries again. */
export function repairWokenMemoriesAfterRestore(): void {
  runDetached('woken-memories-after-restore', () => repairWokenMemoriesOnce());
}

/**
 * The pass, after any pass already running has finished. Null when it was done
 * before. A bundle that is gone or damaged never comes right, so it does not
 * keep the pass from being recorded; one that failed for another reason does.
 *
 * @throws when the flag or the folder of bundles cannot be read.
 */
export function repairWokenMemoriesOnce(): Promise<WokenMemoryRepairResult | null> {
  return runWokenMemoryRepair(async () => {
    if (isWokenMemoryRepairRecorded()) {
      logger.debug('The memories of woken characters were already repaired');
      return null;
    }
    const result = await repairWokenMemories();
    logger.info('Looked for memories that a wake had stripped', { ...result });
    return result;
  });
}
