/**
 * The errors that say "something is there, or may be there, and could not be
 * read". One vocabulary for the repositories, the stores and the settings, so
 * that no caller has to guess whether an empty answer was a failed one
 * (docs/developer/features/refactor-5-1-strict-reads.md §5.1).
 *
 * No imports, so every layer can use it. {@link isUnreadableError} looks at a
 * property and not at the class: the development server can evaluate this
 * module twice.
 *
 * @module database/repository-errors
 */

/** Something is there, or may be there, and could not be read. Never "absent". */
export abstract class UnreadableError extends Error {
  readonly unreadable = true as const;
  abstract readonly code: string;
}

/** The text of a cause; empty when it has none. */
function causeText(cause: unknown): string {
  const message = typeof cause === 'object' && cause !== null ? (cause as { message?: unknown }).message : cause;
  return typeof message === 'string' ? message : '';
}

/** The read itself failed: a locked, damaged or unopened database. */
export class RepositoryReadError extends UnreadableError {
  readonly code = 'READ_FAILED' as const;

  constructor(
    readonly collection: string,
    /** What was being read, as the log says it ("Error finding entity by ID"). */
    readonly operation: string,
    options: { cause: unknown },
  ) {
    const why = causeText(options.cause);
    super(`${operation} (${collection})${why ? `: ${why}` : ''}`, options);
    this.name = 'RepositoryReadError';
  }
}

/** The row is there and does not fit its schema. */
export class InvalidRowError extends UnreadableError {
  readonly code = 'INVALID_ROW' as const;

  constructor(
    readonly collection: string,
    /** The row's id; null when it has none that can be read. */
    readonly id: string | null,
    /** Field paths and what is wrong with each. Never a stored value: this is logged. */
    readonly issues: string[],
  ) {
    super(`The stored row ${id ?? '(no id)'} of ${collection} is damaged: ${issues.join('; ')}`);
    this.name = 'InvalidRowError';
  }
}

/**
 * One stored column of a row cannot be decoded: JSON that does not parse,
 * compressed text or a vector whose bytes are damaged. The row does not fit, so
 * it is an {@link InvalidRowError} in every way, with the column's name beside it.
 */
export class UnreadableColumnError extends InvalidRowError {
  constructor(
    table: string,
    readonly column: string,
    id: string | null,
    /** What is wrong with the stored form. Never the value, and never a parser's message, which quotes it. */
    why: string,
  ) {
    super(table, id, [`${column}: ${why}`]);
    this.name = 'UnreadableColumnError';
  }
}

/**
 * A database that is degraded or was never opened. It is thrown by whatever
 * hands out the connection, for a read and a write alike; a read that meets it
 * throws a {@link RepositoryReadError} with this as its cause.
 */
export class DatabaseUnavailableError extends Error {
  readonly code = 'DATABASE_UNAVAILABLE' as const;

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'DatabaseUnavailableError';
  }
}

/** What was to be updated is not there: somebody deleted it since it was read. */
export class RowGoneError extends Error {
  readonly code = 'ROW_GONE' as const;

  /** @param what the record as a person would name it ("The character") */
  constructor(readonly what: string) {
    super(`${what} is no longer there, so nothing was changed`);
    this.name = 'RowGoneError';
  }
}

/** True for a {@link RowGoneError}, whichever copy of the module made it. */
export function isRowGoneError(error: unknown): error is RowGoneError {
  return hasCode(error, 'ROW_GONE');
}

/**
 * What an update answered, or a {@link RowGoneError} when it answered null:
 * a repository's update answers null only for a row that is not there. For a
 * caller with no answer of its own to give for that; one that has (a 404, a
 * count, a result that says so) looks at the null itself. Nobody drops it:
 * `updated-row-looked-at.test.ts`. The `undefined` of a write buffered in the
 * job child passes, because nobody knows yet.
 */
export function stillThere<T>(answer: T | null, what: string): T {
  if (answer === null) throw new RowGoneError(what);
  return answer;
}

const hasCode = (error: unknown, code: string): boolean =>
  typeof error === 'object' && error !== null && (error as { code?: unknown }).code === code;

/** True for every {@link UnreadableError}, whichever copy of the module made it. */
export function isUnreadableError(error: unknown): error is UnreadableError {
  return typeof error === 'object' && error !== null && (error as { unreadable?: unknown }).unreadable === true;
}

/** True for a {@link RepositoryReadError} itself, whichever copy of the module made it: its message is for the log. */
export function isRepositoryReadError(error: unknown): error is RepositoryReadError {
  return isUnreadableError(error) && error.name === 'RepositoryReadError';
}

/** True for an {@link InvalidRowError}, whichever copy of the module made it. */
export function isInvalidRowError(error: unknown): error is InvalidRowError {
  return isUnreadableError(error) && hasCode(error, 'INVALID_ROW');
}

/** True for a {@link DatabaseUnavailableError}, whichever copy of the module made it. */
export function isDatabaseUnavailableError(error: unknown): error is DatabaseUnavailableError {
  return hasCode(error, 'DATABASE_UNAVAILABLE');
}

/**
 * True when the database could not answer, so nothing is known about the row
 * asked for and asking again may do. Code that passes over one row it cannot
 * use (a broken vault, a damaged row) throws this on: it is about every row.
 */
export function isReadFailure(error: unknown): boolean {
  return isDatabaseUnavailableError(error) || (isUnreadableError(error) && hasCode(error, 'READ_FAILED'));
}

/**
 * True when a schema refused a value handed to it: a `ZodError`, told by its
 * name because this module imports nothing. A stored row that does not fit is
 * an {@link InvalidRowError} and not one of these.
 */
export function isSchemaError(error: unknown): error is { issues?: unknown } {
  const { name } = (error ?? {}) as { name?: unknown };
  return name === 'ZodError' || name === '$ZodError';
}

/**
 * True when the data is at fault and not the read or the write: a schema
 * refused a payload, or a stored row. Code that has called a repository asks
 * this, never `instanceof ZodError`, which misses the stored row.
 */
export function isRefusedBySchema(error: unknown): boolean {
  return isSchemaError(error) || isInvalidRowError(error);
}
