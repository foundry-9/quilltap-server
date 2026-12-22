/**
 * The scenarios of the editor's second pin: what the editor saves after an
 * action, not only after a letter (5.0 spec 2 §5.7).
 *
 * Each is a made-up starting document, written as Markdown with `‸` where the
 * caret is (two of them for a selection), and the actions taken on it. The
 * recorder (`lexical-actions.test.tsx`) performs them on React's Lexical
 * editor with its real plugins; the Angular spec performs the same ones on the
 * ProseMirror editor and must save the same bytes.
 */

export const PIN_CARET = '‸'

export type PinKey = 'Enter' | 'Shift-Enter' | 'Backspace' | 'Tab' | 'Shift-Tab'

export type PinCommand =
  | 'bold'
  | 'italic'
  | 'code'
  | 'strikethrough'
  | 'bullet'
  | 'number'
  | 'quote'
  | 'h1'
  | 'h2'
  | 'h3'
  | 'codeBlock'
  | 'indent'
  | 'outdent'

export type PinAction = { type: string } | { key: PinKey } | { command: PinCommand } | { paste: string }

export interface PinScenario {
  name: string
  md: string
  actions: PinAction[]
}

const T = (type: string): PinAction => ({ type })
const K = (key: PinKey): PinAction => ({ key })
const C = (command: PinCommand): PinAction => ({ command })
const P = (paste: string): PinAction => ({ paste })

const s = (name: string, md: string, ...actions: PinAction[]): PinScenario => ({ name, md, actions })

const NESTED_NUMBERS = '- a\n    1. x\n    2. y‸\n    3. z\n- b'

