/**
 * Migration: Close the text files whose own frontmatter closes them to characters
 *
 * A text file that is not Markdown (`notes.txt`) is closed to characters only by
 * the flags of its link: it was a closed Markdown file once, or a hard link or a
 * copy of one. Until 5.0.4 a save or an import of such a file wrote open flags,
 * and nothing is left that tells those files from a text file that was never
 * closed. So this reads, once, every such file that still has a flag open, in the
 * database and in the stores' folders, and closes the ones whose text starts with
 * frontmatter that says `character_read: false` or `character_write: false`. A
 * file that carries one of those lines and was never closed is closed too. It
 * never opens a flag, and it does not go by `embed`.
 *
 * The person is told how many files were closed, and each is named in the log:
 * this changes what characters may read without having been asked file by file.
 *
 * The work is in `migrations/lib/held-markdown-policy.ts`.
 *
 * Migration ID: close-other-text-by-frontmatter-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import { reportProgress } from '../lib/progress';
import { addMigrationWarning } from '../lib/warnings';
import { canReadOtherText, closeHeldTextByFrontmatter } from '../lib/held-markdown-policy';
import { closeOtherTextFiles } from '../lib/row-repairs/closed-files';
import { openMountIndexDb } from './repair-doc-mount-file-link-folderids';

const MIGRATION_ID = 'close-other-text-by-frontmatter-v1';
const LOG_CONTEXT = `migration.${MIGRATION_ID}`;

export const closeOtherTextByFrontmatterMigration: Migration = {
  id: MIGRATION_ID,
  description: 'Close to characters the text files, other than Markdown, whose own frontmatter says character_read or character_write: false',
  introducedInVersion: '5.0.6',
  carriedRows: { repair: closeOtherTextFiles },
  dependsOn: ['add-doc-mount-file-policy-flags-v1', 'add-doc-mount-link-groups-v1', 'close-held-markdown-by-frontmatter-v1'],

  async shouldRun(): Promise<boolean> {
    const db = openMountIndexDb();
    if (!db) return false;
    try {
      // Whether the pass can be made, not whether it will close anything: it is
      // made once at the first start that can, and settled, so that it never
      // comes later for a file that was saved open by the rule of the day.
      const pending = canReadOtherText(db);
      logger.debug('Checking for text files to read for their frontmatter', { context: LOG_CONTEXT, pending });
      return pending;
    } finally {
      db.close();
    }
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    const finish = (fields: Pick<MigrationResult, 'success' | 'itemsAffected' | 'message' | 'error'>): MigrationResult => ({
      id: MIGRATION_ID,
      ...fields,
      durationMs: Date.now() - startTime,
      timestamp: new Date().toISOString(),
    });
    let db: ReturnType<typeof openMountIndexDb> = null;
    try {
      db = openMountIndexDb();
      const counts = db
        ? await closeHeldTextByFrontmatter(db, {
            stampUpdatedAt: true,
            // One file that cannot be read must not stop start-up; it stays as it was.
            onSkipped: (link, error) =>
              logger.warn('Could not read a text file for its frontmatter; it was not checked and stays as it is', {
                context: LOG_CONTEXT,
                ...link,
                error: error instanceof Error ? error.message : String(error),
              }),
            // At `warn`: the person is told to look here, whatever the log level.
            onClosed: (link) => logger.warn('Closed a text file to characters, as its own frontmatter asks', { context: LOG_CONTEXT, ...link }),
            onUnread: (link, reason) =>
              logger.warn('Could not look at a text file, and the index holds no text of it; it was not checked and stays as it is', {
                context: LOG_CONTEXT, ...link, reason,
              }),
            onProgress: (done, total) => reportProgress(done, total, 'documents'),
          })
        : { read: 0, closed: 0, skipped: 0, unread: 0 };
      logger.info('Read the text files that are not Markdown for their frontmatter', { context: LOG_CONTEXT, ...counts });
      if (counts.closed > 0) {
        const one = counts.closed === 1;
        addMigrationWarning(
          `${counts.closed} text ${one ? 'file that is' : 'files that are'} not Markdown, yet ${one ? 'begins' : 'begin'} `
          + 'with "character_read: false" or "character_write: false", '
          + `${one ? 'has' : 'have'} been closed to your characters accordingly; an earlier edition may have left the door ajar. `
          + 'Each is named in the log. Should one have been meant to stay open, strike the line from the top of the file and save it.',
        );
      }
      const unchecked = counts.unread + counts.skipped;
      if (unchecked > 0) {
        addMigrationWarning(
          `${unchecked} text ${unchecked === 1 ? 'file' : 'files'} could not be examined for a line closing ${unchecked === 1 ? 'it' : 'them'} to your characters `
          + '(a folder was away, the paper is kept in the cloud, or it could not be read), and the House will not look again of its own accord. '
          + `${unchecked === 1 ? 'It is' : 'They are'} named in the log; pray see that any which begin with "character_read: false" or "character_write: false" bear a Markdown name.`,
        );
      }
      return finish({
        success: true,
        itemsAffected: counts.closed,
        message: `Closed ${counts.closed} text files as their frontmatter asks (${counts.read} had frontmatter); could not check ${counts.skipped + counts.unread}`,
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Failed to read text files for their frontmatter', { context: LOG_CONTEXT, error: errorMessage });
      return finish({
        success: false,
        itemsAffected: 0,
        message: `Failed to read text files for their frontmatter: ${errorMessage}`,
        error: errorMessage,
      });
    } finally {
      db?.close();
    }
  },
};
