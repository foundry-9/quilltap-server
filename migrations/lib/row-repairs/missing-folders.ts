/**
 * A document-store link or folder that names a missing folder row is filed by
 * its own path (`migrations/lib/missing-folder-refs.ts`, #1110, #1118).
 *
 * @module migrations/lib/row-repairs/missing-folders
 */

import { hasMissingFolderRefs, repairMissingFolderRefs } from '../missing-folder-refs';
import { NOTHING_REPAIRED, type RepairDetail, type RowRepair } from './types';

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export const refileMissingFolders: RowRepair = {
  id: 'repair-doc-mount-missing-folder-refs-v1',
  since: '5.0.2',
  always: 'a folder row that a restore could not write leaves the same fault behind, whatever version made the file',
  what: 're-file document-store rows whose folder is missing',
  onDatabase: {
    // Before any later step finds a file's folder.
    at: 'links-in',
    run({ mountIndex }, written) {
      if (!mountIndex || !hasMissingFolderRefs(mountIndex)) return NOTHING_REPAIRED;
      const details: RepairDetail[] = [];
      const { folders, links, skipped } = repairMissingFolderRefs(mountIndex, {
        stampUpdatedAt: false,
        inScope: written ? (kind, id) => (kind === 'folders' ? written.folder(id) : written.link(id)) : undefined,
        onSkipped: (kind, id, error) =>
          details.push({ message: 'Could not re-file a restored row whose folder is missing', context: { kind, id, error: messageOf(error) } }),
      });
      return {
        changed: folders + links,
        skipped,
        details,
        notes: skipped > 0 ? [`${skipped} document-store file(s) or folder(s) name a folder that is missing and could not be re-filed`] : [],
      };
    },
  },
};
