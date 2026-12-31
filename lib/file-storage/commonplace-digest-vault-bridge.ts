/**
 * Commonplace Digest Vault Bridge
 *
 * Mirrors a character's hot memory digests into their own vault after a
 * consolidation run (memory-consolidation-and-tiers.md §C6): one file per
 * subject bucket, `Commonplace/<Subject Name>.md` and `Commonplace/Self.md`,
 * rewritten whole each time. The folder is separate from the hand-written
 * `Others/` folder, so no user prose is ever touched. The extractor reads the
 * files back as canon (`cheap-llm-tasks/canon.ts`). Which file is a subject's
 * is `locateCommonplaceFile`'s answer: another subject's file is never written
 * over or removed, whatever the two are called. A file whose subject has no
 * character row any more is nobody's, and is written over.
 *
 * Parent-only. The mirror describes committed digests, so it is written after
 * they are committed — by `lib/memory/commonplace-mirror.ts`, from the parent's
 * side of a consolidation job or an in-process run — never from the forked job
 * child (bug 208). Called in
 * the child, it writes nothing and reports `skippedReason: 'job-child'`.
 *
 * Archived characters are tombstones: their vault stays live and writable, so
 * this bridge checks `findByIdRaw(...).archivedAt` and skips them — it never
 * resolves or creates a vault for an archived character.
 *
 * @module file-storage/commonplace-digest-vault-bridge
 */

import { storeTakesWrites } from '@/lib/mount-index/store-write-guard';
import { logger } from '@/lib/logger';
import { refreshMemoryTimeZone } from '@/lib/memory/time/calendar-refresh';
import { getRepositories } from '@/lib/repositories/factory';
import { getCharacterVaultStore } from './character-vault-bridge';
import { ensureFolderPath } from '@/lib/mount-index/folder-paths';
import {
  deleteDatabaseDocumentIfExists,
  readDatabaseDocumentIfExists,
  writeDatabaseDocument,
} from '@/lib/mount-index/database-store';
import {
  COMMONPLACE_FOLDER,
  locateCommonplaceFile,
  renderCommonplaceFile,
  type CommonplaceDigestEntry,
} from '@/lib/memory/commonplace-file';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { isJobChild } from '@/lib/process/runtime';
import { createKeyedLock } from '@/lib/utils/keyed-lock';
import { getErrorMessage } from '@/lib/error-utils';

const CONTEXT = 'file-storage.commonplace-digest-vault-bridge';

/** One round at a time per vault: two subjects of one name must not both find its path free. */
const oneRoundPerVault = createKeyedLock('commonplace-mirror.vault');

/** One subject bucket's mirror. */
export interface CommonplaceMirrorFile {
  /** The subject's character id; the holder's own id when `isSelf`. */
  subjectCharacterId: string;
  subjectName: string;
  isSelf: boolean;
  /** Every hot digest in the bucket after the run (the bridge orders and trims). */
  digests: CommonplaceDigestEntry[];
}

export interface WriteCommonplaceDigestsInput {
  holderCharacterId: string;
  files: CommonplaceMirrorFile[];
  /** ISO timestamp stamped into each file's frontmatter. */
  updatedAt: string;
}

export interface WriteCommonplaceDigestsResult {
  written: number;
  unchanged: number;
  /** Files removed because their bucket no longer holds a hot digest. */
  removed?: number;
  skipped: number;
  /**
   * Files that could not be read, written or removed. A holder or a vault that
   * could not be read counts here too, and never as a `skippedReason`.
   */
  failed?: number;
  /** Why the whole mirror was skipped, when it was. */
  skippedReason?: 'archived' | 'missing-character' | 'no-vault' | 'job-child' | 'vault-shut';
}

/**
 * Write (or rewrite) the holder's Commonplace mirror files. Best-effort per
 * file; never throws to the caller — the digests themselves are the record,
 * the mirror is a convenience the next run rewrites anyway.
 */
export async function writeCommonplaceDigestsToVault(
  input: WriteCommonplaceDigestsInput
): Promise<WriteCommonplaceDigestsResult> {
  const result: WriteCommonplaceDigestsResult = { written: 0, unchanged: 0, skipped: 0 };

  if (isJobChild()) {
    logger.warn('Commonplace mirror refused in the job child; the parent writes it after commit', {
      context: CONTEXT,
      characterId: input.holderCharacterId,
    });
    return { ...result, skipped: input.files.length, skippedReason: 'job-child' };
  }

  try {
    // Strict: a holder or a vault that could not be read is not one that is not
    // there. Tombstone guard on the raw row: the overlay read is for live characters.
    const { raw, target } = await withStrictRepositoryFailures(async () => {
      const row = await getRepositories().characters.findByIdRaw(input.holderCharacterId);
      return { raw: row, target: row && !row.archivedAt ? await getCharacterVaultStore(input.holderCharacterId) : null };
    });
    if (!raw) {
      logger.debug('Skipping Commonplace mirror: holder not found', {
        context: CONTEXT,
        characterId: input.holderCharacterId,
      });
      return { ...result, skipped: input.files.length, skippedReason: 'missing-character' };
    }
    if (raw.archivedAt) {
      logger.debug('Skipping Commonplace mirror for archived character', {
        context: CONTEXT,
        characterId: input.holderCharacterId,
      });
      return { ...result, skipped: input.files.length, skippedReason: 'archived' };
    }

    if (!target) {
      logger.debug('Skipping Commonplace mirror: holder has no character vault', {
        context: CONTEXT,
        characterId: input.holderCharacterId,
      });
      return { ...result, skipped: input.files.length, skippedReason: 'no-vault' };
    }

    if (!(await storeTakesWrites(target.mountPointId, 'commonplace-digest-vault-bridge'))) {
      logger.debug('Skipping Commonplace mirror: the vault takes no write', { context: CONTEXT, characterId: input.holderCharacterId });
      return { ...result, skipped: input.files.length, skippedReason: 'vault-shut' };
    }

    await oneRoundPerVault(target.mountPointId, () => mirrorFiles(input, target.mountPointId, result));
  } catch (error) {
    result.failed = (result.failed ?? 0) + 1;
    logger.warn('Commonplace mirror failed', {
      context: CONTEXT,
      characterId: input.holderCharacterId,
      error: getErrorMessage(error),
    });
  }

  logger.debug('Commonplace mirror complete', {
    context: CONTEXT,
    characterId: input.holderCharacterId,
    ...result,
  });
  return result;
}

