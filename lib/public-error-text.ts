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
 *   refusal, "Invalid backup: …"): the message without any place on disk, and a
 *   value that does not fit its schema told by field and reason;
 * - {@link systemErrorCode} where only the fact is: `serverFailure`
 *   (`lib/api/responses.ts`) adds it to a plain sentence.
 *
 * `lib/api/responses.ts` and `encodeFrame` run what they send through
 * {@link withoutDiskPaths} as well, so a message that missed this door still
 * names no path.
 *
 * A path goes in two steps. First **by value**: the folders this process works
 * in are registered with {@link registerDiskRoots} (the instance, the home and
 * temporary folders, every folder-backed store: `lib/paths/disk-roots.ts`), and
 * a path under one goes wherever it lies. Then **by shape**, for a path under
 * no known folder.
 *
 * Pure text: it reads no path and no environment itself; what it needs is
 * registered with it.
 */

import { getErrorMessage } from '@/lib/error-utils';
import { isDatabaseUnavailableError, isInvalidRowError, isRepositoryReadError, isSchemaError } from '@/lib/database/repository-errors';
import { processSingleton } from '@/lib/utils/process-singleton';

/** What stands where a path was. */
export const PATH_STAND_IN = 'a path on the server';

// ============================================================================
// Known folders
// ============================================================================

interface DiskRoots {
  roots: Set<string>;
  /** Matches any form of any root; rebuilt after a registration. */
  matcher: RegExp | null;
}

const known = processSingleton<DiskRoots>('public-error-text.disk-roots', () => ({ roots: new Set(), matcher: null }));

/**
 * Tell this process a folder whose path no answer may name. A relative path
 * and the root of a disk are not folders to hide and are left out.
 *
 * @returns the ones that were new
 */
