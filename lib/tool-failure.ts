/**
 * What a tool may say of its own failure.
 *
 * A tool's failure text is sent to a character's model and saved in the
 * transcript, and from there reaches exports and backups. A caught error's own
 * message can name a file by its place on the server's disk, so a handler
 * builds its text with {@link toolFailureText}, or `publicErrorMessage` where
 * it logs the error itself. Behind them, {@link publicToolResult} is asked by
 * the tool executor for every call, whatever tool answered it.
 */

import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { publicErrorMessage, withoutDiskPaths } from '@/lib/public-error-text';

/**
 * Refusals whose sentences are written for the caller and speak of paths in a
 * store. Told as they are, so a model that wrote `/home/letter.md` reads its
 * own path back. By name: the classes live in modules a handler's test mocks.
 */
const WRITTEN_REFUSALS: ReadonlySet<string> = new Set([
  'PathResolutionError',
  'DatabaseStoreError',
  'FileOpError',
  'QtapUriError',
]);

/**
 * A caught error as a tool tells it, with the error itself in the log.
 *
 * @param what the tool, or the part of it, that failed (for the log)
 */
export function toolFailureText(error: unknown, what: string, fallback?: string): string {
  if (error instanceof Error && WRITTEN_REFUSALS.has(error.name)) {
    logger.debug('A tool was refused', { context: 'tool-failure', what, error: error.message });
    return error.message;
  }
  logger.warn('A tool failed', { context: 'tool-failure', what, error: getErrorMessage(error) });
  return publicErrorMessage(error, fallback);
}

/** The keys of a failed result that hold text a reader is shown. */
const TEXT_KEYS = ['formattedText', 'kitText', 'error', 'message', 'reason'] as const;

/** Every string in a call's arguments that starts as an absolute path does. */
function pathsIn(value: unknown, found: string[] = []): string[] {
  if (typeof value === 'string') {
    if (/^(?:[\\/]|[A-Za-z]:\\)/.test(value.trim())) found.push(value.trim());
  } else if (value && typeof value === 'object') {
    for (const inner of Object.values(value)) pathsIn(inner, found);
  }
  return found;
}

/**
 * A tool's result as it goes to the model, the transcript and the client: a
 * failure's text names no place on the server's disk. A path the caller itself
 * sent stays, since it is how a model knows which argument was wrong. A
 * success is what the tool was asked for (a document, a terminal's output) and
 * is never touched.
 */
export function publicToolResult<
  R extends { toolName: string; success: boolean; result: unknown; error?: string; message?: string },
>(outcome: R, args: unknown): R {
  if (outcome.success) return outcome;
  const sent = pathsIn(args);
  const cleaned: string[] = [];
  const told = (text: string): string => {
    const safe = withoutDiskPaths(text, sent);
    if (safe !== text) cleaned.push(text);
    return safe;
  };

  const out: R = { ...outcome };
  if (typeof out.error === 'string') out.error = told(out.error);
  if (typeof out.message === 'string') out.message = told(out.message);
  if (typeof out.result === 'string') {
    out.result = told(out.result);
  } else if (out.result && typeof out.result === 'object' && !Array.isArray(out.result)) {
    const result: Record<string, unknown> = { ...out.result };
    for (const key of TEXT_KEYS) {
      const text = result[key];
      if (typeof text === 'string') result[key] = told(text);
    }
    out.result = result;
  }
  if (cleaned.length > 0) {
    logger.warn('A tool failure named a place on disk; it is told without it', {
      context: 'tool-failure',
      toolName: outcome.toolName,
      error: cleaned[0],
    });
  }
  return out;
}
