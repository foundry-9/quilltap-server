/**
 * Reading a `state.json` body — the one rule for what counts as a usable one.
 *
 * The project, group and General stores each keep their tier of the state
 * cascade as a root-level `state.json`, and the file is hand-editable in the
 * Scriptorium. Three readers need the same verdict on its body: the
 * project/group store overlay (`lib/database/document-store-overlay.ts`), the
 * General state reader (`lib/mount-index/general-state.ts`) and the Almanack's
 * content-problems check, which lists the bodies the other two quietly treat
 * as empty. All three classify through {@link readStateJsonBody}, so they can
 * never disagree about which file is broken.
 *
 * Pure: no logging, no I/O. Each caller decides what a verdict
 * means for it (the readers fall back to `{}` and warn; the Almanack reports).
 *
 * @module lib/utils/state-json
 */

import { getErrorMessage } from '@/lib/error-utils';

/** The verdict on one `state.json` body. */
export type StateJsonReading =
  /** Parsed to a JSON object (a `null` body reads as the empty object). */
  | { kind: 'ok'; state: Record<string, unknown> }
  /** Valid JSON, but not an object: an array, a string, a number or a boolean. */
  | { kind: 'not-object'; value: unknown }
  /** Not valid JSON at all — JSON5 with an unquoted key, a trailing comma, a half-written file. */
  | { kind: 'unparseable'; error: string };

/**
 * Classify a `state.json` body. `JSON.parse` is the only parser: a body that
 * needs a laxer one (JSON5, comments) is unparseable here because it is
 * unparseable to every reader of state.
 */
export function readStateJsonBody(raw: string): StateJsonReading {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return { kind: 'unparseable', error: getErrorMessage(error) };
  }
  if (parsed === null) return { kind: 'ok', state: {} };
  if (typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { kind: 'not-object', value: parsed };
  }
  return { kind: 'ok', state: parsed as Record<string, unknown> };
}

/**
 * A `state.json` body the readers treat as empty but that is not empty: the
 * raw text and why it could not be used (#700). The State dialog shows the
 * raw text so the user can fix it, instead of `{}` that a save would write
 * over the file.
 */
export interface UnreadableStateJson {
  raw: string;
  error: string;
}

/**
 * {@link readStateJsonBody}'s verdict as "is this body unreadable?": `null`
 * for a missing body or a usable one, otherwise the raw text and the reason.
 * A valid body that is not an object counts as unreadable too: every reader
 * of state treats it as empty, and saving `{}` over it would lose it.
 */
export function findUnreadableStateJson(raw: string | null | undefined): UnreadableStateJson | null {
  if (raw === null || raw === undefined) return null;
  const reading = readStateJsonBody(raw);
  if (reading.kind === 'ok') return null;
  return {
    raw,
    error: reading.kind === 'unparseable' ? reading.error : 'state.json is valid JSON but not an object',
  };
}
