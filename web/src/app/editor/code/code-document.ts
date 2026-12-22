/**
 * The code editor's document, and the bridge between it and plain text
 * offsets: the counterpart of React's `components/code-editor/lexical-text.ts`.
 *
 * The document is one block of plain text. A line break is a `\n` character
 * and a tab a `\t` character in that text, nothing more, so the text the
 * editor holds is the text it was given, character for character (with every
 * `\r\n` as `\n`: `@/lib/editor/code-text`). Text offset `n` is document
 * position `n + 1`, inside the block.
 *
 * One character is not held as text: a carriage return the editor keeps (a `\r`
 * with no `\n` after it). ProseMirror reads typed text back from
 * the page, and when it does it turns every `\r` in the text it reads into
 * `\n`, so a `\r` left in a text node would be rewritten by typing beside
 * it. It is a leaf node of its own instead, one position wide like any
 * character, whose text is `\r`: the offsets, the text and what is drawn are
 * unchanged, and nothing but deleting it can change it.
 *
 * Every command the editor adds (indent, outdent, Enter, insert at the
 * cursor, reveal a line) is worked out on the text by `@/lib/editor/code-text`
 * and applied here.
 */

import { Fragment, Schema, type Node as PMNode } from 'prosemirror-model';
import { TextSelection, type EditorState, type Transaction } from 'prosemirror-state';

import type { TextEdit } from '@/lib/editor/code-text';

/**
 * `doc` holds exactly one `code` block, which holds text (and the carriage
 * returns the file keeps, each a `carriage_return`) and no marks. The
 * block is drawn as React's editor draws its own: `code.qt-code-editor-code`
 * with the language it was opened as.
 */
export const codeSchema = new Schema({
  nodes: {
    doc: { content: 'code' },
    code: {
      content: '(text | carriage_return)*',
      marks: '',
      code: true,
      defining: true,
      attrs: { language: { default: null } },
      parseDOM: [{ tag: 'code', preserveWhitespace: 'full' }],
      toDOM: (node) => {
        const language = node.attrs['language'] as string | null;
        return [
          'code',
          {
            class: 'qt-code-editor-code',
            spellcheck: 'false',
            ...(language ? { 'data-language': language, 'data-highlight-language': language } : {}),
          },
          0,
        ];
      },
    },
    text: { group: 'inline' },
    carriage_return: {
      group: 'inline',
      inline: true,
      selectable: false,
      leafText: () => '\r',
      parseDOM: [{ tag: 'span[data-code-return]' }],
      toDOM: () => ['span', { 'data-code-return': '' }, '\r'],
    },
  },
});

/**
 * A text as the editor takes it in, from the parent or from `insertAtCursor`:
 * a `\r` that still stands before a `\n` is dropped. React's editor reads
 * raw text through Lexical, which takes `\r\n` as one line break, so of a
 * file's `\r\r\n` (which `toEditorText` leaves as `\r\n`) it keeps only the
 * line break. This editor holds what React's holds, so both hand back the
 * same bytes. A `\r` anywhere else is kept.
 */
export function heldText(text: string): string {
  return text.includes('\r\n') ? text.replace(/\r\n/g, '\n') : text;
}

/** The nodes that hold exactly `text`: text, with each `\r` as a node of its own. */
export function codeContent(text: string): Fragment {
  const nodes: PMNode[] = [];
  const parts = text.split('\r');
  parts.forEach((part, index) => {
    if (index > 0) nodes.push(codeSchema.nodes['carriage_return'].create());
    if (part !== '') nodes.push(codeSchema.text(part));
  });
  return Fragment.from(nodes);
}

/** A document holding exactly `text`. */
export function createCodeDocument(text: string, language: string): PMNode {
  const code = codeSchema.nodes['code'].create({ language }, codeContent(text));
  return codeSchema.nodes['doc'].create(null, [code]);
}

/** The document's text, as the editor holds it (`\n` line breaks). */
export function codeText(doc: PMNode): string {
  return doc.textContent;
}

function positionOf(doc: PMNode, offset: number): number {
  return Math.min(Math.max(0, offset), doc.content.size - 2) + 1;
}

function offsetOf(doc: PMNode, position: number): number {
  return Math.min(Math.max(0, position - 1), doc.content.size - 2);
}

/** The selection as text offsets. */
export function selectionOffsets(state: EditorState): { anchor: number; focus: number } {
  return { anchor: offsetOf(state.doc, state.selection.anchor), focus: offsetOf(state.doc, state.selection.head) };
}

/** Select `[anchor, focus]` by text offset. An offset past the end lands at the end. */
export function selectOffsets(tr: Transaction, anchor: number, focus: number = anchor): Transaction {
  return tr.setSelection(TextSelection.create(tr.doc, positionOf(tr.doc, anchor), positionOf(tr.doc, focus)));
}

/** Apply edits ordered last-first (as the planners of `@/lib/editor/code-text` return them). */
export function applyTextEdits(tr: Transaction, edits: readonly TextEdit[]): Transaction {
  for (const edit of edits) {
    const from = positionOf(tr.doc, edit.from);
    const to = positionOf(tr.doc, edit.to);
    if (edit.insert === '') tr.delete(from, to);
    else tr.replaceWith(from, to, codeContent(edit.insert));
  }
  return tr;
}

/** Replace `[anchor, focus]` with `text` and leave the caret after it. */
export function insertTextAt(tr: Transaction, anchor: number, focus: number, text: string): Transaction {
  const from = Math.min(anchor, focus);
  const to = Math.max(anchor, focus);
  applyTextEdits(tr, [{ from, to, insert: text }]);
  return selectOffsets(tr, from + text.length);
}
