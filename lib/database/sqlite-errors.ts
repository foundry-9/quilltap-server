/**
 * SQLite error classification
 *
 * Dependency-free predicates for the driver errors that callers legitimately
 * *recover* from rather than propagate, and the one classification `safeQuery`
 * decides by. Kept out of the repositories barrel (its two imports have none of
 * their own) so both the database layer and the background-job write applier
 * can use one definition.
 */

import { isQueryTranslationError } from './query-translation-error';
import { isDatabaseUnavailableError } from './repository-errors';

const codeOf = (err: unknown): string | null => {
  const code = err && typeof err === 'object' ? (err as { code?: unknown }).code : null;
  return typeof code === 'string' ? code : null;
};

/** The message of an error object: all that is left of a wrapped or re-thrown one. */
const messageOf = (err: unknown): string => {
  const message = err && typeof err === 'object' ? (err as { message?: unknown }).message : null;
  return typeof message === 'string' ? message : '';
};

/**
 * True when `err` says that a row with this unique or primary key is already
 * there: "somebody else got here first".
 *
 * Recovering from one is only ever correct when the losing writer can resolve
 * the *winning* row afterwards — a find-or-create chokepoint, or the applier's
 * cross-job folder reconcile. A NOT NULL, CHECK, foreign-key or trigger
 * failure is not one: no other writer won, and there is no row to resolve to.
 * For "is this row at fault?" ask {@link isConstraintError}.
 */
export function isUniqueConstraintError(err: unknown): boolean {
  const code = codeOf(err);
  if (code === 'SQLITE_CONSTRAINT_UNIQUE' || code === 'SQLITE_CONSTRAINT_PRIMARYKEY') return true;
  return /UNIQUE constraint failed/i.test(messageOf(err));
}

/**
 * True when `err` is a constraint of any kind refusing the row: the row is at
 * fault, and not the write (a full disk, a locked file). For a caller that
 * reports the row and goes on with the next one.
 */
export function isConstraintError(err: unknown): boolean {
  return Boolean(codeOf(err)?.startsWith('SQLITE_CONSTRAINT')) || /\bconstraint failed\b/i.test(messageOf(err));
}

/** What a failure says about who is at fault. */
export type DatabaseErrorClass = 'environment' | 'constraint' | 'programming';

/** The result codes that mean the database could not answer. Their extended codes begin with them. */
const ENVIRONMENT_CODES = [
  'SQLITE_BUSY', 'SQLITE_LOCKED', 'SQLITE_IOERR', 'SQLITE_CORRUPT', 'SQLITE_NOTADB', 'SQLITE_CANTOPEN',
  'SQLITE_FULL', 'SQLITE_PROTOCOL', 'SQLITE_NOMEM', 'SQLITE_INTERRUPT', 'SQLITE_SCHEMA',
];

/** The result codes that mean the statement or the call is wrong. */
const PROGRAMMING_CODES = ['SQLITE_ERROR', 'SQLITE_MISUSE', 'SQLITE_RANGE', 'SQLITE_READONLY'];

/**
 * Failures of the database that carry a code, or a class, that says otherwise:
 * - "no such table": a table that is still made on first use (the LLM logs), or
 *   a damaged database. SQLite calls it a `SQLITE_ERROR`.
 * - "malformed JSON": a stored JSON column is damaged. A `SQLITE_ERROR` too.
 * - a closed handle: the driver throws a `TypeError`.
 */
const ENVIRONMENT_MESSAGE = /\bno such table\b|\bmalformed JSON\b|database connection is not open/i;

const isOneOf = (code: string | null, codes: readonly string[]): boolean =>
  code !== null && codes.some((base) => code === base || code.startsWith(`${base}_`));

/**
 * Whose fault a failure is:
 * - `environment`: the database could not answer (locked, damaged, not open).
 *   The only class that may ever be answered with a fallback.
 * - `constraint`: a constraint refused the row ({@link isConstraintError}).
 * - `programming`: the statement or the call is wrong. Never an answer.
 * - `null`: something else, such as a refusal by the domain, or a bare `Error`.
 */
export function classifyDatabaseError(error: unknown): DatabaseErrorClass | null {
  if (isDatabaseUnavailableError(error)) return 'environment';
  if (isQueryTranslationError(error)) return 'programming';
  if (isConstraintError(error)) return 'constraint';
  const code = codeOf(error);
  if (isOneOf(code, ENVIRONMENT_CODES) || ENVIRONMENT_MESSAGE.test(messageOf(error))) return 'environment';
  if (isOneOf(code, PROGRAMMING_CODES)) return 'programming';
  // A mistake in our own code, or a value the driver cannot bind.
  const name = error && typeof error === 'object' ? (error as { name?: unknown }).name : null;
  return name === 'TypeError' || name === 'RangeError' ? 'programming' : null;
}
