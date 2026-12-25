/**
 * The class each Prism token type is drawn with, in the code editor and in
 * source shown read-only (code blocks, the code file preview). The colours are
 * the `--qt-code-token-*` tokens
 * (lib/themes/registry/groups/code-block.ts), applied by the matching
 * `qt-code-token-*` classes in web/src/styles/qt-components/_content.css.
 *
 * Prism's token types are many; they fold into eight colours.
 *
 * @module lib/editor/code-token-classes
 */

const COMMENT = 'qt-code-token-comment'
const KEYWORD = 'qt-code-token-keyword'
const STRING = 'qt-code-token-string'
const NUMBER = 'qt-code-token-number'
const PROPERTY = 'qt-code-token-property'
const SELECTOR = 'qt-code-token-selector'
const FUNCTION = 'qt-code-token-function'
const PUNCTUATION = 'qt-code-token-punctuation'

/** Prism token type → class. A type not listed is drawn in the plain code colour. */
export const CODE_TOKEN_CLASSES: Readonly<Record<string, string>> = {
  comment: COMMENT,
  prolog: COMMENT,
  doctype: COMMENT,
  cdata: COMMENT,
  atrule: KEYWORD,
  rule: KEYWORD,
  keyword: KEYWORD,
  important: KEYWORD,
  boolean: KEYWORD,
  null: KEYWORD,
  constant: KEYWORD,
  deleted: KEYWORD,
  string: STRING,
  url: STRING,
  char: STRING,
  regex: STRING,
  'attr-value': STRING,
  inserted: STRING,
  number: NUMBER,
  hexcode: NUMBER,
  unit: NUMBER,
  property: PROPERTY,
  variable: PROPERTY,
  'attr-name': PROPERTY,
  symbol: PROPERTY,
  selector: SELECTOR,
  tag: SELECTOR,
  function: FUNCTION,
  builtin: FUNCTION,
  'class-name': FUNCTION,
  punctuation: PUNCTUATION,
  operator: PUNCTUATION,
  entity: PUNCTUATION,
}
