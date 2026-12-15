/**
 * What a retired `files` row knew about a stored file that its link did not
 * yet carry, planned onto the link (refactor 4.17 Phase 11; owner, 2026-12-13).
 *
 * By Phase 10 a row's descriptive metadata already sits beside its link
 * (`doc_mount_link_meta`, `doc_mount_link_subjects`; Phase 7). Three facts were
 * still read from rows, and move onto the link before the table goes:
 *
 * - **Caption.** The row's `description` becomes the link's caption
 *   (`doc_mount_file_links.description`) when the link has none (§5.5's
 *   mapping: "copied in only where the caption is empty"). Of several rows on
 *   one link, the oldest with a description gives it.
 * - **Project.** The row's `projectId` becomes a subject of the link (the
 *   project's id in `doc_mount_link_subjects`), so `findProjectFileStats`
 *   and the project chat upload's dedupe find a file filed for a project
 *   wherever its link lives (a project's own store is still counted by the
 *   store itself). Subjects are untyped ids that say what a file is "for"
 *   (§8 item 2); export and import already remap a project subject.
 * - **Re-filed folder.** For a link Quilltap re-filed into Quilltap Uploads
 *   under `recovered/`, `restored/` or `imported/` (`isRefiledPath`), the
 *   folder the row recorded (`/story-backgrounds/`) becomes the meta's
 *   `refiledFromFolder`, which `filedFolderPaths` reads. Recorded, never
 *   acted on by moving bytes. Only on a link that has meta (a link with none
 *   has no `filedFolderPaths` reader that would tell a backdrop by it).
 *
 * Pure: the callers read the rows and links and apply the plan — the
 * migrations `move-file-row-facts-onto-links-v1` and `drop-files-table-v1`
 * in SQL (`migrations/lib/file-row-facts-sql.ts`), restore's fold through the
 * repositories, and the start-up filing of loose rows through the
 * repositories. Applying a plan twice changes nothing. The facts of a row
 * move once: the migrations and the start-up filing mark the row
 * (`files.factsMovedAt`), so a caption or project a user takes off later is
 * not put back.
 *
 * @module files/file-row-facts
 */

import { normalizeFolderPath } from '@/lib/files/folder-utils';
import { isRefiledPath } from '@/lib/files/refiled-folder';

/** The part of a retired row the facts come from. */
export interface FileRowFactsSource {
  id: string;
  category?: string | null;
  description?: string | null;
  projectId?: string | null;
  folderPath?: string | null;
  createdAt?: string | null;
}

/** What the plan needs to know about the link a row maps to. */
export interface FileRowFactsLink {
  linkId: string;
  relativePath: string;
  /** The link's caption now. */
  description?: string | null;
  /** The link has a meta row. */
  hasMeta: boolean;
  /** The meta's `refiledFromFolder` now, if any. */
  refiledFromFolder?: string | null;
}

export interface FileRowFactsPlan {
  /** Caption for each uncaptioned link, keyed by link id. */
  captions: Map<string, string>;
  /** `(link, project)` subjects, each once. */
  projectSubjects: Array<{ linkId: string; subjectId: string }>;
  /** `refiledFromFolder` for each re-filed link with meta and none yet, keyed by link id. */
  refiledFolders: Map<string, string>;
  result: FileRowFactsResult;
}

export interface FileRowFactsResult {
  /** Rows given to the plan. */
  rows: number;
  /** Rows that map to a live link. */
  linked: number;
  /** `ARCHIVE` / `BACKUP` rows: never a file in a store. */
  skippedCategory: number;
  captions: number;
  projectSubjects: number;
  refiledFolders: number;
  /** Re-filed rows that recorded a folder but whose link has no meta to hold it. */
  refiledWithoutMeta: number;
}

/** True when a row's category is never a file in a store. */
function isSystemShelf(category: string | null | undefined): boolean {
  return category === 'ARCHIVE' || category === 'BACKUP';
}

/** A row's recorded folder in `/folder/` form, or null at the root or when it has none. */
export function recordedFolderOf(folderPath: string | null | undefined): string | null {
  if (!folderPath) return null;
  const folder = normalizeFolderPath(folderPath);
  return folder === '/' ? null : folder;
}

/**
 * Plan the three facts for `rows`, each on the link `linkOf` answers (null
 * for a row no live link holds, which has nothing to move). Rows are taken
 * oldest first, so the oldest row's caption stands on a shared link.
 */
export function planFileRowFacts(
  rows: readonly FileRowFactsSource[],
  linkOf: (row: FileRowFactsSource) => FileRowFactsLink | null,
): FileRowFactsPlan {
  const result: FileRowFactsResult = {
    rows: rows.length,
    linked: 0,
    skippedCategory: 0,
    captions: 0,
    projectSubjects: 0,
    refiledFolders: 0,
    refiledWithoutMeta: 0,
  };
  const captions = new Map<string, string>();
  const subjects = new Map<string, { linkId: string; subjectId: string }>();
  const refiledFolders = new Map<string, string>();

  const ordered = [...rows].sort((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? '') || a.id.localeCompare(b.id));
  for (const row of ordered) {
    if (isSystemShelf(row.category)) {
      result.skippedCategory++;
      continue;
    }
    const link = linkOf(row);
    if (!link) continue;
    result.linked++;

    const caption = row.description?.trim() ? row.description : null;
    if (caption && !link.description?.trim() && !captions.has(link.linkId)) {
      captions.set(link.linkId, caption);
    }

    if (row.projectId) {
      subjects.set(`${link.linkId}\u0000${row.projectId}`, { linkId: link.linkId, subjectId: row.projectId });
    }

    const folder = recordedFolderOf(row.folderPath);
    if (folder && isRefiledPath(link.relativePath)) {
      if (!link.hasMeta) result.refiledWithoutMeta++;
      else if (!link.refiledFromFolder && !refiledFolders.has(link.linkId)) refiledFolders.set(link.linkId, folder);
    }
  }

  result.captions = captions.size;
  result.projectSubjects = subjects.size;
  result.refiledFolders = refiledFolders.size;
  return { captions, projectSubjects: Array.from(subjects.values()), refiledFolders, result };
}
