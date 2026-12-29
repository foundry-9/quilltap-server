/**
 * Files whose own frontmatter closes them to characters, and which an older
 * version could hold open (`migrations/lib/held-markdown-policy.ts`). Both
 * repairs only ever close a flag.
 *
 * @module migrations/lib/row-repairs/closed-files
 */

import { closeHeldMarkdownByFrontmatter, closeHeldTextByFrontmatter } from '../held-markdown-policy';
import { NOTHING_REPAIRED, type RepairDetail, type RowRepair } from './types';

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The Markdown files a store keeps in the database. */
export const closeMarkdownFiles: RowRepair = {
  id: 'close-held-markdown-by-frontmatter-v1',
  since: '5.0.4',
  always: 'the text decides for a Markdown file under the rule of today too, so an open flag that disagrees is wrong in any file',
  what: 'check what characters may do with the restored Markdown files',
  onDatabase: {
    at: 'all-in',
    run({ mountIndex }, written) {
      if (!mountIndex) return NOTHING_REPAIRED;
      const details: RepairDetail[] = [];
      const { closed, skipped } = closeHeldMarkdownByFrontmatter(mountIndex, {
        stampUpdatedAt: false,
        inScope: written?.link,
        onSkipped: (linkId, error) =>
          details.push({ message: 'Could not read the frontmatter of a restored Markdown file', context: { linkId, error: messageOf(error) } }),
      });
      return {
        changed: closed,
        skipped,
        details,
        notes: skipped > 0
          ? [`${skipped} Markdown file(s) could not be read to see what characters may do with them, so they kept the setting in the backup`]
          : [],
      };
    },
  },
};

/**
 * The text files that are not Markdown. Such a file is closed only by its flags:
 * a file since 5.0.6 holds one open only where it is open by the rule of today,
 * which reads no frontmatter in a text file that was never closed. So this is
 * for the older files alone, and never for a file that was here before.
 */
export const closeOtherTextFiles: RowRepair = {
  id: 'close-other-text-by-frontmatter-v1',
  since: '5.0.6',
  // `main` was at 5.1.0-dev.0 before the pass was written, and later builds carry numbers of the same line.
  notInDevBuildsOf: '5.1.0',
  what: 'check what characters may do with the restored text files',
  onDatabase: {
    at: 'all-in',
    async run({ mountIndex }, written) {
      if (!mountIndex) return NOTHING_REPAIRED;
      if (!written) {
        return {
          ...NOTHING_REPAIRED,
          details: [{ message: 'Left restored text files unread for their frontmatter: the links held before the restore could not be listed', context: {} }],
          notes: ['The restored text files could not be checked to see what characters may do with them, because the files already here could not be listed; they kept the setting in the backup'],
        };
      }
      const details: RepairDetail[] = [];
      const { closed, skipped, unread } = await closeHeldTextByFrontmatter(mountIndex, {
        stampUpdatedAt: false,
        inScope: written.link,
        onSkipped: (link, error) =>
          details.push({ message: 'Could not read the frontmatter of a restored text file', context: { ...link, error: messageOf(error) } }),
        onUnread: (link, reason) =>
          details.push({ message: 'Could not look at a restored text file, and the index holds no text of it', context: { ...link, reason } }),
        // The person is told to look for these in the log.
        onClosed: (link) =>
          details.push({ message: 'Closed a restored text file to characters, as its own frontmatter asks', context: { ...link } }),
      });
      const left = skipped + unread;
      return {
        changed: closed,
        skipped: left,
        details,
        notes: [
          ...(closed > 0
            ? [`${closed} text file(s) that begin with "character_read: false" or "character_write: false" were closed to characters; the backup held them open. Each is named in the log`]
            : []),
          ...(left > 0
            ? [`${left} text file(s) could not be read to see what characters may do with them, so they kept the setting in the backup`]
            : []),
        ],
      };
    },
  },
};
