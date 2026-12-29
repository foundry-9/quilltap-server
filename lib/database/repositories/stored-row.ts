/**
 * A stored row that does not fit its schema, as an error that names it.
 *
 * @module database/repositories/stored-row
 */

import { z } from 'zod';
import { logger } from '@/lib/logger';
import { loggedUnreadable } from '../log-unreadable';
import { InvalidRowError } from '../repository-errors';
import { getErrorMessage } from '@/lib/error-utils';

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
    throw invalidRow(collection, row, error);
  }
}

/** The error for a stored row its schema refuses, logged. */
function invalidRow(collection: string, row: unknown, error: z.ZodError): InvalidRowError {
  const id = (row as { id?: unknown } | null | undefined)?.id;
  const issues = error.issues
    .slice(0, ISSUES_NAMED)
    .map((issue) => `${issue.path.map(String).join('.') || '(row)'}: ${issue.message}`);
  const rowId = typeof id === 'string' ? id : null;
  return loggedUnreadable(new InvalidRowError(collection, rowId, issues), 'A stored row does not fit its schema', { collection, id: rowId, issues });
}

/** An update of a stored row: the row as read, the caller's patch, and the two laid together. */
export interface RowMerge {
  stored: object;
  patch: object;
  merged: unknown;
}

/**
 * Run `parse` over a stored row with a patch laid over it. The merged row must
 * be valid; the stored one need not be, so a patch that repairs it lands. A
 * refusal says whose fault it is: the patch's is the schema's own `ZodError`,
 * about the fields the patch names, and the stored row's is an
 * {@link InvalidRowError}. When both are at fault it is the patch's, because
 * that is the one the caller can do something about.
 */
export function parseMerged<T>(collection: string, { stored, patch, merged }: RowMerge, parse: (row: unknown) => T): T {
  try {
    return parse(merged);
  } catch (error) {
    if (!(error instanceof z.ZodError)) throw error;
    // An update keeps the stored id and creation date, whatever the patch says.
    const named = new Set(Object.keys(patch).filter((field) => field !== 'id' && field !== 'createdAt'));
    const ofPatch = error.issues.filter((issue) => named.has(String(issue.path[0])));
    // With no named field at fault, a sound stored row was made unsound by the
    // patch all the same (a rule over several fields).
    if (ofPatch.length === 0 && !isSound(stored, parse)) throw invalidRow(collection, stored, error);
    const refusal = ofPatch.length > 0 && ofPatch.length < error.issues.length ? new z.ZodError(ofPatch) : error;
    logger.error('Data validation failed', { collection, error: getErrorMessage(refusal) });
    throw refusal;
  }
}

/**
 * The columns an update of a stored row writes: those its patch names, with the
 * values of the validated row, so that a schema's transforms and defaults apply
 * to them. Any other column may have a newer value than the row the update
 * read, and must not be written back. A field named with no value is cleared.
 * The id and the creation date are never written, nor is a key that validation
 * dropped.
 *
 * @param validated The merged row, as {@link parseMerged} answers it, in its stored form
 */
export function namedColumns(validated: object, patch: object): Record<string, unknown> {
  const columns: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(validated)) {
    if (field in patch && field !== 'id' && field !== 'createdAt') columns[field] = value ?? null;
  }
  return columns;
}

function isSound(stored: object, parse: (row: unknown) => unknown): boolean {
  try {
    parse(stored);
    return true;
  } catch (error) {
    if (!(error instanceof z.ZodError)) throw error;
    return false;
  }
}
