/**
 * What is thrown when the guidance a picture is made with cannot be read: the
 * scene's or the figures' look, or a character's depiction guidelines. The
 * picture is then not made. The guidelines are mandatory, and one tier's look
 * must not stand in for another's.
 *
 * @module image-gen/guidance-error
 */

import { isUnreadableError, UnreadableError } from '@/lib/database/repository-errors';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { classifyDatabaseError } from '@/lib/database/sqlite-errors';
import { loggedUnreadable } from '@/lib/database/log-unreadable';
import { getErrorMessage } from '@/lib/error-utils';

/** The guidance could not be read. The message is for the person who asked for the picture. */
export class ImageGuidanceUnreadableError extends UnreadableError {
  readonly code = 'READ_FAILED' as const;

  constructor(
    /** What could not be read, as the message names it ("Ada's depiction guidelines"). */
    readonly guidance: string,
    options: { cause: unknown },
  ) {
    super(`The easel stands idle: ${guidance} could not be read, and no picture is painted without them. Kindly try again in a moment.`, options);
    this.name = 'ImageGuidanceUnreadableError';
  }
}

/** True for an {@link ImageGuidanceUnreadableError}, whichever copy of the module made it. */
export function isImageGuidanceUnreadableError(error: unknown): error is ImageGuidanceUnreadableError {
  return isUnreadableError(error) && error.name === 'ImageGuidanceUnreadableError';
}

/**
 * Read a piece of the guidance, or what leads to it: the chat that names the
 * project, the characters pictured. A read that fails throws
 * {@link ImageGuidanceUnreadableError}, also from a finder that would answer
 * empty (the read runs in the strict scope); any other error is thrown as it is.
 *
 * @param guidance what is read, in the plural ("the project's style notes")
 */
export async function readGuidance<T>(guidance: string, read: () => Promise<T>, context: Record<string, unknown> = {}): Promise<T> {
  try {
    return await withStrictRepositoryFailures(read);
  } catch (error) {
    // A repository or a setting names its failed read; a query made without either still throws the driver's own error.
    const unreadable = isUnreadableError(error) || classifyDatabaseError(error) === 'environment';
    if (!unreadable || isImageGuidanceUnreadableError(error)) throw error;
    throw loggedUnreadable(
      new ImageGuidanceUnreadableError(guidance, { cause: error }),
      'The guidance for a picture could not be read; the picture is not made',
      { ...context, cause: getErrorMessage(error) },
    );
  }
}
