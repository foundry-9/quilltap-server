/**
 * Unsent console upload sweep (#1055).
 *
 * A console composer (Brahma, Calliope) stores a file the moment it is
 * attached, under the persona's folder in Quilltap General. When the tab is
 * closed or the page reloaded before sending, nothing names that file any
 * more, and deleting the conversation does not reach it.
 *
 * Only files in the console upload ledger (`recordConsoleUpload`) are looked
 * at: the person can put a file of their own in those folders, and no message
 * names that one either. Each upload past the age limit is settled once. It is
 * deleted, or it is taken off the ledger and never looked at again:
 *  - a message in any chat names it, also one sent since the sweep began: it was sent;
 *  - it was moved, renamed or given new bytes, is filed for something, or is a
 *    character's portrait: the person made it theirs.
 *
 * When any of that cannot be read, or the delete does not happen, the file is
 * left for the next day. Runs on the parent inside the daily maintenance pass.
 *
 * @module lib/background-jobs/maintenance/sweep-unsent-console-uploads
 */

import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import {
  forgetConsoleUploads,
  getConsoleUploads,
  getGeneralMountPointId,
  type ConsoleUploadEntry,
} from '@/lib/instance-settings';
import { discardConsoleAttachment } from '@/lib/console-engine/attachments';
import { hasAssociations } from '@/lib/files/delete-stored-file';
import { getFileAssociations } from '@/lib/files/get-file-associations';
import type { DocMountFileLinkWithContent } from '@/lib/schemas/mount-index.types';
import { getErrorMessage } from '@/lib/error-utils';

const moduleLogger = logger.child({ module: 'sweep-unsent-console-uploads' });

/**
 * How long an unsent upload is kept. A console left open keeps its chips, and
 * a chip whose file is gone can no longer be sent, so this is generous.
 */
export const UNSENT_CONSOLE_UPLOAD_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export interface UnsentConsoleUploadSweepResult {
  /** Uploads past the age limit. */
  due: number;
  /** Unsent ones deleted. */
  deleted: number;
  /** The rest: sent, claimed by the person, already gone, or left for the next day. */
  kept: number;
}

type Repos = ReturnType<typeof getRepositories>;

/** Why a due upload that no message named when the sweep began is not the sweep's to delete; null when it is. */
async function reasonToKeep(
  linkId: string,
  upload: ConsoleUploadEntry,
  link: DocMountFileLinkWithContent | undefined,
  generalId: string,
  repos: Repos,
): Promise<string | null> {
  if (!link) return 'already gone';
  if (link.mountPointId !== generalId || link.relativePath !== upload.path) return 'moved or renamed';
  if (link.sha256 !== upload.sha256) return 'content changed';
  const subjects = await repos.docMountLinkMeta.findSubjectsByLinkIdsOrThrow([linkId]);
  if ((subjects.get(linkId)?.length ?? 0) > 0) return 'filed for something';
  // Strict: a failed character read must not pass for "no portrait". The last
  // read before the delete: one sent since the sweep began is named by a message.
  const uses = await withStrictRepositoryFailures(() => getFileAssociations(linkId, repos));
  if (uses.messages.length > 0) return 'sent while the sweep ran';
  // Any use at all, so that a kind of use added later is not missed here.
  return hasAssociations(uses) ? 'in use as a picture' : null;
}

/**
 * Delete the console uploads that were never sent. A failure on one upload
 * leaves it for the next pass and does not stop the others.
 *
 * @throws when the ledger, the messages or the stored files cannot be read; nothing is
 *   deleted then
 */
export async function sweepUnsentConsoleUploads(now: number = Date.now()): Promise<UnsentConsoleUploadSweepResult> {
  const result: UnsentConsoleUploadSweepResult = { due: 0, deleted: 0, kept: 0 };
  const settled: string[] = [];
  const due: Array<[string, ConsoleUploadEntry]> = [];
  for (const [linkId, upload] of Object.entries(await getConsoleUploads())) {
    const uploadedAt = Date.parse(upload.uploadedAt);
    if (Number.isNaN(uploadedAt)) {
      moduleLogger.warn('A console upload has no readable date; keeping its file', { linkId, uploadedAt: upload.uploadedAt });
      settled.push(linkId);
    } else if (now - uploadedAt > UNSENT_CONSOLE_UPLOAD_MAX_AGE_MS) {
      due.push([linkId, upload]);
    }
  }
  result.due = due.length;

  if (due.length > 0) {
    const generalId = await getGeneralMountPointId();
    if (!generalId) throw new Error('Quilltap General could not be identified');
    const repos = getRepositories();
    const ids = due.map(([linkId]) => linkId);
    const links = new Map(
      (await repos.docMountFileLinks.findByIdsWithContentOrThrow(ids)).map((link) => [link.id, link]),
    );
    const named = await repos.chats.findNamedAttachmentIds(ids);

    for (const [linkId, upload] of due) {
      try {
        const keep = named.has(linkId)
          ? 'sent'
          : await reasonToKeep(linkId, upload, links.get(linkId), generalId, repos);
        if (keep === null) {
          // Strict: without it a failed read or delete answers like a done one.
          const outcome = await withStrictRepositoryFailures(() => discardConsoleAttachment(upload.folder, linkId, repos));
          if (outcome !== 'deleted') {
            // The file was there a moment ago. The next pass finds out what became of it.
            result.kept += 1;
            moduleLogger.warn('An unsent console upload was not deleted; leaving it for the next pass', {
              linkId,
              path: upload.path,
              outcome,
            });
            continue;
          }
          result.deleted += 1;
        } else {
          result.kept += 1;
        }
        moduleLogger.debug('Settled a console upload', { linkId, path: upload.path, outcome: keep === null ? 'deleted' : 'kept', reason: keep });
        settled.push(linkId);
      } catch (error) {
        result.kept += 1;
        moduleLogger.warn('Could not settle a console upload; leaving it for the next pass', {
          linkId,
          path: upload.path,
          error: getErrorMessage(error),
        });
      }
    }
  }

  await forgetConsoleUploads(settled);
  moduleLogger.debug('Unsent console upload sweep complete', { ...result });
  return result;
}
