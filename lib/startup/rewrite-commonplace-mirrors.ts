/**
 * Commonplace mirror rewrite (once per instance)
 *
 * From 4.13 to 4.20 a maintenance job's digests were saved, but the vault
 * files that mirror them (`Commonplace/<Subject>.md`, `Commonplace/Self.md`)
 * were not written: the commit hook looked for the digests among the job's
 * buffered writes, and they no longer travelled there. Those files are missing
 * or out of date, and memory extraction reads them as what is already known.
 * Maintenance now refreshes each bucket it touches; this rewrites every bucket
 * once, for the ones no later run would touch.
 *
 * It is due a second time from 5.1 (`_v2`; 5.0 recorded `_v1`, which nothing
 * reads now). An import or a restore as new data before 5.1 gave characters new
 * ids and left the old ones in these files, and a file is now read only for the
 * character it names. The pass writes over a file that names nobody here, and
 * gives two characters of one name, who shared a file, one each.
 *
 * Gated by a flag in `instance_settings`. An instance with no digests costs one
 * query and is recorded as done. A file that already matches is not written,
 * so a repeated pass changes nothing. A restore whose archive does not carry
 * the flag clears it ({@link requireCommonplaceMirrorRewrite}) and, once it has
 * written everything, starts the pass again
 * ({@link rewriteCommonplaceMirrorsAfterRestore}). Passes run one at a time.
 *
 * Every start, and each pass a restore starts, first writes the files that are
 * owed since a digest changed (`lib/memory/commonplace-owed.ts`), whatever the
 * flag says.
 *
 * @module startup/rewrite-commonplace-mirrors
 */

import { createServiceLogger } from '@/lib/logging/create-logger';
import { getRepositories } from '@/lib/repositories/factory';
import {
  deleteInstanceSettingSync,
  readInstanceSettingTextSync,
  writeInstanceSettingTextSync,
  type RawInstanceSettingRow,
} from '@/lib/instance-settings/raw-sync';
import { rewriteCommonplaceMirror } from '@/lib/memory/commonplace-mirror';
import { COMMONPLACE_FILES_OWED, owedCommonplaceFiles } from '@/lib/memory/commonplace-owed';
import { runDetached, throwIfRunStopped } from '@/lib/process/stoppable-runs';
import { createKeyedLock } from '@/lib/utils/keyed-lock';
import { processSingleton } from '@/lib/utils/process-singleton';

const logger = createServiceLogger('Startup:CommonplaceMirrors');

const FLAG_KEY = 'commonplace_mirrors_rewritten_v2';

const onePassAtATime = createKeyedLock('startup.commonplaceMirrors');

/** How often a restore has cleared the flag: a pass that began before the last one may not set it. */
const restores = processSingleton('startup.commonplaceMirrorRestores', () => ({ cleared: 0 }));

export interface CommonplaceMirrorRewriteResult {
  alreadyDone: boolean;
  holders: number;
  written: number;
  failed: number;
}

/**
 * After a restore: the flag speaks for the vault files the instance had, not
 * for the ones the archive just brought. Unless the archive says its own were
 * already rewritten and none was owed, clear it, so the pass is due again.
 * Answers whether it was cleared.
 *
 * @throws when the flag cannot be deleted.
 */
export function requireCommonplaceMirrorRewrite(archivedSettings: readonly RawInstanceSettingRow[]): boolean {
  // A restore as new data does not take the list, so the pass has to do for it.
  const owed = archivedSettings.some((row) => row.key === COMMONPLACE_FILES_OWED && row.value !== '[]');
  if (!owed && archivedSettings.some((row) => row.key === FLAG_KEY && row.value === 'true')) {
    logger.debug('The restored Commonplace mirrors were already rewritten where they came from');
    return false;
  }
  restores.cleared++;
  const cleared = deleteInstanceSettingSync(FLAG_KEY);
  logger.debug('Commonplace mirrors are due a rewrite after a restore', { cleared });
  return cleared;
}

/**
 * Start the pass a restore made due, once the restore has written everything.
 * Not awaited: the restore's answer does not wait for it. A failure is logged
 * and leaves the flag unset, so the next start tries again. Parent-only, as
 * the restore is: it runs in the server's own request.
 */
export function rewriteCommonplaceMirrorsAfterRestore(): void {
  logger.debug('Starting the Commonplace mirror rewrite after a restore');
  runDetached('commonplace-mirrors-after-restore', () => rewriteCommonplaceMirrorsOnce());
}

/**
 * The owed files and then the pass, after any pass already running has finished.
 *
 * @throws when the list, the flag or the digests cannot be read; nothing is recorded, so the next start tries again.
 */
export function rewriteCommonplaceMirrorsOnce(): Promise<CommonplaceMirrorRewriteResult> {
  return onePassAtATime('instance', async () => {
    await writeOwedFiles();
    return runPass();
  });
}

/** What could not be written stays on the list, for the next start. */
async function writeOwedFiles(): Promise<void> {
  const owed = owedCommonplaceFiles();
  if (owed.size === 0) return;
  const result = { holders: owed.size, written: 0, failed: 0 };
  for (const [holderId, subjects] of owed) {
    throwIfRunStopped();
    const { written, failed } = await rewriteCommonplaceMirror(holderId, subjects);
    result.written += written;
    result.failed += failed;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  logger.info('Wrote the Commonplace files that were owed', result);
}

async function runPass(): Promise<CommonplaceMirrorRewriteResult> {
  const clearedBefore = restores.cleared;
  const result: CommonplaceMirrorRewriteResult = { alreadyDone: false, holders: 0, written: 0, failed: 0 };
  if (readInstanceSettingTextSync(FLAG_KEY) === 'true') {
    logger.debug('Commonplace mirrors were already rewritten; nothing to do');
    return { ...result, alreadyDone: true };
  }

  const subjectsByHolder = new Map<string, string[]>();
  for (const bucket of await getRepositories().memories.findDigestBuckets()) {
    const subjects = subjectsByHolder.get(bucket.characterId);
    if (subjects) subjects.push(bucket.aboutCharacterId);
    else subjectsByHolder.set(bucket.characterId, [bucket.aboutCharacterId]);
  }

  const updatedAt = new Date().toISOString();
  for (const [holderId, subjects] of subjectsByHolder) {
    throwIfRunStopped();
    const { written, failed } = await rewriteCommonplaceMirror(holderId, subjects, updatedAt);
    result.holders++;
    result.written += written;
    result.failed += failed;
    // The server is answering requests by now; the vault writes are synchronous.
    await new Promise<void>((resolve) => setImmediate(resolve));
  }

  // A file that could not be written leaves the flag unset: the next start
  // tries again. So does a restore that landed meanwhile: its files are not
  // the ones this pass read for, and it starts a pass of its own.
  if (restores.cleared !== clearedBefore) {
    logger.debug('A restore landed during the Commonplace mirror rewrite; not recorded as done');
  } else if (result.failed === 0) {
    writeInstanceSettingTextSync(FLAG_KEY, 'true');
  }
  logger.info('Commonplace mirrors rewritten from the saved digests', { ...result });
  return result;
}
