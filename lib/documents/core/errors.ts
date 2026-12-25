/**
 * Errors the document core raises, shared by its two kinds of caller — the
 * operator's Document Mode routes (which map them to HTTP) and the `doc_*`
 * tools (which surface their messages as tool errors).
 *
 * @module lib/documents/core/errors
 */

/**
 * The document changed underneath the caller: a rename/create target already
 * exists, or a write's mtime precondition failed because the file was edited
 * elsewhere since it was read. Routes map it to a 409.
 */
export class DocumentConflictError extends Error {}

/** The requested document does not exist. */
export class DocumentMissingError extends Error {}

/** Thrown when an editor write targets a file Document Mode only views. */
export class DocumentReadOnlyError extends Error {}

/**
 * Thrown for a text file whose bytes are not valid UTF-8. Quilltap can show
 * what does decode, but writing that back would put a replacement character in
 * place of everything that did not, over the whole file. A read-only file, so
 * the operator's routes answer it as they answer any other.
 */
export class DocumentEncodingError extends DocumentReadOnlyError {
  constructor(relativePath: string) {
    super(
      `${relativePath} is not saved as UTF-8 text, so it cannot be edited here: saving it would damage every character that could not be read. ` +
      'Nothing was changed. Save the file as UTF-8 in the program it came from, then try again.',
    );
  }
}

/**
 * Thrown for an edit of a file whose readable text is not its content: an
 * `.svg` too large to be a document, or not text, which is kept as a picture
 * and read by its album record or description. An edit of that text would be
 * written as the picture's bytes (#1006). `hasText` is false for a picture with
 * neither, whose refusal must not speak of a text nobody was shown (#1096).
 */
export class DocumentKeptAsPictureError extends DocumentReadOnlyError {
  constructor(relativePath: string, hasText = true) {
    super(
      `${relativePath} is kept as a picture, so it cannot be edited as text. ` +
      (hasText
        ? 'The text shown for it is its record or description, not the file itself. '
        : 'It has no record or description to read either. ') +
      'Nothing was changed.',
    );
  }
}
