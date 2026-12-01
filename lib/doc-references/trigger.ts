/**
 * Composer document references — trigger detection (pure logic).
 *
 * `#` opens the document menu only where `findTrigger`'s opener rule allows —
 * the start of a run, after whitespace, or after an opening bracket or quote —
 * and only once a character of a file name follows it. So a Markdown heading
 * (`# Title`), a bare `#`, `##`, `C#` and `issue#4` all type as they always
 * have. A space ends the query: the menu matches file names and paths, and a
 * path is typed with `/`, not spaces.
 *
 * @module lib/doc-references/trigger
 */

import { findTrigger } from '../char-insert/trigger';
import type { TriggerConfig, TriggerMatch } from '../char-insert/types';

export const DOC_REFERENCE_TRIGGER: TriggerConfig = {
  opener: '#',
  // Letters and digits of any script, plus what joins a file name and a path.
  queryPattern: /[\p{L}\p{N}_.\-/]/u,
  // `#` alone, and `# ` at the start of a line, are never a query.
  minQueryLength: 1,
  // Longer than any sensible fragment; pasted text must not hold a menu open.
  maxQueryLength: 64,
  closer: null,
  // Matching is case-insensitive on the server; the query is shown as typed.
  lowercaseQuery: false,
};

/** Find the active `#query` in the text before the cursor, or null. */
export function findDocReferenceTrigger(textBefore: string): TriggerMatch | null {
  return findTrigger(textBefore, DOC_REFERENCE_TRIGGER);
}
