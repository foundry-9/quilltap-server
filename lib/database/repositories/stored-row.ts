/**
 * A stored row that does not fit its schema, as an error that names it.
 *
 * @module database/repositories/stored-row
 */

import { z } from 'zod';
import { loggedUnreadable } from '../log-unreadable';
import { InvalidRowError } from '../repository-errors';

/** How many of a row's faults are named; one bad list can have thousands. */
const ISSUES_NAMED = 20;

/**
 * Run `parse` over a row as it was read. When its schema refuses the row, that
 * is logged once and thrown as an {@link InvalidRowError}, never as a
 * `ZodError`: the middleware answers one of those with a 400, and nobody's
 * request is at fault.
 */
export function parseStored<T>(collection: string, row: unknown, parse: (row: unknown) => T): T {
  try {
    return parse(row);
  } catch (error) {
    if (!(error instanceof z.ZodError)) throw error;
    const id = (row as { id?: unknown } | null | undefined)?.id;
    const issues = error.issues
      .slice(0, ISSUES_NAMED)
      .map((issue) => `${issue.path.map(String).join('.') || '(row)'}: ${issue.message}`);
    const rowId = typeof id === 'string' ? id : null;
    throw loggedUnreadable(new InvalidRowError(collection, rowId, issues), 'A stored row does not fit its schema', { collection, id: rowId, issues });
  }
}
