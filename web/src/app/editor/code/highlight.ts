/**
 * The code editor's highlighting: Prism's tokens over the whole text, drawn
 * as ProseMirror inline decorations in the `qt-code-token-*` classes React's
 * editor gives the same tokens (`CODE_TOKEN_CLASSES`).
 *
 * The pieces a text tokenizes to are the ones React's `tokenizeToPieces`
 * (`components/code-editor/tokenizer.ts`) makes Lexical nodes of: a string
 * splits on line breaks and tabs, which carry no type; a token's string
 * content takes the token's type; nested content takes the outer token's type
 * unless the inner token has its own. The brace indentation asks these pieces
 * which braces are structure (`tokenTypeLookup`), so both editors answer alike.
 *
 * Prism runs over the whole text on every change, as it does in React. What
 * is kept from one change to the next is the decorations: the ones before and
 * after the stretch whose tokens changed are mapped, not rebuilt.
 */

import type { Node as PMNode } from 'prosemirror-model';
import { Plugin, PluginKey, type EditorState, type Transaction } from 'prosemirror-state';
import { Decoration, DecorationSet } from 'prosemirror-view';
import type { Token, TokenStream } from 'prismjs';

import type { TokenTypeAt } from '@/lib/editor/code-text';
import { CODE_TOKEN_CLASSES } from '@/lib/editor/code-token-classes';

import { Prism } from './prism';

/** One run of the text, `[from, to)` by text offset, and the Prism token type it is drawn as. */
export interface CodePiece {
  from: number;
  to: number;
  type: string | undefined;
}

function pushString(text: string, type: string | undefined, out: CodePiece[]): void {
  let at = out.length > 0 ? out[out.length - 1].to : 0;
  for (const part of text.split(/(\n|\t)/)) {
    if (part === '') continue;
    const plain = part === '\n' || part === '\t';
    out.push({ from: at, to: at + part.length, type: plain ? undefined : type });
    at += part.length;
  }
}

function flatten(stream: TokenStream, type: string | undefined, out: CodePiece[]): void {
  const parts = Array.isArray(stream) ? stream : [stream];
  for (const part of parts) {
    if (typeof part === 'string') {
      pushString(part, type, out);
      continue;
    }
    const token: Token = part;
    if (typeof token.content === 'string') {
      const own = token.type === 'prefix' && typeof token.alias === 'string' ? token.alias : token.type;
      pushString(token.content, own, out);
    } else if (Array.isArray(token.content)) {
      flatten(token.content, token.type === 'unchanged' ? undefined : token.type, out);
    }
  }
}

/** The pieces a text tokenizes to, end to end: together they cover it exactly. A language Prism lacks is plain text. */
export function tokenizeToPieces(text: string, language: string): CodePiece[] {
  const out: CodePiece[] = [];
  flatten(Prism.tokenize(text, Prism.languages[language] ?? {}), undefined, out);
  return out;
}

/** The token type of the character at a text offset, or undefined for plain text, a tab, a line break or no character. */
export function tokenTypeLookup(pieces: readonly CodePiece[]): TokenTypeAt {
  return (offset) => {
    if (offset < 0) return undefined;
    let lo = 0;
    let hi = pieces.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pieces[mid].to > offset) hi = mid;
      else lo = mid + 1;
    }
    return pieces[lo]?.type;
  };
}

/** The class a piece is drawn in, or undefined when it is drawn in the plain code colour. */
export function classOfPiece(piece: CodePiece): string | undefined {
  return piece.type !== undefined && Object.hasOwn(CODE_TOKEN_CLASSES, piece.type) ? CODE_TOKEN_CLASSES[piece.type] : undefined;
}

/** The document position of a text offset: the text sits inside the one code block. */
const POSITION_OF_OFFSET = 1;

function decorationOf(piece: CodePiece): Decoration | null {
  const tokenClass = classOfPiece(piece);
  if (!tokenClass) return null;
  return Decoration.inline(piece.from + POSITION_OF_OFFSET, piece.to + POSITION_OF_OFFSET, { class: tokenClass });
}

