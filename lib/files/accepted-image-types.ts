/**
 * The pictures an upload through `lib/images.ts` takes: the one list that both
 * the server's check and the file choosers in front of it read (#1067).
 *
 * Imports nothing, so the browser bundle can use it. The Library's own picker
 * uploads through the document store, which takes more, and does not use this.
 */
export const ACCEPTED_IMAGE_TYPES: readonly string[] = [
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/svg+xml',
];

/** A file input's `accept` for these types. */
export const ACCEPTED_IMAGE_ACCEPT = ACCEPTED_IMAGE_TYPES.join(',');

/** The same types in plain words, to finish a sentence such as "Choose a …". */
export const ACCEPTED_IMAGE_FORMATS = 'JPEG, PNG, GIF, WebP, AVIF or SVG';

export function isAcceptedImageType(mimeType: string): boolean {
  return ACCEPTED_IMAGE_TYPES.includes(mimeType);
}