/**
 * Whether a file's subject has no character row left. An archived one has.
 *
 * @throws when the characters cannot be read: unknown is not gone.
 */
async function subjectIsGone(subjectId: string): Promise<boolean> {
  const existing = await getRepositories().characters.findExistingIds([subjectId]);
  if (existing === null) throw new Error('Could not check whether the subject of a Commonplace file still exists');
  const gone = !existing.has(subjectId);
  logger.debug('Checked the subject of a Commonplace file in the way', { context: CONTEXT, subjectId, gone });
  return gone;
}

/** Remove the files of the emptied buckets and write the others', counting into `result`. */
async function mirrorFiles(
  input: WriteCommonplaceDigestsInput,
  mountPointId: string,
  result: WriteCommonplaceDigestsResult,
): Promise<void> {
  const locate = (file: CommonplaceMirrorFile, isGone?: (subjectId: string) => Promise<boolean>) =>
    locateCommonplaceFile(
      file.isSelf ? 'self' : { id: file.subjectCharacterId, name: file.subjectName },
      // Strict: a file that could not be read is not a free path, nor one that is gone.
      (path) => withStrictRepositoryFailures(() => readDatabaseDocumentIfExists(mountPointId, path)),
      isGone,
    );
  const noteFailure = (message: string, file: CommonplaceMirrorFile, error: unknown): void => {
    result.skipped++;
    result.failed = (result.failed ?? 0) + 1;
    logger.warn(message, {
      context: CONTEXT,
      characterId: input.holderCharacterId,
      subjectId: file.subjectCharacterId,
      error: getErrorMessage(error),
    });
  };

  const toWrite = input.files.filter((f) => f.digests.length > 0);
  if (toWrite.length > 0) {
    await ensureFolderPath(mountPointId, COMMONPLACE_FOLDER);
  }

  // A bucket with no hot digest left (its last one was deleted) has no
  // canon to state: remove its file rather than leave it presenting the
  // deleted digests as established fact.
  for (const file of input.files) {
    if (file.digests.length > 0) continue;
    try {
      const { own } = await locate(file);
      if (own) {
        // It was there a moment ago: false is a link that could not be read.
        if (!(await deleteDatabaseDocumentIfExists(mountPointId, own.path))) throw new Error('The file was found and could not be removed');
        result.removed = (result.removed ?? 0) + 1;
        logger.debug('Removed Commonplace mirror for an emptied bucket', {
          context: CONTEXT,
          characterId: input.holderCharacterId,
          path: own.path,
        });
      } else {
        result.skipped++;
      }
    } catch (error) {
      noteFailure('Failed to remove an emptied Commonplace mirror', file, error);
    }
  }

  // Episode dates print on the memory calendar (#187).
  const timeZone = toWrite.length > 0 ? await refreshMemoryTimeZone() : undefined;
  for (const file of toWrite) {
    try {
      const rendered = renderCommonplaceFile({
        subjectCharacterId: file.subjectCharacterId,
        subjectName: file.subjectName,
        isSelf: file.isSelf,
        digests: file.digests,
        updatedAt: input.updatedAt,
        timeZone,
      });
      const { own, writeTo } = await locate(file, subjectIsGone);
      if (own && stripUpdatedAt(own.content) === stripUpdatedAt(rendered.content)) {
        result.unchanged++;
        continue;
      }
      if (writeTo === null) throw new Error('Every path its name allows holds the file of another subject');
      await writeDatabaseDocument(mountPointId, writeTo, rendered.content);
      result.written++;
      logger.debug('Wrote Commonplace digest mirror', {
        context: CONTEXT,
        characterId: input.holderCharacterId,
        path: writeTo,
        entriesWritten: rendered.entriesWritten,
        entriesDropped: rendered.entriesDropped,
      });
    } catch (error) {
      noteFailure('Failed to write a Commonplace digest mirror', file, error);
    }
  }
}

/**
 * Compare files ignoring the `updatedAt` stamp, so a bucket whose digests did
 * not change is not rewritten (and its vault document not re-embedded) merely
 * because the clock moved.
 */
function stripUpdatedAt(content: string): string {
  return content.replace(/^updatedAt: .*$/m, '');
}
