/**
 * Shared cursor context for the composer's inline typeaheads.
 *
 * The `:` / `\` character typeahead and the `@` mention typeahead ask the same
 * two questions of the editor before opening a menu — what text precedes the
 * cursor, and is the trigger glued to the previous inline run — so they share
 * one answer rather than keeping copies that drift.
 *
 * @module components/chat/lexical/typeahead/trigger-context
 */

// Moved to `lib/editor/lexical/trigger-context.ts`, which the Angular editor shares (5.0 port, A7).
export { $isGluedToPreviousRun, $textBeforeCursor } from '@/lib/editor/lexical/trigger-context'
