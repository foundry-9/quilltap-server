/**
 * Commonplace Digest Vault Bridge
 *
 * Mirrors a character's hot memory digests into their own vault after a
 * consolidation run (memory-consolidation-and-tiers.md §C6): one file per
 * subject bucket, `Commonplace/<Subject Name>.md` and `Commonplace/Self.md`,
 * rewritten whole each time. The folder is separate from the hand-written
 * `Others/` folder, so no user prose is ever touched. The extractor reads the
 * files back as canon (`cheap-llm-tasks/canon.ts`).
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
  commonplacePathFor,
  renderCommonplaceFile,
  type CommonplaceDigestEntry,
} from '@/lib/memory/commonplace-file';
import { isJobChild } from '@/lib/process/runtime';
import { getErrorMessage } from '@/lib/error-utils';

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
  /** Of the skipped, files a write or a removal failed on. */
  failed?: number;
  /** Why the whole mirror was skipped, when it was. */
  skippedReason?: 'archived' | 'missing-character' | 'no-vault' | 'job-child';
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
  const context = 'file-storage.commonplace-digest-vault-bridge';

  if (isJobChild()) {
    logger.warn('Commonplace mirror refused in the job child; the parent writes it after commit', {
      context,
      characterId: input.holderCharacterId,
    });
    return { ...result, skipped: input.files.length, skippedReason: 'job-child' };
  }

  try {
    // Tombstone guard, on the raw row: the overlay read is for live characters.
    const raw = await getRepositories().characters.findByIdRaw(input.holderCharacterId);
    if (!raw) {
      logger.debug('Skipping Commonplace mirror: holder not found', {
        context,
        characterId: input.holderCharacterId,
      });
      return { ...result, skipped: input.files.length, skippedReason: 'missing-character' };
    }
    if (raw.archivedAt) {
      logger.debug('Skipping Commonplace mirror for archived character', {
        context,
        characterId: input.holderCharacterId,
      });
      return { ...result, skipped: input.files.length, skippedReason: 'archived' };
    }

    const target = await getCharacterVaultStore(input.holderCharacterId);
    if (!target) {
      logger.debug('Skipping Commonplace mirror: holder has no character vault', {
        context,
        characterId: input.holderCharacterId,
      });
      return { ...result, skipped: input.files.length, skippedReason: 'no-vault' };
    }

    const toWrite = input.files.filter((f) => f.digests.length > 0);
    if (toWrite.length > 0) {
      await ensureFolderPath(target.mountPointId, COMMONPLACE_FOLDER);
    }

    // A bucket with no hot digest left (its last one was deleted) has no
    // canon to state: remove its file rather than leave it presenting the
    // deleted digests as established fact.
    for (const file of input.files) {
      if (file.digests.length > 0) continue;
      const path = commonplacePathFor(
        file.isSelf ? 'self' : { id: file.subjectCharacterId, name: file.subjectName }
      );
      try {
        if (await deleteDatabaseDocumentIfExists(target.mountPointId, path)) {
          result.removed = (result.removed ?? 0) + 1;
          logger.debug('Removed Commonplace mirror for an emptied bucket', {
            context,
            characterId: input.holderCharacterId,
            path,
          });
        } else {
          result.skipped++;
        }
      } catch (error) {
        result.skipped++;
        result.failed = (result.failed ?? 0) + 1;
        logger.warn('Failed to remove an emptied Commonplace mirror', {
          context,
          characterId: input.holderCharacterId,
          path,
          error: getErrorMessage(error),
        });
      }
    }

    // Episode dates print on the memory calendar (#187).
    const timeZone = toWrite.length > 0 ? await refreshMemoryTimeZone() : undefined;
    for (const file of toWrite) {
      const path = commonplacePathFor(
        file.isSelf ? 'self' : { id: file.subjectCharacterId, name: file.subjectName }
      );
      try {
        const rendered = renderCommonplaceFile({
          subjectCharacterId: file.subjectCharacterId,
          subjectName: file.subjectName,
          isSelf: file.isSelf,
          digests: file.digests,
          updatedAt: input.updatedAt,
          timeZone,
        });
        const existing = await readDatabaseDocumentIfExists(target.mountPointId, path);
        if (existing !== null && stripUpdatedAt(existing) === stripUpdatedAt(rendered.content)) {
          result.unchanged++;
          continue;
        }
        await writeDatabaseDocument(target.mountPointId, path, rendered.content);
        result.written++;
        logger.debug('Wrote Commonplace digest mirror', {
          context,
          characterId: input.holderCharacterId,
          path,
          entriesWritten: rendered.entriesWritten,
          entriesDropped: rendered.entriesDropped,
        });
      } catch (error) {
        result.skipped++;
        result.failed = (result.failed ?? 0) + 1;
        logger.warn('Failed to write a Commonplace digest mirror', {
          context,
          characterId: input.holderCharacterId,
          path,
          error: getErrorMessage(error),
        });
      }
    }
  } catch (error) {
    result.failed = (result.failed ?? 0) + 1;
    logger.warn('Commonplace mirror failed', {
      context,
      characterId: input.holderCharacterId,
      error: getErrorMessage(error),
    });
  }

  logger.debug('Commonplace mirror complete', {
    context,
    characterId: input.holderCharacterId,
    ...result,
  });
  return result;
}

/**
 * Compare files ignoring the `updatedAt` stamp, so a bucket whose digests did
 * not change is not rewritten (and its vault document not re-embedded) merely
 * because the clock moved.
 */
function stripUpdatedAt(content: string): string {
  return content.replace(/^updatedAt: .*$/m, '');
}
