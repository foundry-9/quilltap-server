/**
 * The thumbnail of a picture waiting in a console's composer, for both UIs.
 * It is a data URL, because the page's content security policy admits no
 * `blob:` pictures (#844). Client-safe.
 *
 * @module lib/console-engine/picture-preview
 */

/** The largest picture shown as a thumbnail, in bytes; a larger one has the plain file mark. */
export const MAX_PICTURE_PREVIEW_BYTES = 10 * 1024 * 1024

/**
 * Read a picture for its thumbnail and hand the address to `ready`. A file
 * that is no picture, or is over the cap, is not read; one that cannot be read
 * has no thumbnail. Answers what lets the reading go.
 */
export function readPicturePreview(file: File, ready: (dataUrl: string) => void): () => void {
  if (!file.type.startsWith('image/') || file.size > MAX_PICTURE_PREVIEW_BYTES) return () => {}
  const reader = new FileReader()
  reader.onload = () => {
    if (typeof reader.result === 'string') ready(reader.result)
  }
  reader.readAsDataURL(file)
  return () => {
    reader.onload = null
    if (reader.readyState === FileReader.LOADING) reader.abort()
  }
}
