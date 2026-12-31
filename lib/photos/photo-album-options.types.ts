/**
 * A photo album a picture may be saved to or read from.
 *
 * Types only, and no import from server code: the Angular app (5.0 port)
 * names these, and a type import of the module they serve would put the whole
 * server behind it into the browser's type-check. `photo-album-options.ts` re-exports every
 * one, so server code goes on importing them from there.
 *
 * @module photos/photo-album-options.types
 */

export type PhotoAlbumKind = 'character' | 'project' | 'document-store' | 'general';

export interface PhotoAlbumOption {
  mountPointId: string;
  /** Display label. Character albums use the character name; others use the mount-point name. */
  name: string;
  kind: PhotoAlbumKind;
  /** Present for `kind: 'character'`. */
  characterId?: string;
  /** Present for `kind: 'character'` — the chat participant whose vault this is. */
  participantId?: string;
  /** Present for `kind: 'character'` — true when the participant is user-controlled. */
  isUserCharacter?: boolean;
  /** The store is frozen: the album is there to look into, and takes no picture. */
  frozen?: true;
  /** One option in the response is marked default, the one a save opens on; none when every store is frozen. */
  isDefault?: boolean;
}
