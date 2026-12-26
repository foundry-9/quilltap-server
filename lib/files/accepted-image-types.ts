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

/**
 * The accepted types a vision model can be shown: every one but SVG (#1089).
 *
 * A raster picture is stored as WebP (`convertToWebP`), AVIF included, and
 * every provider that reads images takes WebP. An SVG is stored as it came, and
 * no provider plugin sends one: the model would answer without having seen it.
 * A chooser whose picture goes on to a vision model offers these.
 */
export const VISION_IMAGE_TYPES: readonly string[] = ACCEPTED_IMAGE_TYPES.filter((type) => type !== 'image/svg+xml');

/** A file input's `accept` for these types. */
export const VISION_IMAGE_ACCEPT = VISION_IMAGE_TYPES.join(',');

/** The same types in plain words, to stand under a chooser. */
export const VISION_IMAGE_FORMATS = 'JPEG, PNG, GIF, WebP or AVIF';

/** Whether a stored picture of this type can go to a vision model (`VISION_IMAGE_TYPES`). */
export function isVisionImageType(mimeType: string): boolean {
  return VISION_IMAGE_TYPES.includes(mimeType.toLowerCase());
}

export function isAcceptedImageType(mimeType: string): boolean {
  return ACCEPTED_IMAGE_TYPES.includes(mimeType);
}
