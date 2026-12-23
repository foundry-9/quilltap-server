/**
 * Everywhere a picture's bytes are linked, as the API answers it.
 *
 * Types only, and no import from server code: the Angular app (5.0 port)
 * names these, and a type import of the module they serve would put the whole
 * server behind it into the browser's type-check. `photo-link-summary.ts` re-exports every
 * one, so server code goes on importing them from there.
 *
 * @module photos/photo-link-summary.types
 */

export interface PhotoLinker {
  /** doc_mount_file_links.id — pass to show_image. */
  linkId: string;
  mountPointId: string;
  mountPointName: string;
  /** 'character' for vault photos; 'documents' for everything else (user-uploads, project, lantern). */
  mountStoreType: 'character' | 'documents';
  relativePath: string;
  /** True when the link lives in a vault's `photos/` folder (character album or user gallery). */
  isPhotoAlbum: boolean;
  /** ISO timestamp the link row was created. */
  linkedAt: string;
  /**
   * Display name of whoever owns this link, when we can determine it:
   *  - `linkedBy` from kept-image frontmatter (the character who saved it)
   *  - `null` for chat uploads / avatars / lantern bgs / project files
   * UI can fall back to `mountPointName` when this is null.
   */
  linkedBy: string | null;
  /** Identity id matching `linkedBy` (characterId for kept images; null otherwise). */
  linkedById: string | null;
  /** Optional caption from the kept-image markdown. */
  caption: string | null;
  /** Freeform retrieval tags from the kept-image markdown. */
  tags: string[];
}

export interface PhotoLinkSummary {
  /** Number of `doc_mount_file_links` rows referencing the image bytes. */
  count: number;
  linkers: PhotoLinker[];
}
