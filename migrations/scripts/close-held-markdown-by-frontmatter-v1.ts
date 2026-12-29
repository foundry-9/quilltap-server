/**
 * Migration: Close the Markdown files whose own frontmatter closes them
 *
 * A Markdown file uploaded into a store is kept as bytes, and its link was made
 * with open flags without reading the text, so one that says
 * `character_read: false` or `character_write: false` was open to characters.
 * The flags are derived when the bytes are stored now. This reads, once, the
 * Markdown files the database already holds (uploads, and documents, whose
 * frontmatter was not read either when it had Windows line ends) and closes what
 * they ask to have closed, the hard links of such a file under any other name
 * included. It never opens a flag.
 *
 * The work is in `migrations/lib/held-markdown-policy.ts`.
 *
 * Migration ID: close-held-markdown-by-frontmatter-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import { reportProgress } from '../lib/progress';
import { closeHeldMarkdownByFrontmatter, hasOpenHeldMarkdown } from '../lib/held-markdown-policy';
import { closeMarkdownFiles } from '../lib/row-repairs/closed-files';
import { openMountIndexDb } from './repair-doc-mount-file-link-folderids';

const MIGRATION_ID = 'close-held-markdown-by-frontmatter-v1';
const LOG_CONTEXT = `migration.${MIGRATION_ID}`;

export const closeHeldMarkdownByFrontmatterMigration: Migration = {
  id: MIGRATION_ID,
  description: 'Close to characters the Markdown files kept in the database whose own frontmatter closes them',
  introducedInVersion: '5.0.4',
  carriedRows: { repair: closeMarkdownFiles },
  dependsOn: ['add-doc-mount-file-policy-flags-v1', 'add-doc-mount-link-groups-v1'],

  async shouldRun(): Promise<boolean> {
    const db = openMountIndexDb();
    if (!db) return false;
    try {
      const pending = hasOpenHeldMarkdown(db);
      logger.debug('Checking for Markdown files to read for their frontmatter', { context: LOG_CONTEXT, pending });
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
        ? closeHeldMarkdownByFrontmatter(db, {
            stampUpdatedAt: true,
            // One file that cannot be read must not stop start-up; it stays as it was.
            onSkipped: (linkId, error) =>
              logger.warn('Could not read a Markdown file for its frontmatter; left as it is', {
                context: LOG_CONTEXT,
                linkId,
                error: error instanceof Error ? error.message : String(error),
              }),
            onProgress: (done, total) => reportProgress(done, total, 'documents'),
          })
        : { read: 0, closed: 0, skipped: 0 };
      logger.info('Read the Markdown files kept in the database for their frontmatter', { context: LOG_CONTEXT, ...counts });
      return finish({
        success: true,
        itemsAffected: counts.closed,
        message: `Closed ${counts.closed} of ${counts.read} Markdown files as their frontmatter asks; left ${counts.skipped} unread`,
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Failed to read Markdown files for their frontmatter', { context: LOG_CONTEXT, error: errorMessage });
      return finish({
        success: false,
        itemsAffected: 0,
        message: `Failed to read Markdown files for their frontmatter: ${errorMessage}`,
        error: errorMessage,
      });
    } finally {
      db?.close();
    }
  },
};