/** Every decoration of a text's pieces, built from nothing. */
export function decorationsOf(doc: PMNode, pieces: readonly CodePiece[]): DecorationSet {
  const decorations: Decoration[] = [];
  for (const piece of pieces) {
    const decoration = decorationOf(piece);
    if (decoration) decorations.push(decoration);
  }
  return DecorationSet.create(doc, decorations);
}

export interface HighlightState {
  language: string;
  pieces: readonly CodePiece[];
  length: number;
  decorations: DecorationSet;
}

export const highlightKey = new PluginKey<HighlightState>('qtCodeHighlight');

function same(a: CodePiece, b: CodePiece, shift: number): boolean {
  return a.type === b.type && a.from + shift === b.from && a.to + shift === b.to;
}

/** The stretch of the new text a transaction wrote, by text offset; null when it wrote none. */
function writtenRange(tr: Transaction, length: number): { from: number; to: number } | null {
  let from = Infinity;
  let to = -Infinity;
  tr.mapping.maps.forEach((map, index) => {
    const rest = tr.mapping.slice(index + 1);
    map.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
      from = Math.min(from, rest.map(newStart, -1));
      to = Math.max(to, rest.map(newEnd, 1));
    });
  });
  if (from > to) return null;
  const clamp = (position: number) => Math.min(Math.max(position - POSITION_OF_OFFSET, 0), length);
  return { from: clamp(from), to: clamp(to) };
}

function highlightAfter(tr: Transaction, old: HighlightState, state: EditorState): HighlightState {
  const text = state.doc.textContent;
  const pieces = tokenizeToPieces(text, old.language);
  const mapped = old.decorations.map(tr.mapping, tr.doc);
  const next = (decorations: DecorationSet): HighlightState => ({ language: old.language, pieces, length: text.length, decorations });

  const written = writtenRange(tr, text.length);
  if (!written) return next(mapped);

  // The pieces that stand as they stood: before what was written, where they
  // were; after it, moved by the change in length.
  const shift = text.length - old.length;
  const max = Math.min(old.pieces.length, pieces.length);
  let lead = 0;
  while (lead < max && pieces[lead].to <= written.from && same(old.pieces[lead], pieces[lead], 0)) lead++;
  let trail = 0;
  while (
    trail < max - lead &&
    pieces[pieces.length - 1 - trail].from >= written.to &&
    same(old.pieces[old.pieces.length - 1 - trail], pieces[pieces.length - 1 - trail], shift)
  ) {
    trail++;
  }

  // What must be drawn afresh: whatever was written, and every piece that changed.
  let from = written.from;
  let to = written.to;
  if (lead + trail < pieces.length) {
    from = Math.min(from, pieces[lead].from);
    to = Math.max(to, pieces[pieces.length - 1 - trail].to);
  }

  // A decoration wholly outside that stretch was mapped to where its piece now is; the rest are replaced.
  const positionFrom = from + POSITION_OF_OFFSET;
  const positionTo = to + POSITION_OF_OFFSET;
  const stale = mapped.find(positionFrom, positionTo).filter((decoration) => decoration.to > positionFrom && decoration.from < positionTo);
  const fresh: Decoration[] = [];
  for (const piece of pieces) {
    if (piece.to <= from) continue;
    if (piece.from >= to) break;
    const decoration = decorationOf(piece);
    if (decoration) fresh.push(decoration);
  }
  return next(mapped.remove(stale).add(tr.doc, fresh));
}

/** The highlighter for one document, in the language it was opened as. */
export function highlightPlugin(language: string): Plugin<HighlightState> {
  return new Plugin<HighlightState>({
    key: highlightKey,
    state: {
      init: (_config, state) => {
        const text = state.doc.textContent;
        const pieces = tokenizeToPieces(text, language);
        return { language, pieces, length: text.length, decorations: decorationsOf(state.doc, pieces) };
      },
      apply: (tr, old, _before, state) => (tr.docChanged ? highlightAfter(tr, old, state) : old),
    },
    props: {
      decorations: (state) => highlightKey.getState(state)?.decorations,
    },
  });
}
