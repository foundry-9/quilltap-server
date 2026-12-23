/**
 * What an answer may say of an error.
 *
 * A caught error's own message is written for the log. Node's filesystem
 * errors name the file by its whole path (`EACCES: permission denied, open
 * '/…'`), and so do a library's ("Input file is missing: /…"), which tells
 * whoever reads the answer where the instance lives on the server's disk. So
 * the log gets the whole error, and a response body, a stream frame or a
 * report in one gets its text through here:
 *
 * - {@link publicErrorMessage} where the reason is worth telling (a provider's
 *   refusal, "Invalid backup: …"): the message without any place on disk;
 * - {@link systemErrorCode} where only the fact is: `serverFailure`
 *   (`lib/api/responses.ts`) adds it to a plain sentence.
 *
 * `lib/api/responses.ts` and `encodeFrame` run what they send through
 * {@link withoutDiskPaths} as well, so a message that missed this door still
 * names no path.
 *
 * Pure text, with no import but `lib/error-utils.ts`; only the server has a
 * use for it.
 */

import { getErrorMessage } from '@/lib/error-utils';

/** What stands where a path was. */
export const PATH_STAND_IN = 'a path on the server';

/**
 * Node's own wording for a failed system call on a file: `CODE: reason,
 * syscall '/path'`, with ` -> '/other'` for a rename or copy. To the last
 * quote on the line, since a path may hold one.
 */
const SYSTEM_CALL_FAILURE = /\b(E[A-Z0-9]{2,}): ([^\n,]*), [a-z_]+ '.*'/g;

/**
 * The start of an absolute path: `file://`, a folder found at the root of a
 * disk, a Windows drive or a network share. A closed list, so that an address
 * in a provider's message (`/v1/chat/completions`) is left alone.
 */
const ROOT =
  String.raw`(?:file:\/\/\/?(?=[\w/])|\/(?:Applications|Library|System|Users|Volumes|app|data|etc|home|media|mnt|opt|private|proc|root|run|srv|tmp|usr|var|workspaces?)\/|[A-Za-z]:\\|\\\\[\w.$-]+\\)`;

/** A quoted path, whatever it holds, up to its own closing quote. */
const QUOTED_PATH = new RegExp(String.raw`(['"\`])${ROOT}[^\n]*?\1`, 'g');

/**
 * An unquoted one: folder names may hold spaces, the last name ends at one.
 * What stands before it (`$1`, put back) keeps it off the path of a URL. Not a
 * lookbehind: `lib/chat/stream-frames.ts` takes this file into the React
 * client, and older Safari cannot read one.
 */
const BARE_PATH = new RegExp(
  String.raw`(^|[^\w./~%\\-])${ROOT}(?:[^\n'"\`<>|:;,/\\]*[/\\])*[^\s'"\`<>|:;,)\]]*`,
  'gm',
);

/** `text` with a failed system call told by its reason and code, and not by the file it was made on. */
export function withoutSystemCallPaths(text: string): string {
  return text.replace(SYSTEM_CALL_FAILURE, '$2 ($1)');
}

/** Stands for a kept path while the others are taken out. */
const KEPT = '\uE000';

/**
 * `text` with no absolute path on disk in it.
 *
 * @param keep - Paths the reader sent, which may be told back: each stays
 *   where it stands alone, and goes where it is only part of a longer path.
 */
export function withoutDiskPaths(text: string, keep: readonly string[] = []): string {
  let masked = withoutSystemCallPaths(text);
  const kept = [...new Set(keep)].filter((p) => p !== '' && masked.includes(p)).sort((a, b) => b.length - a.length);
  kept.forEach((p, i) => {
    const alone = new RegExp(
      `(^|[^\\w./\\\\-])${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w/\\\\-]|\\.\\w| [^\\s/\\\\]*[/\\\\])`,
      'g',
    );
    masked = masked.replace(alone, (_all, before: string) => `${before}${KEPT}${i}${KEPT}`);
  });
  const told = masked.replace(QUOTED_PATH, PATH_STAND_IN).replace(BARE_PATH, `$1${PATH_STAND_IN}`);
  return kept.length === 0 ? told : told.replace(new RegExp(`${KEPT}(\\d+)${KEPT}`, 'g'), (_all, i: string) => kept[Number(i)]);
}

/** The text of a caught value for an answer: `getErrorMessage` without any place on disk. Log the error itself beside it. */
export function publicErrorMessage(error: unknown, fallback?: string): string {
  return withoutDiskPaths(getErrorMessage(error, fallback));
}

/** The system's code for the failure (`EACCES`, `ENOSPC`), or null when it carries none. */
export function systemErrorCode(error: unknown): string | null {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' && /^E[A-Z0-9]+$/.test(code) ? code : null;
}

/**
 * A progress event for a stream, its `error` and each of its `errors` without
 * a place on disk. For the streams that send their own events rather than
 * frames (the AI Wizard, the AI import, the character optimizer).
 */
export function withPublicErrors<E extends object>(event: E): E {
  const { error, errors } = event as { error?: unknown; errors?: unknown };
  const out: Record<string, unknown> = {};
  if (typeof error === 'string') out.error = withoutDiskPaths(error);
  if (errors && typeof errors === 'object' && !Array.isArray(errors)) {
    out.errors = Object.fromEntries(
      Object.entries(errors).map(([key, value]) => [key, typeof value === 'string' ? withoutDiskPaths(value) : value]),
    );
  }
  return Object.keys(out).length > 0 ? { ...event, ...out } : event;
}