export function registerDiskRoots(paths: readonly (string | null | undefined)[]): string[] {
  const added: string[] = [];
  for (const given of paths) {
    const root = given?.trim().replace(/[/\\]+$/, '') ?? '';
    if (!/^(?:\/[^/]|[A-Za-z]:[/\\]|\\\\)/.test(root) || known.roots.has(root)) continue;
    known.roots.add(root);
    added.push(root);
  }
  if (added.length > 0) known.matcher = null;
  return added;
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A root as it is written plainly, inside JSON, and in a `file://` address. */
function writtenForms(root: string): string[] {
  const slashed = root.replace(/\\/g, '/');
  // As `pathToFileURL` writes it: each name encoded, a drive's colon left.
  const inUrl = slashed.split('/').map((name) => encodeURIComponent(name).replace(/^([A-Za-z])%3A$/, '$1:')).join('/');
  const forms = [root, JSON.stringify(root).slice(1, -1), root.replace(/\//g, '\\/'), inUrl];
  if (slashed !== root) forms.push(slashed);
  return forms;
}

/**
 * What may stand before a path: the start, `file://`, an escaped line break in
 * JSON, or a character no path or address goes on from. Not a lookbehind,
 * which older Safari cannot read.
 */
const BEFORE = String.raw`(^|file:\/\/\/?|\\[nrt]|[^\w./~%\\-])`;

/** The end of a root: a separator, the end, or a character no name goes on with. */
const ROOT_END = String.raw`(?=[/\\]|$|\.(?:\s|$)|[^\w.%-])`;

function rootMatcher(): RegExp | null {
  if (known.roots.size === 0) return null;
  if (!known.matcher) {
    const forms = [...new Set([...known.roots].flatMap(writtenForms))].sort((a, b) => b.length - a.length);
    known.matcher = new RegExp(`${BEFORE}(?:${forms.map(escapeRegExp).join('|')})${ROOT_END}`, 'gim');
  }
  return known.matcher;
}

// ============================================================================
// Shapes
// ============================================================================

/** The system calls Node names in a filesystem error. */
const SYSTEM_CALLS =
  'access|chmod|chown|close|copyfile|cp|fchmod|fchown|fdatasync|fstat|fsync|ftruncate|futime|lchown|link|lstat|lutime|mkdir|mkdtemp|open|opendir|read|readdir|readlink|realpath|rename|rm|rmdir|scandir|spawn|stat|statfs|symlink|truncate|unlink|unwatch|utime|watch|write';

/** Node's own wording for a failed system call on a file, up to the opening quote: `CODE: reason, syscall '`. */
const SYSTEM_CALL_FAILURE = new RegExp(String.raw`\b(E(?:2BIG|[A-Z]{2,}\d*)): ([^\n,]*), (?:${SYSTEM_CALLS}) (?=['"])`, 'g');

/** Folders found at the root of a disk. A closed list, so that an address (`/v1/chat/completions`) is left alone. */
const TOP_FOLDERS =
  'Applications|Library|System|Users|Volumes|app|config|data|etc|home|media|mnt|nix|opt|private|proc|root|run|srv|storage|tmp|usr|var|volume\\d+|workspaces?';

/**
 * How a path under no known folder begins: `file://`; a folder of
 * {@link TOP_FOLDERS}; `~/`; `../`; a Windows drive, network share or device
 * path; `//host/share`; and any absolute path that ends in a file name with an
 * extension.
 */
const SHAPE_STARTS = new RegExp(
  `(^|\\\\[nrt]|[^\\w./~%\\\\:-]|:(?!//))(?:${[
    String.raw`file:\/\/\/?(?=[\w/%])`,
    String.raw`\/(?:${TOP_FOLDERS})\/(?=[^\s/])`,
    String.raw`~[/\\]`,
    String.raw`(?:\.\.[/\\])+`,
    String.raw`[A-Za-z]:[/\\](?!\/)`,
    String.raw`\\\\(?:\\\\)?[?.\w][\w.$-]*[/\\]`,
    String.raw`\/\/[\w.-]+\/[\w$.-]+\/`,
    String.raw`\/(?=[^\s/'"\`<>|:]+(?:\/[^\s/'"\`<>|:]+)*\/[^\s/'"\`<>|:]*\.[A-Za-z][A-Za-z0-9]{0,7}(?![\w/]))`,
  ].join('|')})`,
  'gm',
);

/** Any absolute path straight after a system call's name, or after what SQLite and Node say of a file they could not open. */
const CALLED_ON = new RegExp(
  `((?:^|[^\\w/])(?:${SYSTEM_CALLS}|unable to open database file:?|->|Cannot find module|no such file(?: or directory)?:?) (?:\\\\?["'\`])?)\\/(?=[^\\s/])`,
  'gm',
);

/** A request line's address is not a file, however it begins. */
const HTTP_VERB = /\b(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)\s+$/;

// ============================================================================
// Where a path ends
// ============================================================================

const QUOTES = `'"\``;

/** The end of a file name that carries its extension. */
const NAMED_FILE_END = /\.[A-Za-z][A-Za-z0-9]{0,7}(?=[\s,;:)\]}'"]|\.(?:\s|$)|$)/;

/** Where an unquoted path has run into the sentence round it. */
const SENTENCE_GOES_ON = /:\s|;\s|[)\]}](?=[\s,.;:]|$)|\s->|\s+\(|\\[nrt"]|\s+\w+:$/;

/** A word that, after a name with no extension, belongs to the sentence and not to the name. */
const SENTENCE_WORD =
  /\s(?:E[A-Z]{3,}\d*|is|was|are|were|has|have|had|does|did|do|not|cannot|could|can't|failed|because|already|exists|exited|missing|now|gave|returned|timed|while|when|which|that|but|after|before|exceeds|contains)\b/;

/** The index in `text` of the quote that closes one opened with `quote` before `from`, or -1. An apostrophe inside a name does not close it. */
function closingQuote(text: string, from: number, lineEnd: number, quote: string): number {
  for (let i = text.indexOf(quote, from); i !== -1 && i < lineEnd; i = text.indexOf(quote, i + 1)) {
    const after = text[i + 1] ?? '';
    if (/\w/.test(after)) continue;
    // `'/a/The Smiths' Files/x.md'`: more of the path follows, then its real closing quote.
    const next = text.indexOf(quote, i + 1);
    if (after === ' ' && next !== -1 && next < lineEnd && !/[/~\\]/.test(text[next + 1] ?? '') && /^ [^'"`/\\]*[/\\][^'"`]*$/.test(text.slice(i + 1, next))) continue;
    return i;
  }
  return -1;
}

/** Where an unquoted path that has been read up to `from` ends. */
function bareEnd(text: string, from: number, lineEnd: number): number {
  let at = from;
  for (;;) {
    let sep = at;
    while (sep < lineEnd && !/[/\\"`<>|]/.test(text[sep])) sep++;
    const segment = text.slice(at, sep);
    const more = sep < lineEnd && /[/\\]/.test(text[sep]) && !/^\\[nrt"]/.test(text.slice(sep, sep + 2));

    // `My.app/…`: a folder's name, not the file.
    const named = NAMED_FILE_END.exec(segment);
    const file = named && !(more && named.index + named[0].length === segment.length) ? named : null;
    const sentence = SENTENCE_GOES_ON.exec(segment);
    const fileEnd = file ? file.index + file[0].length : -1;
    if (sentence && (fileEnd === -1 || sentence.index < fileEnd)) return at + sentence.index;
    if (fileEnd !== -1) return at + fileEnd;
    if (more) {
      // A space before the separator starts another path: `… to /srv/b`.
      const another = /(?:\s+\S+)?\s+$/.exec(segment);
      if (another) return at + another.index;
      at = sep + 1;
      continue;
    }
    // The last name. With no extension to end it, it goes on until the sentence plainly does.
    const word = SENTENCE_WORD.exec(segment);
    const comma = /,\s|\s'|'(?!\w)/.exec(segment);
    const stops = [word?.index, comma?.index].filter((n): n is number => n !== undefined);
    const last = segment.slice(0, stops.length > 0 ? Math.min(...stops) : undefined);
    return at + last.replace(/[\s.,;:)\]}']+$/, '').length;
  }
}

/** Every path `starts` finds, up to its end, replaced by {@link PATH_STAND_IN}, its own quotes with it. */
function replaceFrom(text: string, starts: RegExp, isAddress: (before: string, match: string) => boolean): string {
  starts.lastIndex = 0;
  let out = '';
  let done = 0;
  for (let m = starts.exec(text); m; m = starts.exec(text)) {
    if (m[0] === '') {
      starts.lastIndex++;
      continue;
    }
    const before = /^file:/i.test(m[1]) ? '' : m[1];
    const start = m.index + before.length;
    if (isAddress(text.slice(Math.max(0, start - 12), start), m[0].slice(before.length))) continue;
    const newline = text.indexOf('\n', start);
    const lineEnd = newline === -1 ? text.length : newline;
    const read = m.index + m[0].length;

    const quote = text[start - 1] ?? '';
    const close = quote !== '' && QUOTES.includes(quote) ? closingQuote(text, read, lineEnd, quote) : -1;
    let from = start;
    let end: number;
    if (close === -1) {
      // Straight after a known folder with no separator, the folder is the whole of it.
      end = /[/\\]/.test(text[read - 1]) || /[/\\]/.test(text[read] ?? '') ? bareEnd(text, read, lineEnd) : read;
    } else if (/[\\:,[{]/.test(text[start - 2] ?? '')) {
      // Inside JSON: the quotes stay, so the text still parses.
      end = text[close - 1] === '\\' ? close - 1 : close;
    } else {
      from = start - 1;
      end = close + 1;
    }
    out += text.slice(done, Math.max(done, from)) + PATH_STAND_IN;
    done = end;
    starts.lastIndex = Math.max(end, m.index + 1);
  }
  return out + text.slice(done);
}

/**
 * `text` with a failed system call told by its reason and code, and not by the
 * file it was made on. Only Node's own wording is one: `CODE: reason, syscall
 * 'path'`, with ` -> 'path'` for a rename.
 */
export function withoutSystemCallPaths(text: string): string {
  SYSTEM_CALL_FAILURE.lastIndex = 0;
  let out = '';
  let done = 0;
  for (let m = SYSTEM_CALL_FAILURE.exec(text); m; m = SYSTEM_CALL_FAILURE.exec(text)) {
    const newline = text.indexOf('\n', m.index);
    const lineEnd = newline === -1 ? text.length : newline;
    let at = m.index + m[0].length;
    let close = closingQuote(text, at + 1, lineEnd, text[at]);
    if (close === -1) continue;
    while (/^ -> ['"]/.test(text.slice(close + 1, close + 6))) {
      at = close + 5;
      const next = closingQuote(text, at + 1, lineEnd, text[at]);
      if (next === -1) break;
      close = next;
    }
    out += `${text.slice(done, m.index)}${m[2]} (${m[1]})`;
    done = close + 1;
    SYSTEM_CALL_FAILURE.lastIndex = done;
  }
  return out + text.slice(done);
}

/** Stands for a kept path while the others are taken out. */
const KEPT = '\uE000';

/** Run `clean` on `text` with each path in `keep` set aside where it stands alone. */
function keeping(text: string, keep: readonly string[], clean: (text: string) => string): string {
  const kept = [...new Set(keep)].filter((p) => p !== '' && text.includes(p)).sort((a, b) => b.length - a.length);
  if (kept.length === 0) return clean(text);
  let masked = text;
  kept.forEach((p, i) => {
    const alone = new RegExp(
      `(^|[^\\w./\\\\-])${escapeRegExp(p)}(?![\\w/\\\\-]|\\.\\w| [^\\s/\\\\]*[/\\\\])`,
      'g',
    );
    masked = masked.replace(alone, (_all, before: string) => `${before}${KEPT}${i}${KEPT}`);
  });
  return clean(masked).replace(new RegExp(`${KEPT}(\\d+)${KEPT}`, 'g'), (all, i: string) => kept[Number(i)] ?? all);
}

/** Only a one-folder root (`/data`) can be the start of a request's address. */
const underRequestVerb = (before: string, match: string): boolean =>
  HTTP_VERB.test(before) && /^\/[^/]+\/?$/.test(match);

function withoutKnownRoots(text: string): string {
  const matcher = rootMatcher();
  return matcher ? replaceFrom(text, matcher, underRequestVerb) : text;
}

/**
 * `text` without a path in a failed system call or under a folder this process
 * works in. For a refusal (a 4xx), which may speak of paths that are not on
 * this disk at all.
 *
 * @param keep - as in {@link withoutDiskPaths}
 */
export function withoutKnownPaths(text: string, keep: readonly string[] = []): string {
  return keeping(text, keep, (t) => withoutKnownRoots(withoutSystemCallPaths(t)));
}

/**
 * `text` with no path on disk in it.
 *
 * @param keep - Paths the reader sent, which may be told back: each stays
 *   where it stands alone, and goes where it is only part of a longer path.
 */
export function withoutDiskPaths(text: string, keep: readonly string[] = []): string {
  return keeping(text, keep, (t) => {
    const told = withoutKnownRoots(withoutSystemCallPaths(t));
    const shaped = replaceFrom(told, SHAPE_STARTS, (before, match) => HTTP_VERB.test(before) && match.startsWith('/'));
    return replaceFrom(shaped, CALLED_ON, () => false);
  });
}

/** How deep {@link mapStrings} looks: past any body or tool result there is, short of a cycle. */
const MAX_DEPTH = 8;

/**
 * `value` with `told` run on every string in it, through arrays and plain
 * objects. Anything else (a date, a buffer) is passed on, and so is what lies
 * deeper than any answer does, without its strings.
 */
export function mapStrings(value: unknown, told: (text: string) => string, depth = 0): unknown {
  if (typeof value === 'string') return told(value);
  if (value === null || typeof value !== 'object') return value;
  if (depth >= MAX_DEPTH) return Array.isArray(value) ? [] : {};
  if (Array.isArray(value)) return value.map((inner) => mapStrings(inner, told, depth + 1));
  const proto = Object.getPrototypeOf(value) as unknown;
  if (proto !== Object.prototype && proto !== null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, mapStrings(inner, told, depth + 1)]));
}

/** One of a schema error's issues, as far as {@link schemaErrorText} reads it. */
interface SchemaIssue {
  code?: unknown;
  path?: unknown;
  message?: unknown;
}

/** How many of a schema error's issues are told. */
const ISSUES_TOLD = 3;

/**
 * Whether an issue's message is a sentence that can be told as it is. A bracket,
 * a brace or a line break means a pattern or JSON. The schema library's own
 * messages (every code but `custom`) may quote a pattern without either.
 */
const isPlainSentence = (code: unknown, message: string): boolean =>
  message !== '' && !/[[{\n]/.test(message) && (code === 'custom' || !/\/\^|pattern\s*[:=]?\s*["'`/]/.test(message));

/** What is wrong in one issue: its own message, unless that quotes a pattern or a name out of the data. */
function issueText({ code, path, message }: SchemaIssue): string {
  const field = Array.isArray(path) ? path.map(String).join('.') : '';
  const told = code === 'unrecognized_keys'
    ? 'has a field that is not known'
    : typeof message === 'string' && isPlainSentence(code, message)
      ? message
      : 'is not in the expected form';
  return field ? `${field}: ${told}` : told;
}

/** The first few of many faults, and how many more there are. */
const firstFew = (faults: readonly string[]): string =>
  `${faults.slice(0, ISSUES_TOLD).join('; ')}${faults.length > ISSUES_TOLD ? `; and ${faults.length - ISSUES_TOLD} more` : ''}`;

/**
 * A schema error (Zod's) in a sentence: the field and the reason of the first
 * few issues. Its own message is all the issues as JSON, patterns included.
 * A stored row that is damaged says the same of itself, after its table and id.
 * Null for any other error. Told by name and shape, so that this module needs
 * no schema library, and an error from another copy of it counts too.
 */
function schemaErrorText(error: unknown): string | null {
  if (isInvalidRowError(error)) {
    return `The stored row ${error.id ?? '(no id)'} of ${error.collection} is damaged: ${firstFew(error.issues.map(storedIssueText))}`;
  }
  if (!isSchemaError(error) || !Array.isArray(error.issues)) return null;
  const listed = error.issues.filter((issue: unknown): issue is SchemaIssue => typeof issue === 'object' && issue !== null);
  return listed.length === 0 ? 'Something in it is not in the expected form' : firstFew(listed.map(issueText));
}

/** One of a damaged row's faults, which hold the field and the library's message as `field: message`. */
function storedIssueText(issue: string): string {
  const [, field, message] = /^([^:]*): ([\s\S]*)$/.exec(issue) ?? ['', '', issue];
  const code = message.startsWith('Unrecognized key') ? 'unrecognized_keys' : undefined;
  return issueText({ code, path: field === '' ? [] : [field], message });
}

/**
 * What is said of a read that a repository failed at. The error's own message
 * names a table and quotes the driver, for the log; whoever asked needs to know
 * that asking again may do.
 */
export const READ_FAILURE_TEXT = 'Something this needs could not be read just now. Try again in a moment.';

/** What is said of a database that is not open, where asking again does not help. */
export const DATABASE_UNAVAILABLE_TEXT =
  'A database this needs is not open. Restart Quilltap; if that does not help, the Database Protection help page says how to check and restore it.';

/**
 * The text of a caught value for an answer: `getErrorMessage` without any place
 * on disk, a schema error as a sentence, a repository's failed read as
 * {@link READ_FAILURE_TEXT} and a database that is not open as
 * {@link DATABASE_UNAVAILABLE_TEXT}. Another unreadable error
 * (`ReachUnreadableError`) was written to be told and keeps its sentence. Log
 * the error itself beside it.
 */
export function publicErrorMessage(error: unknown, fallback?: string, keep?: readonly string[]): string {
  if (isRepositoryReadError(error)) return READ_FAILURE_TEXT;
  if (isDatabaseUnavailableError(error)) return DATABASE_UNAVAILABLE_TEXT;
  return withoutDiskPaths(schemaErrorText(error) ?? getErrorMessage(error, fallback), keep);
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
