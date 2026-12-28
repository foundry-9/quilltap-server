/**
 * SQLite error classification
 *
 * Dependency-free predicates for the driver errors that callers legitimately
 * *recover* from rather than propagate. Kept out of the repositories barrel (and
 * free of any import at all) so both the database layer and the background-job
 * write applier can use one definition.
 */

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