export const PIN_SCENARIOS: PinScenario[] = [
  // ---- Lists: Shift+Tab and Tab ------------------------------------------
  s('outdent the middle of a nested numbered list', NESTED_NUMBERS, K('Shift-Tab')),
  s('outdent the first of a nested numbered list', '- a\n    1. x‸\n    2. y\n    3. z\n- b', K('Shift-Tab')),
  s('outdent the last of a nested numbered list', '- a\n    1. x\n    2. y\n    3. z‸\n- b', K('Shift-Tab')),
  s('outdent the only nested item', '- a\n    1. x‸\n- b', K('Shift-Tab')),
  s('outdent a nested bullet in a numbered list', '1. a\n    - x\n    - y‸\n    - z\n2. b', K('Shift-Tab')),
  s('outdent a nested item two levels down', '- a\n    - b\n        - c‸\n        - d\n    - e', K('Shift-Tab')),
  s('outdent an item of the outermost list', '- a\n- b‸\n- c', K('Shift-Tab')),
  s('outdent twice', '- a\n    - b\n        - c‸', K('Shift-Tab'), K('Shift-Tab')),
  s('outdent a selection of two nested items', '- a\n    1. x\n    2. ‸y\n    3. z‸\n    4. w\n- b', K('Shift-Tab')),
  s('outdent a nested check item', '- [ ] a\n    - [x] b‸\n    - [ ] c', K('Shift-Tab')),
  s('outdent with the toolbar', NESTED_NUMBERS, C('outdent')),
  s('indent a middle bullet', '- a\n- b‸\n- c', K('Tab')),
  s('indent the first item', '- a‸\n- b', K('Tab')),
  s('indent the last item', '- a\n- b‸', K('Tab')),
  s('indent twice', '- a\n- b\n- c‸', K('Tab'), K('Tab')),
  s('indent a numbered item of a list from three', '3. a\n4. b‸\n5. c', K('Tab')),
  s('indent between nested lists of another type', '- a\n    1. x\n- y‸\n    1. z\n- b', K('Tab')),
  s('indent after a nested list of another type', '- a\n    1. x\n- y‸\n- b', K('Tab')),
  s('indent before a nested list of another type', '- a\n- y‸\n    1. z\n- b', K('Tab')),
  s('indent between nested lists of the same type', '- a\n    - x\n- y‸\n    - z\n- b', K('Tab')),
  s('indent a numbered item under a bullet nest', '1. a\n    - x\n2. y‸\n3. b', K('Tab')),
  s('indent a selection of two items', '- a\n- ‸b\n- c‸\n- d', K('Tab')),
  s('indent a check item', '- [ ] a\n- [x] b‸\n- [ ] c', K('Tab')),
  s('indent with the toolbar', '1. a\n2. b‸\n3. c', C('indent')),
  s('indent then outdent', '- a\n- b‸\n- c', K('Tab'), K('Shift-Tab')),
  s('outdent then indent', NESTED_NUMBERS, K('Shift-Tab'), K('Tab')),
  s('Tab outside a list does nothing to the text', 'a‸ b', K('Tab')),
  s('indent a star list item', '* a\n* b‸\n* c', K('Tab')),

  // ---- Lists: Enter -------------------------------------------------------
  s('Enter at the end of an item', '- a\n- b‸\n- c', K('Enter'), T('n')),
  s('Enter in the middle of an item', '- a\n- be‸fore\n- c', K('Enter')),
  s('Enter at the start of an item', '- a\n- ‸b\n- c', K('Enter')),
  s('Enter on an empty last item leaves the list', '- a\n- ‸', K('Enter'), T('n')),
  s('Enter on an empty middle item', '- a\n- ‸\n- c', K('Enter'), T('n')),
  s('Enter on an empty nested item', '- a\n    - b\n    - ‸', K('Enter'), T('n')),
  s('Enter twice at the end of a list', '- a\n- b‸', K('Enter'), K('Enter'), T('n')),
  s('Enter in a numbered list from three', '3. a\n4. b‸\n5. c', K('Enter'), T('n')),
  s('Enter after a checked item', '- [x] a‸\n- [ ] b', K('Enter'), T('n')),
  s('Enter after an unchecked item', '- [ ] a‸', K('Enter'), T('n')),
  s('Enter at the end of a nested item', '- a\n    1. x‸\n- b', K('Enter'), T('n')),
  s('Enter at the end of an item that holds a nest', '- a‸\n    - x\n- b', K('Enter'), T('n')),
  s('Enter in a star list', '* a\n* b‸', K('Enter'), T('n')),
  s('Enter in a plus list', '+ a‸', K('Enter'), T('n')),
  s('Enter on an item of spaces', '- a\n- b‸', K('Enter'), T('  '), K('Enter'), T('n')),
  s('Shift+Enter in an item', '- a‸b\n- c', K('Shift-Enter')),

  // ---- Lists: Backspace at the start of an item ---------------------------
  s('Backspace at the start of the first item', '- ‸a\n- b', K('Backspace')),
  s('Backspace at the start of a middle item', '- a\n- ‸b\n- c', K('Backspace')),
  s('Backspace at the start of the last item', 'p\n\n- a\n- ‸b', K('Backspace')),
  s('Backspace at the start of a nested middle item', '- a\n    1. x\n    2. ‸y\n    3. z\n- b', K('Backspace')),
  s('Backspace at the start of an only nested item', '- a\n    - ‸x\n- b', K('Backspace')),
  s('Backspace on an empty item', '- a\n- ‸\n- c', K('Backspace')),
  s('Backspace at the start of a numbered item', '3. a\n4. ‸b\n5. c', K('Backspace')),
  s('Backspace at the start of a check item', '- [x] ‸a\n- [ ] b', K('Backspace')),

  // ---- Lists: the list buttons and the block buttons ----------------------
  s('bullet button on a paragraph', 'a‸', C('bullet')),
  s('number button on a paragraph', 'a‸', C('number')),
  s('bullet button on three paragraphs', '‸a\n\nb\n\nc‸', C('bullet')),
  s('number button on a bullet list', '- a\n- b‸\n- c', C('number')),
  s('bullet button on a numbered list', '1. a\n2. b‸', C('bullet')),
  s('number button on a list from three', '3. a\n4. b‸\n5. c', C('number')),
  s('bullet button on a list from three', '3. a\n4. b‸\n5. c', C('bullet')),
  s('bullet button on a bullet list', '- a\n- b‸', C('bullet')),
  s('bullet button on a star list', '* a\n* b‸', C('bullet')),
  s('number button on a check list', '- [ ] a‸\n- [x] b', C('number')),
  s('bullet button on a nested numbered item', '- a\n    1. x‸\n    2. y\n- b', C('bullet')),
  s('bullet button on a heading', '## T‸', C('bullet')),
  s('bullet button on a quote', '> q‸', C('bullet')),
  s('number button on a paragraph before a list', 'a‸\n\n1. b', C('number')),
  s('bullet button on a paragraph after a list', '- a\n\nb‸', C('bullet')),
  s('bullet button on a paragraph between lists', '- a\n\nb‸\n\n- c', C('bullet')),
  s('bullet button on a paragraph right after a list', '- a\nb‸', C('bullet')),
  s('bullet button on a paragraph right after a star list', '* a\nb‸', C('bullet')),
  s('number button on a paragraph right after a list from three', '3. a\n4. b\nc‸', C('number')),
  s('number button on a paragraph right before a list', 'a‸\n1. b', C('number')),
  s('bullet button on a paragraph right between lists', '- a\nb‸\n- c', C('bullet')),
  s('number button on a paragraph right after a bullet list', '- a\nb‸', C('number')),
  s('heading button on a middle numbered item', '3. a\n4. b‸\n5. c', C('h2')),
  s('heading button on a first item', '- a‸\n- b', C('h2')),
  s('heading button on a last item', '- a\n- b‸', C('h2')),
  s('quote button on a middle item', '- a\n- b‸\n- c', C('quote')),
  s('code button on a middle item', '1. a\n2. b‸\n3. c', C('codeBlock')),
  s('heading button on a nested item', '- a\n    - b‸\n- c', C('h2')),
  s('heading button on a paragraph', 'a‸', C('h1')),
  s('heading button on a heading of another level', '# a‸', C('h3')),
  s('heading button on a quote', '> a‸', C('h2')),
  s('quote button on a paragraph', 'a‸', C('quote')),
  s('quote button on two paragraphs', '‸a\n\nb‸', C('quote')),
  s('quote button on a heading', '## a‸', C('quote')),
  s('code button on a paragraph', 'a **b**‸', C('codeBlock')),
  s('code button in a code block', '```js\nlet a‸\n```', C('codeBlock')),
  s('code button on a selection', 'a ‸b‸ c', C('codeBlock')),
  s('heading button in a table cell', '| a‸ | b |\n| --- | --- |\n| c | d |', C('h2')),

  // ---- Markdown typed at the start of a block -----------------------------
  s('type a heading', '‸', T('# Title')),
  s('type a third-level heading', '‸', T('### Title')),
  s('type a heading before text', '‸text', T('## ')),
  s('type a quote', '‸', T('> said')),
  s('type a dash list', '‸', T('- item')),
  s('type a star list', '‸', T('* item')),
  s('type a plus list', '‸', T('+ item')),
  s('type a numbered list', '‸', T('1. one')),
  s('type a numbered list from three', '‸', T('3. three')),
  s('type an unchecked item', '‸', T('- [ ] todo')),
  s('type a checked item', '‸', T('- [x] done')),
  s('type a fence and a space', '‸', T('```js '), T('x')),
  s('type a fence and Enter', '‸', T('```js'), K('Enter'), T('x')),
  s('type a bare fence and Enter', '‸', T('```'), K('Enter'), T('x')),
  s('type a dash list after a star list', '* a\n\n‸', T('- b')),
  s('type a star list after a dash list', '- a\n\n‸', T('* b')),
  s('type a dash list before a star list', '‸\n\n* a', T('- b')),
  s('type a numbered list after a numbered list', '1. a\n\n‸', T('5. b')),
  s('type a list marker in a quote', '> ‸one\n> two', T('- ')),
  s('type a heading marker in a quote', '> ‸one\n> two', T('# ')),
  s('type a quote marker in a quote', '> ‸one', T('> ')),
  s('type a list marker in a heading', '## ‸T', T('- ')),
  s('type a heading marker in a list item', '- ‸a', T('# ')),
  s('type a list marker in a list item', '- ‸a', T('1. ')),
  s('type a heading marker in a code block', '```\n‸a\n```', T('# ')),
  s('type a list marker in the middle of a line', 'a ‸b', T('- ')),
  s('type a quote after a quote', '> a\n\n‸', T('> b')),
  s('type a quote right after a quote', '> a\n‸', T('> b')),
  s('type a dash list right after a star list', '* a\n‸', T('- b')),
  s('type a star list right after a dash list', '- a\n‸', T('* b')),
  s('type a dash list right before a star list', '‸\n* a', T('- b')),
  s('type a numbered list right after a numbered list', '1. a\n‸', T('5. b')),
  s('type a numbered list right after a bullet list', '- a\n‸', T('1. b')),
  s('type a check item right after a bullet list', '- a\n‸', T('- [ ] b')),
  s('type a dash list between two lists', '* a\n‸\n+ c', T('- b')),
  s('type a heading in a table cell', '| ‸a | b |\n| --- | --- |\n| c | d |', T('# ')),

  // ---- Markdown typed inside a line ---------------------------------------
  s('type underscore italics', '‸', T('an _aside_ here')),
  s('type star bold', '‸', T('a **bold** word')),
  s('type underscore bold', '‸', T('a __bold__ word')),
  s('type inline code', '‸', T('a `code` word')),
  s('type strikethrough', '‸', T('a ~~gone~~ word')),
  s('type highlight', '‸', T('a ==lit== word')),
  s('type a link', '‸', T('see [the map](https://example.test/map) now')),
  s('type single stars', '‸', T('a *single* word')),
  s('type italics after a quotation mark', '‸', T('"_hello_" she said')),
  s('type italics in parentheses', '‸', T('(_aside_) x')),
  s('type italics after a dash', '‸', T('—_no_ x')),
  s('type bold in parentheses', '‸', T('(__x__) y')),
  s('type star bold in parentheses', '‸', T('(**x**) y')),
  s('type italics after a backtick', '‸', T('`_a_ b')),
  s('type code in parentheses', '‸', T('(`x`) y')),
  s('type a snake_case name', '‸', T('a snake_case_name here')),
  s('type an underscore inside a word', '‸', T('a_b_ c')),
  s('type italics at the end of a line', '‸', T('an _aside_')),
  s('type bold then Enter', '‸', T('a **bold**'), K('Enter'), T('n')),
  s('type bold inside a code span', '‸', T('`**a**` b')),
  s('type a link around bold', '‸', T('[**a**](u) b')),
  s('type a link end after a reference', 'x [#[notes.md](qtap://Store/notes.md)‸', T('](u) y')),
  s('type a link end after a line break', '[a  \nb‸', T('](u) y')),
  s('type bold in a heading', '## ‸', T('a **b** c')),
  s('type bold in a list item', '- ‸', T('a **b** c')),
  s('type bold in a code block', '```\n‸\n```', T('a **b** c')),
  s('type bold in a quote', '> ‸', T('a **b** c')),
  s('type italics inside bold', '**a ‸**', T('_b_ c')),
  s('type bold around existing italics', '‸', T('**a _b_ c** d')),
  s('type a strikethrough with one tilde', '‸', T('a ~no~ b')),

  // ---- Enter, Shift+Enter, Backspace outside lists ------------------------
  s('Enter in the middle of a paragraph', 'be‸fore', K('Enter')),
  s('Enter at the end of a heading', '## T‸', K('Enter'), T('n')),
  s('Enter in the middle of a heading', '## T‸ail', K('Enter')),
  s('Enter at the start of a heading', '## ‸T', K('Enter')),
  s('Enter at the end of a quote', '> q‸', K('Enter'), T('n')),
  s('Enter in the middle of a quote', '> q‸r', K('Enter')),
  s('Enter in bold text', 'a **b‸c** d', K('Enter')),
  s('Enter in a link', 'a [b‸c](u) d', K('Enter')),
  s('Enter in a code block', '```js\nlet a‸\n```', K('Enter'), T('b')),
  s('Enter in a code block after spaces', '```js\n  let a‸\n```', K('Enter'), T('b')),
  s('Enter in a code block after a tab', '```js\n\tlet a‸\n```', K('Enter'), T('b')),
  s('Enter in a code block before a tab', '```js\nlet‸\ta\n```', K('Enter'), T('b')),
  s('Enter in the middle of an indented code line', '```\n    ab‸cd\n```', K('Enter')),
  s('Enter three times at the end of a code block', '```\na‸\n```', K('Enter'), K('Enter'), K('Enter'), T('n')),
  s('Enter in a table cell', '| a‸ | b |\n| --- | --- |\n| c | d |', K('Enter')),
  s('Shift+Enter in a paragraph', 'a‸b', K('Shift-Enter')),
  s('Shift+Enter in a link', 'a [b‸c](u) d', K('Shift-Enter')),
  s('Shift+Enter in a quote', '> a‸b', K('Shift-Enter')),
  s('Shift+Enter in a heading', '## a‸b', K('Shift-Enter')),
  s('Shift+Enter in a code block', '```\na‸b\n```', K('Shift-Enter')),
  s('Backspace at the start of a heading after a paragraph', 'a\n# ‸T', K('Backspace')),
  s('Backspace at the start of a quote after a paragraph', 'a\n> ‸T', K('Backspace')),
  s('Backspace at the start of a code block after a paragraph', 'a\n```\n‸T\n```', K('Backspace')),
  s('Backspace at the start of a paragraph after a paragraph', 'a\n‸T', K('Backspace')),
  s('Backspace at the start of a first heading', '# ‸T', K('Backspace')),
  s('Backspace at the start of a first quote', '> ‸T', K('Backspace')),
  s('Backspace at the start of a first code block', '```\n‸T\n```', K('Backspace')),
  s('Backspace at the start of a first paragraph', '‸T\nb', K('Backspace')),
  s('Backspace at the start of a paragraph after a heading', '# a\n‸T', K('Backspace')),
  s('Backspace at the start of a paragraph after a quote', '> a\n\n‸T', K('Backspace')),
  s('Backspace at the start of a paragraph after a list', '- a\n‸T', K('Backspace')),
  s('Backspace at the start of a paragraph after a nested list', '- a\n    - b\n‸T', K('Backspace')),
  s('Backspace at the start of a paragraph after a code block', '```\na\n```\n‸T', K('Backspace')),
  s('Backspace at the start of a paragraph after a table', '| a | b |\n| --- | --- |\n| c | d |\n‸T', K('Backspace')),
  s('Backspace at the start of a heading after a list', '- a\n## ‸T', K('Backspace')),
  s('Backspace at the start of a heading after a heading', '# a\n## ‸T', K('Backspace')),
  s('Backspace at the start of a heading after a blank line', 'a\n\n# ‸T', K('Backspace')),
  s('Backspace at the start of a paragraph after a blank line', 'a\n\n‸T', K('Backspace')),
  s('Backspace on an empty paragraph between paragraphs', 'a\n\n‸\n\nb', K('Backspace')),
  s('Backspace on an empty paragraph after a list', '- a\n‸', K('Backspace')),
  s('Backspace at the start of bold text after a paragraph', 'a\n**‸T** x', K('Backspace')),
  s('Backspace over a selection', 'a‸bc‸d', K('Backspace')),

  // ---- Format on a selection ----------------------------------------------
  s('bold a selection that is partly bold', 'a ‸**b** c‸ d', C('bold')),
  s('bold a selection that ends in bold', '‸a **b**‸ c', C('bold')),
  s('bold a selection that is all bold', 'a **‸b‸** c', C('bold')),
  s('bold a bold word selected from its edges', 'a ‸**b**‸ c', C('bold')),
  s('italic on bold italic text', '**_‸a‸_**', C('italic')),
  s('code on a bold selection', 'a **‸b‸** c', C('code')),
  s('bold a plain selection', 'a ‸b‸ c', C('bold')),
  s('bold part of a bold run', '**a‸b‸c**', C('bold')),
  s('italic over bold', 'a ‸**b** c‸ d', C('italic')),
  s('italic on a selection that is partly italic', '‸a _b_‸ c', C('italic')),
  s('code on a selection', 'a ‸b‸ c', C('code')),
  s('strikethrough on a partly struck selection', 'a ‸~~b~~ c‸ d', C('strikethrough')),
  s('bold across two paragraphs', 'a ‸b\n\nc‸ d', C('bold')),
  s('bold across list items', '- a ‸b\n- **c**‸ d', C('bold')),
  s('bold with a caret, then type', 'a ‸', C('bold'), T('b')),
  s('bold a selection in a link', 'a [b‸c‸d](u) e', C('bold')),
  s('bold a selection in a heading', '## a ‸b‸ c', C('bold')),

  // ---- Pasting plain text -------------------------------------------------
  s('paste two paragraphs', '‸', P('First.\n\nSecond.')),
  s('paste lines and blank lines', '‸', P('a\nb\n\n\nc')),
  s('paste one line into a paragraph', 'a‸c', P('b')),
  s('paste two lines into a paragraph', 'a‸d', P('b\nc')),
  s('paste with a tab', '‸', P('a\tb')),
  s('paste CRLF text', '‸', P('a\r\nb\r\n\r\nc')),
  s('paste text with a trailing newline', 'x‸', P('a\n')),
  s('paste over a selection', 'a ‸b‸ c', P('X\n\nY')),
  s('paste into a list item', '- a‸\n- z', P('b\nc')),
  s('paste blank lines into a list item', '- a‸\n- z', P('b\n\nc')),
  s('paste into a heading', '## a‸', P('b\nc')),
  s('paste into a quote', '> a‸', P('b\nc')),
  s('paste into a code block', '```\na‸\n```', P('b\n\nc')),
  s('paste Markdown as text', '‸', P('# not a heading\n- not a list\n**not bold**')),
  s('paste into bold text', '**a‸b**', P('X\nY')),
  s('paste into a table cell', '| a‸ | b |\n| --- | --- |\n| c | d |', P('x\ny')),

  // ---- More block markers: where a shortcut may and may not fire ----------
  s('type a heading marker in a heading', '## ‸T', T('# ')),
  s('type a quote marker in a heading', '## ‸T', T('> ')),
  s('type a fence in a heading', '## ‸T', T('``` ')),
  s('type a quote marker at the start of a two-line quote', '> ‸one\n> two', T('> ')),
  s('type a fence in a quote', '> ‸one', T('``` ')),
  s('type an indented dash list', '‸', T('    - x')),
  s('type an indented dash after a numbered list', '1. a\n‸', T('    - b')),
  s('type an indented number after a bullet list', '- a\n‸', T('    4. b')),
  s('type a deeper indented dash after a list', '- a\n‸', T('        - b')),
  s('type an indented dash after a nested list', '- a\n    - b\n‸', T('    - c')),
  s('type an indented star after a nested dash list', '- a\n    - b\n‸', T('    * c')),
  s('type a number before a numbered list', '‸\n5. a', T('2. b')),
  s('type a number after a numbered list', '5. a\n‸', T('9. b')),
  s('type a check item after a bullet list', '- a\n‸', T('- [ ] b')),
  s('type a bare check box', '‸', T('[x] done')),
  s('type a star check item', '‸', T('* [ ] todo')),
  s('type a list marker in a table cell', '| ‸a | b |\n| --- | --- |\n| c | d |', T('- ')),
  s('paste a list marker and press Enter', '‸', P('- '), K('Enter'), T('x')),
  s('paste a heading marker and press Enter', '‸', P('# '), K('Enter'), T('x')),
  s('type a quote mark and Enter', '‸', T('>'), K('Enter'), T('x')),
  s('type a long fence and a space', '‸', T('```` '), T('x')),
  s('type a dash between two numbered lists', '1. a\n‸\n1. b', T('- x')),

  // ---- More inline shortcuts ----------------------------------------------
  s('type a document reference', '‸', T('see #[notes.md](qtap://Store/notes.md) now')),
  s('type a link with a title', '‸', T('[a](u "t") b')),
  s('type a link in bold text', '**x‸**', T(' [a](u) b')),
  s('type an escaped link', '‸', T('\\[a](u) b')),
  s('type a link with a nested bracket', '‸', T('[a [b](u) c')),
  s('type a link inside a link', 'a [b‸](u)', T(' [c](v)')),
  s('type bold over a link', 'x **a [b](u)‸', T(' c** d')),
  s('type bold over a code span', 'x **a `b` ‸', T('c** d')),
  s('type bold closing on the next line of a quote', '> **a\n> b‸', T('** c')),
  s('type three stars', '‸', T('***a*** b')),
  s('type bold with a space before the close', '‸', T('**a ** b')),
  s('type bold with a space after the open', '‸', T('** a** b')),
  s('type an empty bold', '‸', T('**** x')),
  s('type italics inside a word', '‸', T('a_b_c')),
  s('type italics before a letter', 'x ‸y', T('_a_')),
  s('type italics in a list item', '- ‸', T('_a_ b')),
  s('type bold in an empty heading', '# ‸', T('**a** b')),
  s('type strikethrough in a table cell', '| a‸ | b |\n| --- | --- |\n| c | d |', T(' ~~x~~ y')),
  s('type italics inside bold text', '**a ‸**', T('_b_ c')),
  s('type bold marks inside bold text', '**a ‸**', T('**b** c')),

  // ---- More Backspace -----------------------------------------------------
  s('Backspace at the start of a quote after a list', '- a\n> ‸T', K('Backspace')),
  s('Backspace on an empty paragraph after a heading', '# a\n‸\nb', K('Backspace')),
  s('Backspace joining two numbered lists', '1. a\n‸\n1. b', K('Backspace')),
  s('Backspace joining a star list and a dash list', '* a\n‸\n- b', K('Backspace')),
  s('Backspace between a bullet list and a numbered list', '- a\n‸\n1. b', K('Backspace')),
  s('Backspace at the start of a code block after a list', '- a\n```\n‸T\n```', K('Backspace')),
  s('Backspace at the start of a quote with two lines after a paragraph', 'a\n> ‸T\n> u', K('Backspace')),

  // ---- More list and block buttons ----------------------------------------
  s('heading button on a middle star item', '* a\n* b‸\n* c', C('h2')),
  s('heading button on the first star item', '* a‸\n* b', C('h2')),
  s('Backspace at the start of the first star item', '* ‸a\n* b', K('Backspace')),
  s('Enter on an empty middle star item', '* a\n* ‸\n* c', K('Enter')),
  s('outdent the middle of a nested star list', '* a\n    * x\n    * y‸\n    * z\n* b', K('Shift-Tab')),
  s('quote button on two nested items', '- a\n    - ‸x\n    - y‸\n- b', C('quote')),
  s('heading button on a doubly nested item', '- a\n    - b\n        - c‸\n    - d', C('h2')),
  s('bullet button between two bullet lists', '- a\n‸b\n- c', C('bullet')),
  s('number then bullet button on a star list', '* a‸\n* b', C('number'), C('bullet')),
  s('code block button on a nested item', '- a\n    - b‸\n- c', C('codeBlock')),

  // ---- More Enter and Shift+Enter -----------------------------------------
  s('Shift+Enter in bold text, then type', '**a‸b**', K('Shift-Enter'), T('x')),
  s('Shift+Enter at the end of a link, then type', 'a [b‸](u)', K('Shift-Enter'), T('x')),
  s('Enter in a code block after a tab and spaces', '```\n\t  a‸\n```', K('Enter'), T('b')),
  s('paste into an indented code line', '```\n    a‸\n```', P('b\nc')),

  // ---- More format on a selection -----------------------------------------
  s('bold two bold words and the space between', '**‸a** **b‸**', C('bold')),
  s('bold a bold word and a plain space', '**‸a** ‸b', C('bold')),
  s('italic over a line break in a quote', '> a ‸b\n> c‸ d', C('italic')),

  // ---- Backspace right after a shortcut -------------------------------------
  s('type a heading marker, then Backspace', '‸', T('# '), K('Backspace'), T('x')),
  s('type a heading marker after a paragraph, then Backspace', 'a\n‸', T('# '), K('Backspace'), T('x')),
  s('type a list marker after a paragraph, then Backspace', 'a\n‸', T('- '), K('Backspace'), T('x')),
  s('type a quote marker after a paragraph, then Backspace', 'a\n‸', T('> '), K('Backspace'), T('x')),
  s('type a fence and a space, then Backspace', '‸', T('``` '), K('Backspace'), T('x')),
]
