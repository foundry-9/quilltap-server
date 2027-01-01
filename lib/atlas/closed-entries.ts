/**
 * Atlas entries whose files are closed to embedding, for whoever gives an entry's text
 * to a character (`noteFileText`, `lib/mount-index/closed-file-text.ts`).
 *
 * @module atlas/closed-entries
 */

import { ATLAS_FOLDER, joinFolder } from '@/lib/atlas/folders';
import type { AtlasRecord } from '@/lib/schemas/atlas.types';
import { noteFileText, noteTextOfUnknownFiles } from '@/lib/mount-index/closed-file-text';

type StoredEntry = Pick<AtlasRecord, 'folder' | 'fileStem'>;

/** Where an entry's file is in its store; null for a record that was not read from a file. */
export function atlasEntryPath(entry: StoredEntry): string | null {
  return entry.fileStem ? joinFolder(ATLAS_FOLDER, entry.folder ?? '', `${entry.fileStem}.md`) : null;
}

/** Say that the text of these entries was given to a character by `by`. */
export async function noteAtlasText(entries: ReadonlyArray<StoredEntry & { mountPointId: string | null }>, by: string): Promise<void> {
  const files = entries.map((entry) => ({ mountPointId: entry.mountPointId, relativePath: atlasEntryPath(entry) }));
  const named = files.filter((file): file is { mountPointId: string | null; relativePath: string } => file.relativePath !== null);
  if (named.length < files.length) noteTextOfUnknownFiles(by);
  await noteFileText(named, by);
}
