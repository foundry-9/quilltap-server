/**
 * A code file's text as coloured pieces, a line at a time: what React's file
 * preview gets from `react-syntax-highlighter`'s Prism build in its One Dark
 * style. Loaded only when a code file is previewed, with its grammars.
 *
 * Prism comes through the code editor's door (`editor/code/prism.ts`), which
 * loads it in manual mode; the grammars below only add to it. Their order is
 * their dependencies' order.
 */

import type { Token, TokenStream } from 'prismjs';

import { Prism } from '../../editor/code/prism';
import 'prismjs/components/prism-typescript';
import 'prismjs/components/prism-markup-templating';
import 'prismjs/components/prism-php';
import 'prismjs/components/prism-c';
import 'prismjs/components/prism-cpp';
import 'prismjs/components/prism-csharp';
import 'prismjs/components/prism-java';
import 'prismjs/components/prism-kotlin';
import 'prismjs/components/prism-scala';
import 'prismjs/components/prism-swift';
import 'prismjs/components/prism-go';
import 'prismjs/components/prism-rust';
import 'prismjs/components/prism-python';
import 'prismjs/components/prism-ruby';
import 'prismjs/components/prism-perl';
import 'prismjs/components/prism-r';
import 'prismjs/components/prism-lua';
import 'prismjs/components/prism-dart';
import 'prismjs/components/prism-elixir';
import 'prismjs/components/prism-erlang';
import 'prismjs/components/prism-clojure';
import 'prismjs/components/prism-haskell';
import 'prismjs/components/prism-ocaml';
import 'prismjs/components/prism-fsharp';
import 'prismjs/components/prism-bash';
import 'prismjs/components/prism-powershell';
import 'prismjs/components/prism-batch';
import 'prismjs/components/prism-sql';
import 'prismjs/components/prism-yaml';
import 'prismjs/components/prism-toml';
import 'prismjs/components/prism-csv';
import 'prismjs/components/prism-sass';
import 'prismjs/components/prism-scss';
import 'prismjs/components/prism-less';
import 'prismjs/components/prism-graphql';
import 'prismjs/components/prism-docker';
import 'prismjs/components/prism-makefile';

export interface ColouredPiece {
  text: string;
  color?: string;
  italic?: boolean;
  bold?: boolean;
}

const GREY = 'hsl(220, 14%, 71%)';
const FAINT = 'hsl(220, 10%, 40%)';
const ORANGE = 'hsl(29, 54%, 61%)';
const PURPLE = 'hsl(286, 60%, 67%)';
const RED = 'hsl(355, 65%, 65%)';
const GREEN = 'hsl(95, 38%, 62%)';
const BLUE = 'hsl(207, 82%, 66%)';
const CYAN = 'hsl(187, 47%, 55%)';

/** One Dark's colour for each kind of token. */
const COLOURS: Readonly<Record<string, string>> = {
  comment: FAINT, prolog: FAINT, cdata: FAINT,
  doctype: GREY, punctuation: GREY, entity: GREY,
  'attr-name': ORANGE, 'class-name': ORANGE, boolean: ORANGE, constant: ORANGE, number: ORANGE, atrule: ORANGE,
  keyword: PURPLE,
  property: RED, tag: RED, symbol: RED, deleted: RED, important: RED,
  selector: GREEN, string: GREEN, char: GREEN, builtin: GREEN, inserted: GREEN, regex: GREEN, 'attr-value': GREEN,
  variable: BLUE, operator: BLUE, function: BLUE,
  url: CYAN,
};

function pieceStyle(token: Token, around: ColouredPiece): ColouredPiece {
  const kinds = [token.type, ...(Array.isArray(token.alias) ? token.alias : token.alias ? [token.alias] : [])];
  const style = { ...around };
  for (const kind of kinds) {
    if (COLOURS[kind]) style.color = COLOURS[kind];
    if (kind === 'comment' || kind === 'italic') style.italic = true;
    if (kind === 'bold') style.bold = true;
  }
  return style;
}

/** `source` as lines of coloured pieces; one plain piece a line in a language with no grammar. */
export function highlightSource(source: string, language: string): ColouredPiece[][] {
  const lines: ColouredPiece[][] = [[]];
  const write = (stream: TokenStream, style: ColouredPiece): void => {
    if (typeof stream === 'string') {
      stream.split('\n').forEach((text, index) => {
        if (index > 0) lines.push([]);
        if (text) lines[lines.length - 1].push({ ...style, text });
      });
    } else if (Array.isArray(stream)) {
      for (const part of stream) write(part, style);
    } else {
      write(stream.content, pieceStyle(stream, style));
    }
  };
  const grammar = Prism.languages[language];
  write(grammar ? Prism.tokenize(source, grammar) : source, { text: '' });
  return lines;
}
