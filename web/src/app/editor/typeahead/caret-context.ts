/**
 * What the editor's inline typeaheads (`:` and `\`, `@`, `/`, `#`) ask of the
 * caret before opening a menu: the port of `$textBeforeCursor` and
 * `$isGluedToPreviousRun` (`components/chat/lexical/typeahead/trigger-context.ts`).
 *
 * React's typeaheads read the caret's own Lexical text node, which is one run
 * of one formatting, and then ask whether an opener at that run's very start
 * is glued to the run before it. This reads the same things from ProseMirror:
 * the caret's run (`runBeforeCaret`, `../code-context`) and the text of the
 * inline node before it, as Lexical's `getTextContent()` would give it. A
 * trigger therefore never spans two runs, exactly as in React.
 */

import type { Node as PMNode } from 'prosemirror-model';
import { TextSelection, type EditorState } from 'prosemirror-state';

import { formatDocReference } from '@/lib/chat/parse-doc-references';
import type { TriggerConfig } from '@/lib/char-insert/types';
import { openerGluedTo } from '@/lib/editor/typeahead-context';

import { isInCodeContext, runBeforeCaret } from '../code-context';

export interface CaretContext {
  /** The caret's own run of text, as far as the caret. */
  text: string;
  /** The document position of the run's first character. */
  start: number;
  /**
   * The text of the inline node before the run, or null when the run has none
   * (it starts its block, or its link). An offset in `text` plus `start` is a
   * document position.
   */
  previousText: string | null;
  /** Whether the run begins a line of its block: nothing before it, or a line break. */
  startsLine: boolean;
}

/**
 * An inline node's text as Lexical's `getTextContent()` reads it: a line break
 * is a newline, and a document reference is its Markdown.
 */
export function inlineText(node: PMNode): string {
  if (node.isText) return node.text ?? '';
  if (node.type.name === 'line_break') return '\n';
  if (node.type.name === 'doc_ref') {
    return formatDocReference({
      uri: node.attrs['uri'] as string,
      displayName: node.attrs['displayName'] as string,
    });
  }
  return '';
}

/** A block's text, its lines separated by newlines (Lexical's `getTextContent()` of a paragraph). */
export function blockLinesText(block: PMNode): string {
  let text = '';
  block.forEach((child) => {
    text += inlineText(child);
  });
  return text;
}

/**
 * The caret's run and what is before it, or null in every position a typing
 * aid must stay out of: a selection that is not a caret, a fenced code block,
 * inline code, or a caret with no text before it.
 */
export function caretContext(state: EditorState): CaretContext | null {
  const { selection } = state;
  if (!(selection instanceof TextSelection) || !selection.empty) return null;
  if (isInCodeContext(state)) return null;

  const run = runBeforeCaret(selection.$from);
  if (!run) return null;

  const start = selection.from - run.text.length;
  const previous = state.doc.resolve(start).nodeBefore;

  // In Lexical a link is an element, so the text that opens one has no
  // sibling before it, whatever precedes the link.
  const link = run.marks.find((mark) => mark.type.name === 'link');
  if (link && !(previous && link.isInSet(previous.marks))) {
    return { text: run.text, start, previousText: null, startsLine: false };
  }

  return {
    text: run.text,
    start,
    previousText: previous ? inlineText(previous) : null,
    startsLine: previous === null || previous.type.name === 'line_break',
  };
}

/**
 * Whether an opener at offset `start` of the run is glued to the run before
 * it: `**bold**:smi` must not open a menu. Only an opener at the run's very
 * start can be; the rule is `openerGluedTo` (`lib/editor/typeahead-context.ts`).
 */
export function gluedToPreviousRun(context: CaretContext, start: number, config?: TriggerConfig): boolean {
  if (start !== 0 || context.previousText === null) return false;
  return openerGluedTo(context.previousText, config);
}
