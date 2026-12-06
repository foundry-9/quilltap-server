/**
 * Which `files` rows something still points at.
 *
 * A row whose file has gone from the `files/` directory is normally dropped.
 * A row a character still names — avatar, avatar override, archive bundle,
 * archived avatar — or one linked to a message or another owner is kept: the
 * reference would dangle, and the bytes may only be away for a moment (a
 * cloud-synced folder that has not caught up).
 *
 * Startup reconciliation and the watcher both ask here, so the same row gets
 * the same answer whether its file vanished before the server started or
 * while it was running.
 *
 * @module file-storage/record-references
 */

/** The character columns that hold a `files` row id. */
interface CharacterFileColumns {
  defaultImageId?: string | null;
  avatarOverrides?: Array<{ imageId?: string | null }> | null;
  archiveFileId?: string | null;
  archivedAvatarFileId?: string | null;
}

interface CharacterSource {
  characters: { findAllRaw(): Promise<CharacterFileColumns[]> };
}

/**
 * Every `files` row id a character names. Reads raw rows: the overlay drops
 * a character whose vault is broken, and those are the rows whose references
 * can least afford to be lost.
 *
 * Throws when the characters cannot be read. A caller that cannot tell what
 * is referenced must not delete on the strength of an empty answer.
 */
export async function loadCharacterFileReferences(repos: CharacterSource): Promise<Set<string>> {
  const referenced = new Set<string>();
  for (const character of await repos.characters.findAllRaw()) {
    if (character.defaultImageId) referenced.add(character.defaultImageId);
    if (Array.isArray(character.avatarOverrides)) {
      for (const override of character.avatarOverrides) {
        if (override?.imageId) referenced.add(override.imageId);
      }
    }
    // The archive bundle's row stores the plaintext digest while the bytes on
    // disk are encrypted, so a digest match can never rescue it once it is
    // dropped; the same goes for the pre-revision tombstone thumbnail.
    if (character.archiveFileId) referenced.add(character.archiveFileId);
    if (character.archivedAvatarFileId) referenced.add(character.archivedAvatarFileId);
  }
  return referenced;
}

/** True when the row is linked to a message or another owner. */
export function hasOwnerLinks(record: { linkedTo?: unknown[] | null }): boolean {
  return Array.isArray(record.linkedTo) && record.linkedTo.length > 0;
}

/** True when a character names the row or the row is linked to an owner. */
export function isFileRecordReferenced(
  record: { id: string; linkedTo?: unknown[] | null },
  characterReferences: ReadonlySet<string>,
): boolean {
  return characterReferences.has(record.id) || hasOwnerLinks(record);
}
