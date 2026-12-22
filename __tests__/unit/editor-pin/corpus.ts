/**
 * The editor pin's corpus (5.0 spec 2 §5.7).
 *
 * Every entry is a made-up Markdown document. The recorder
 * (`lexical-pin.test.ts`) loads each into today's Lexical editor through the
 * bridge the React app uses and records the Markdown it saves; the Angular
 * editor's specs load that record and must write the same bytes.
 *
 * Nothing here comes from a real instance: the names and the prose are invented.
 * Deleted at cutover (C3) with the recorder.
 */

export interface PinDocument {
  /** A unique, stable name: the record is keyed by it. */
  name: string
  /** The document as it sits on disk before the editor opens it. */
  md: string
}

const lines = (...parts: string[]): string => parts.join('\n')

export const PIN_DOCUMENTS: PinDocument[] = [
  // ----------------------------------------------------------------- prose
  { name: 'empty document', md: '' },
  { name: 'one word', md: 'Lamplight' },
  { name: 'one sentence', md: 'The ferry left without her.' },
  { name: 'two paragraphs', md: 'The ferry left without her.\n\nShe watched it go.' },
  { name: 'two lines, no blank between', md: 'The ferry left without her.\nShe watched it go.' },
  { name: 'three blank lines between paragraphs', md: 'First.\n\n\n\nSecond.' },
  { name: 'a trailing newline', md: 'A line with a newline after it.\n' },
  { name: 'two trailing newlines', md: 'A line with two newlines after it.\n\n' },
  { name: 'leading blank lines', md: '\n\nStarts late.' },
  { name: 'only blank lines', md: '\n\n\n' },
  { name: 'only spaces', md: '   ' },
  { name: 'trailing spaces on a line', md: 'Ends with two spaces  \nNext line.' },
  { name: 'trailing spaces at the end', md: 'Ends with three spaces   ' },
  { name: 'leading spaces on a line', md: '  Two spaces in.\n   Three spaces in.' },
  { name: 'four leading spaces (an indented code block in CommonMark)', md: 'Before.\n\n    indented four\n\nAfter.' },
  { name: 'a tab inside a line', md: 'name\tvalue\nplot\tthickens' },
  { name: 'a leading tab', md: '\tIndented with a tab.' },
  { name: 'double spaces inside a sentence', md: 'Two  spaces.  After a stop.' },
  { name: 'a non-breaking space', md: 'Dr.\u00a0Marrow arrived.' },
  { name: 'windows line endings', md: 'First line.\r\nSecond line.\r\n\r\nThird.\r\n' },
  { name: 'a lone carriage return', md: 'Old Mac\rline endings.' },
  { name: 'astral characters and combining marks', md: 'Café, naïve, 𝔘𝔫𝔦𝔠𝔬𝔡𝔢, e\u0301, 🧭 and 👩🏽‍🚀.' },
  { name: 'right-to-left text', md: 'She wrote שלום and then سلام on the wall.' },
  { name: 'a very long line', md: `${'The road went on and on. '.repeat(40)}End.` },

  // -------------------------------------------------------------- emphasis
  { name: 'bold with stars', md: 'A **bold** word.' },
  { name: 'bold with underscores', md: 'A __bold__ word.' },
  { name: 'italic with underscores', md: 'An _italic_ word.' },
  { name: 'narration in single stars', md: '*She turns to the window, saying nothing.*' },
  { name: 'single stars inside a sentence', md: 'He said *quietly* that it was over.' },
  { name: 'bold italic with three stars', md: '***Everything at once.***' },
  { name: 'bold italic, stars then underscore', md: '**_Both of them._**' },
  { name: 'bold italic, underscore then stars', md: '_**Both of them.**_' },
  { name: 'bold inside italic', md: '_an italic line with **bold** inside_' },
  { name: 'italic inside bold', md: '**a bold line with _italic_ inside**' },
  { name: 'strikethrough', md: 'A ~~struck~~ word.' },
  { name: 'single tildes', md: 'About ~5 miles, give or take ~1.' },
  { name: 'highlight', md: 'A ==marked== word.' },
  { name: 'equals signs in prose', md: 'So 2 + 2 == 4 and a = b.' },
  { name: 'inline code', md: 'Call `openDoor()` twice.' },
  { name: 'inline code holding stars and underscores', md: 'Type `**not bold**` or `snake_case_name`.' },
  { name: 'inline code with double backticks', md: 'A ``code with ` inside`` span.' },
  { name: 'a stray backtick', md: 'A stray ` backtick.' },
  { name: 'emphasis across words with punctuation', md: '**Bold,** then _italic;_ then `code`.' },
  { name: 'bold touching letters', md: 'un**believ**able and snake_case_words stay.' },
  { name: 'stars with spaces inside', md: 'a ** not bold ** b and 5 * 3 * 2' },
  { name: 'underscores with spaces inside', md: 'a _ not italic _ b and __init__ method' },
  { name: 'unclosed bold', md: 'This **never closes.' },
  { name: 'unclosed italic', md: 'This _never closes.' },
  { name: 'emphasis spanning two lines', md: '**bold starts\nand ends** here' },
  { name: 'adjacent formats', md: '**bold**_italic_~~struck~~==marked==`code`' },
  { name: 'every format nested', md: '**bold _italic ~~struck ==marked==~~_**' },
  { name: 'bold with trailing space inside', md: '**bold **then text' },

  // --------------------------------------------------------------- escapes
  { name: 'escaped stars', md: 'Not \\*narration\\* here.' },
  { name: 'escaped underscores', md: 'A \\_literal\\_ pair.' },
  { name: 'escaped backtick and tilde', md: 'A \\` and a \\~ kept.' },
  { name: 'escaped hash at line start', md: '\\# Not a heading' },
  { name: 'escaped list marker', md: '\\- not a list\n1\\. not numbered' },
  { name: 'escaped brackets', md: 'A \\[bracket\\] and a \\(paren\\).' },
  { name: 'a lone backslash', md: 'a \\ b' },
  { name: 'two backslashes', md: 'a \\\\ b' },
  { name: 'a windows path', md: 'Saved to C:\\Users\\Odalys\\Drafts\\chapter_one.md' },
  { name: 'a trailing backslash', md: 'ends with a backslash\\' },
  { name: 'a backslash line break', md: 'first\\\nsecond' },
  { name: 'inline maths', md: 'Let $\\alpha + \\beta = \\gamma$ hold.' },
  { name: 'display maths', md: '$$\n\\int_0^1 x^2 \\, dx = \\frac{1}{3}\n$$' },
  { name: 'html entities', md: 'Fish &amp; chips, &lt;tag&gt;, &copy; 1924, &#169; and &nbsp;.' },
  { name: 'angle brackets', md: 'if a < b and b > c then <done>' },
  { name: 'pipes in prose', md: 'left | right | centre' },
  { name: 'square brackets in prose', md: 'See [note] and [1] below; also [[Wiki Link]] and [[Page|alias]].' },
  { name: 'curly template tokens', md: '{{char}} greets {{user}} at the door of {{scenario}}.' },
  { name: 'a hash that is not a heading', md: '#hashtag and C# and issue #42' },

  // -------------------------------------------------------------- headings
  { name: 'headings one to six', md: lines('# One', '## Two', '### Three', '#### Four', '##### Five', '###### Six') },
  { name: 'headings with blank lines', md: '# Title\n\nBody text.\n\n## Section\n\nMore.' },
  { name: 'seven hashes', md: '####### Seven' },
  { name: 'heading with no space', md: '#NoSpace' },
  { name: 'heading with closing hashes', md: '## Closed ##' },
  { name: 'heading with emphasis', md: '## A **bold** _move_ in `code`' },
  { name: 'heading with two spaces after the hashes', md: '#  Two spaces' },
  { name: 'heading with trailing spaces', md: '# Trailing   ' },
  { name: 'an empty heading', md: '# ' },
  { name: 'an indented heading', md: '   ## Indented three' },
  { name: 'setext headings', md: 'Title\n=====\n\nSection\n-------\n\nBody.' },

  // ---------------------------------------------------------------- quotes
  { name: 'a quote line', md: '> A quoted line.' },
  { name: 'a two-line quote', md: '> Line one.\n> Line two.' },
  { name: 'a quote with a lazy second line', md: '> Line one.\nLine two, lazy.' },
  { name: 'a quote with no space', md: '>No space after the mark.' },
  { name: 'a nested quote', md: '> Outer.\n>> Inner.\n> > Spaced inner.' },
  { name: 'a quote with a blank quoted line', md: '> First.\n>\n> Second.' },
  { name: 'two quotes split by a blank line', md: '> First.\n\n> Second.' },
  { name: 'a quote with emphasis', md: '> **Bold** and _italic_ in a quote.' },
  { name: 'a quote holding a list', md: '> - one\n> - two' },
  { name: 'a quote holding a heading', md: '> # Quoted heading' },
  { name: 'a callout', md: '> [!note] Remember\n> The tide turns at four.' },

  // ----------------------------------------------------------------- lists
  { name: 'a dash list', md: '- one\n- two\n- three' },
  { name: 'a star list', md: '* one\n* two\n* three' },
  { name: 'a plus list', md: '+ one\n+ two\n+ three' },
  { name: 'mixed markers in one list', md: '- one\n* two\n+ three' },
  { name: 'a numbered list', md: '1. one\n2. two\n3. three' },
  { name: 'a numbered list all ones', md: '1. one\n1. two\n1. three' },
  { name: 'a numbered list from seven', md: '7. seven\n8. eight\n9. nine' },
  { name: 'a numbered list out of order', md: '3. three\n1. one\n2. two' },
  { name: 'a numbered list with parentheses', md: '1) one\n2) two' },
  { name: 'a numbered list from zero', md: '0. zero\n1. one' },
  { name: 'a two-digit numbered list', md: '9. nine\n10. ten\n11. eleven' },
  { name: 'a list with two spaces after the marker', md: '-  two spaces\n-   three spaces' },
  { name: 'a list item with no space', md: '-nospace\n1.nospace' },
  { name: 'an empty list item', md: '- \n- two' },
  { name: 'a bare dash', md: '-' },
  { name: 'a list with blank lines between items', md: '- one\n\n- two\n\n- three' },
  { name: 'a list then a paragraph', md: '- one\n- two\n\nAfter the list.' },
  { name: 'a paragraph then a list, no blank', md: 'Shopping:\n- eggs\n- flour' },
  { name: 'two lists of different kinds', md: '- one\n- two\n1. one\n2. two' },
  { name: 'nested two spaces', md: '- parent\n  - child\n    - grandchild\n- next' },
  { name: 'nested four spaces', md: '- parent\n    - child\n        - grandchild\n- next' },
  { name: 'nested three spaces', md: '- parent\n   - child\n- next' },
  { name: 'nested with tabs', md: '- parent\n\t- child\n\t\t- grandchild' },
  { name: 'nested numbered three spaces', md: '1. parent\n   1. child\n   2. child\n2. next' },
  { name: 'numbered holding bullets', md: '1. parent\n   - child\n   - child\n2. next' },
  { name: 'bullets holding numbered', md: '- parent\n  1. child\n  2. child\n- next' },
  { name: 'a nested list that starts the document', md: '  - indented first\n  - indented second' },
  { name: 'list item continuation line', md: '- first line\n  continued here\n- second' },
  { name: 'list item with a second paragraph', md: '- first\n\n  second paragraph\n- next' },
  { name: 'list item with emphasis and a link', md: '- **Bold** item\n- _Italic_ item\n- [A link](https://example.com/a)' },
  { name: 'check list', md: '- [ ] to do\n- [x] done\n- [X] done, capital' },
  { name: 'check list mixed with plain items', md: '- plain\n- [ ] to do\n- [x] done' },
  { name: 'nested check list', md: '- [ ] parent\n  - [x] child\n  - [ ] child' },
  { name: 'a check box with no text', md: '- [ ]\n- [x]' },
  { name: 'a star check list', md: '* [ ] star to do\n* [x] star done' },
  { name: 'a numbered check list', md: '1. [ ] numbered to do\n2. [x] numbered done' },
  { name: 'brackets that are not a check box', md: '- [y] not a box\n- [] empty brackets\n- [  ] two spaces' },
  { name: 'deep nesting', md: '- a\n  - b\n    - c\n      - d\n        - e' },
  { name: 'dedent by two levels', md: '- a\n  - b\n    - c\n- d' },

  // ------------------------------------------------------------------ code
  { name: 'a fenced block', md: '```\nplain code\n```' },
  { name: 'a fenced block with a language', md: '```ts\nconst lamp: number = 3\n```' },
  { name: 'a fenced block with blank lines', md: '```\none\n\nthree\n\n\nsix\n```' },
  { name: 'a fenced block holding markdown', md: '```md\n# not a heading\n- not a list\n**not bold** and \\* kept\n```' },
  { name: 'a fenced block with indentation', md: '```py\ndef f():\n    return [\n        1,\n\t2,\n    ]\n```' },
  { name: 'a fenced block with trailing spaces', md: '```\nends with spaces   \n```' },
  { name: 'a tilde fence', md: '~~~\ntilde fenced\n~~~' },
  { name: 'a four-backtick fence', md: '````\n```\ninner\n```\n````' },
  { name: 'an unclosed fence', md: '```js\nnever closed\nstill code' },
  { name: 'an empty fence', md: '```\n```' },
  { name: 'a fence with text around it', md: 'Before.\n\n```sh\nnpm run build\n```\n\nAfter.' },
  { name: 'a fence hard against text', md: 'Before.\n```sh\nnpm run build\n```\nAfter.' },
  { name: 'a single-line fence', md: '```inline fence```' },
  { name: 'an indented fence', md: '  ```\n  indented fence\n  ```' },
  { name: 'a fence with an info string', md: '```js title="lamp.js" {1,3}\nlet a\n```' },
  { name: 'a mermaid fence', md: '```mermaid\ngraph TD\n  A[Start] --> B{Choice}\n  B -->|yes| C[End]\n```' },
  { name: 'a fence in a list item', md: '- item\n  ```\n  code in item\n  ```\n- next' },

  // ----------------------------------------------------------------- links
  { name: 'a link', md: 'See [the almanac](https://example.com/almanac) for dates.' },
  { name: 'a link with a title', md: '[the almanac](https://example.com/almanac "Tide tables")' },
  { name: 'a link with emphasis in its text', md: '[**bold** link](https://example.com/b)' },
  { name: 'a bold link', md: '**[bold link](https://example.com/b)**' },
  { name: 'a link with parentheses in the address', md: '[wiki](https://example.com/Lamp_(device))' },
  { name: 'a link with underscores in the address', md: '[notes](https://example.com/my_notes_file.md)' },
  { name: 'a link with an empty address', md: '[nowhere]()' },
  { name: 'a relative link', md: '[chapter two](chapters/02-the-ferry.md)' },
  { name: 'a bare address', md: 'Visit https://example.com/tides?day=4&port=east today.' },
  { name: 'an autolink', md: 'Write to <https://example.com/contact> or <mailto:clerk@example.com>.' },
  { name: 'a reference link', md: 'See [the almanac][alm].\n\n[alm]: https://example.com/almanac "Tide tables"' },
  { name: 'an image', md: '![A lighthouse at dusk](images/lighthouse.png)' },
  { name: 'an image with a title', md: '![A lighthouse](images/lighthouse.png "At dusk")' },
  { name: 'an image inside a link', md: '[![badge](https://example.com/badge.svg)](https://example.com/)' },
  { name: 'a wiki embed', md: '![[lighthouse.png]]' },
  { name: 'a footnote', md: 'The tide was late.[^1]\n\n[^1]: By forty minutes.' },
  { name: 'a document reference', md: 'Read #[scenes/01-opening.md](qtap://Novel%20Drafts/scenes/01-opening.md) first.' },
  { name: 'a document reference with brackets in its name', md: 'See #[notes \\[old\\].md](qtap://Shelf/notes%20%5Bold%5D.md) too.' },
  { name: 'two document references', md: '#[a.md](qtap://Shelf/a.md) and #[b.md](qtap://Shelf/b.md)' },
  { name: 'a hash before an ordinary link', md: '#[not a reference](https://example.com/x)' },

  // ---------------------------------------------------------------- tables
  { name: 'a padded table', md: '| Port | Tide |\n| ---- | ---- |\n| East | 4:10 |\n| West | 5:25 |' },
  { name: 'a tight table', md: '|Port|Tide|\n|---|---|\n|East|4:10|' },
  { name: 'a table with alignment', md: '| Left | Centre | Right |\n| :--- | :----: | ----: |\n| a | b | c |' },
  { name: 'a table with no outer pipes', md: 'Port | Tide\n--- | ---\nEast | 4:10' },
  { name: 'a table with ragged rows', md: '| a | b | c |\n| --- | --- | --- |\n| 1 |\n| 1 | 2 | 3 | 4 |' },
  { name: 'a table with emphasis in cells', md: '| Name | Note |\n| --- | --- |\n| **Odalys** | _late_ and `sure` |' },
  { name: 'a table with escaped pipes', md: '| Expr | Means |\n| --- | --- |\n| a \\| b | either |' },
  { name: 'a table with empty cells', md: '| a | b |\n| --- | --- |\n|  | 2 |\n| 1 |  |' },
  { name: 'a table with short dashes', md: '| a | b |\n| - | - |\n| 1 | 2 |' },
  { name: 'a table between paragraphs', md: 'Before.\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\nAfter.' },
  { name: 'a table hard against text', md: 'Before.\n| a | b |\n| --- | --- |\n| 1 | 2 |\nAfter.' },
  { name: 'a header-only table', md: '| a | b |\n| --- | --- |' },
  { name: 'a table with a link in a cell', md: '| Site |\n| --- |\n| [home](https://example.com/) |' },
  { name: 'a wide table', md: '| Character | Role | First seen | Last seen | Notes |\n| --- | --- | --- | --- | --- |\n| Odalys Finch | Ferry pilot | Chapter 1 | Chapter 9 | Keeps the almanac |\n| Tobias Wren | Lamplighter | Chapter 2 | Chapter 9 | Afraid of the dark |' },

  // ----------------------------------------------------------- other blocks
  { name: 'a rule of dashes', md: 'Above.\n\n---\n\nBelow.' },
  { name: 'a rule of stars', md: 'Above.\n\n***\n\nBelow.' },
  { name: 'a rule of underscores', md: 'Above.\n\n___\n\nBelow.' },
  { name: 'a rule hard against text', md: 'Above.\n---\nBelow.' },
  { name: 'a spaced rule', md: '- - -\n* * *' },
  { name: 'front matter', md: '---\ntitle: The Ferry\ntags: [draft, chapter-one]\ndate: 1924-06-03\n---\n\n# The Ferry\n\nIt left without her.' },
  { name: 'front matter with a list', md: '---\ntitle: Notes\naliases:\n  - ferry notes\n  - harbour\n---\nBody starts at once.' },
  { name: 'an html block', md: '<div class="aside">\n  <p>An <em>aside</em>.</p>\n</div>' },
  { name: 'inline html', md: 'Press <kbd>Ctrl</kbd>+<kbd>S</kbd> to save<br>and carry on.' },
  { name: 'an html comment', md: '<!-- a note to self -->\nVisible text.' },
  { name: 'a details block', md: '<details>\n<summary>Spoiler</summary>\n\nThe lamplighter did it.\n\n</details>' },
  { name: 'a definition-style list', md: 'Term\n: Its meaning.' },

  // ------------------------------------------------------- whole documents
  {
    name: 'a chapter draft',
    md: lines(
      '# Chapter One: The Ferry',
      '',
      'The ferry left without her. _Of course it did._ Odalys stood on the quay with a ticket in one hand and a **very** damp sandwich in the other.',
      '',
      '> "You could swim," said the lamplighter.',
      '> "I could also drown," said Odalys.',
      '',
      '## What she carried',
      '',
      '- one ticket (used)',
      '- one sandwich (regretted)',
      '- the almanac',
      '  - with the tide tables',
      '  - and a pressed fern',
      '',
      '## What she owed',
      '',
      '1. Three shillings to the harbour master',
      '2. An apology to Tobias',
      '3. A letter home',
      '',
      '*She counted it again on her fingers.*',
      '',
      '| Debt | Owed to | Paid |',
      '| --- | --- | --- |',
      '| 3s | Harbour master | no |',
      '| 1 apology | Tobias | no |',
      '',
      'See [the almanac](https://example.com/almanac) for the next sailing.',
      '',
    ),
  },
  {
    name: 'a session log',
    md: lines(
      '---',
      'title: Session 12',
      'players: 4',
      '---',
      '',
      '## Recap',
      '',
      'The party reached the lighthouse at dusk.  ',
      'Nobody had a key.',
      '',
      '### Loot',
      '',
      '* 40 gp',
      '* a brass key (too late)',
      '',
      '### To do',
      '',
      '- [x] Level up',
      '- [ ] Name the boat',
      '- [ ] Ask about the keeper',
      '',
      '```',
      'd20 + 4 = 17  (passed)',
      'd20 + 4 = 6   (did not)',
      '```',
      '',
      '***',
      '',
      'Next week: the stairs.',
    ),
  },
  {
    name: 'a character sheet',
    md: lines(
      '**Name:** {{char}}',
      '**Age:** 34',
      '**Trade:** Ferry pilot',
      '',
      '{{char}} speaks plainly and distrusts {{user}} at first.',
      '',
      '- Likes: tide tables, strong tea',
      '- Dislikes: lateness; fog',
      '',
      '_Voice:_ dry, brief, kind underneath.',
    ),
  },
  {
    name: 'a roleplay turn',
    md: lines(
      '*Odalys folds the ticket in half and looks up.*',
      '',
      '"You are late," she says. *A pause.* "Again."',
      '',
      '((OOC: shall we skip to the crossing?))',
      '',
      '// she is not actually angry',
    ),
  },
  {
    name: 'notes with every kind of whitespace',
    md: lines(
      'Title line   ',
      '',
      '',
      '  indented two',
      '\tindented tab',
      'a\tb\tc',
      '',
      '- item  ',
      '-  item',
      '',
      'last line with no newline',
    ),
  },

  // ------------------------------------------- hard line breaks inside a block
  { name: 'a hard break of two spaces in a quote', md: '> First line  \n> second line' },
  { name: 'a hard break of a backslash in a quote', md: '> First line\\\n> second line' },
  { name: 'a hard break of three spaces in a quote', md: '> First line   \n> second line' },
  { name: 'soft and hard breaks in one quote', md: '> one\n> two  \n> three\\\n> four\n> five' },
  { name: 'a hard break before a blank quote line', md: '> one  \n>\n> two' },
  { name: 'a hard break in formatted quote text', md: '> **Bold line**  \n> _italic line_\\\n> plain' },
  { name: 'a hard break of a backslash in a paragraph', md: 'First line\\\nsecond line' },
  { name: 'a hard break of two spaces in a list item', md: '- one  \n  two\n- three' },
  { name: 'a hard break of a backslash in a list item', md: '- one\\\n  two\n- three' },
  { name: 'a hard break in a numbered item', md: '1. one  \n   two\n2. three' },
  { name: 'a hard break in a heading line', md: '## Title  \nafter' },
  { name: 'an escaped backslash at the end of a quote line', md: '> ends with a backslash \\\\\n> next' },

  // ------------------------------------------------ nested lists of mixed types
  {
    name: 'numbers under bullets under numbers',
    md: lines('1. first', '    - under one', '    - still under one', '        1. deep one', '        2. deep two', '2. second'),
  },
  {
    name: 'check items under numbers under bullets',
    md: lines('- pack', '    1. boots', '    2. rope', '        - [x] coiled', '        - [ ] waxed', '    3. lamp', '- leave'),
  },
  { name: 'a bullet list under a check item', md: lines('- [ ] provisions', '    - bread', '    - salt', '- [x] tickets') },
  { name: 'three bullets nested by marker', md: lines('* outer', '    + middle', '        - inner', '    + middle again', '* outer again') },
  { name: 'a numbered sub-list that starts at four', md: lines('- chapter', '    4. scene four', '    5. scene five', '- epilogue') },
  { name: 'mixed lists nested with two spaces', md: lines('- a', '  1. x', '  2. y', '     - deep', '- b') },
  { name: 'mixed lists nested with tabs', md: lines('- a', '\t1. x', '\t2. y', '\t\t- deep', '- b') },
  { name: 'task items in a numbered list', md: lines('1. [x] done', '2. [ ] not yet', '3. plain') },
  { name: 'task items beside plain bullets', md: lines('- [x] done', '- plain', '- [ ] to do') },
  { name: 'a nested list after two levels at once', md: lines('- a', '        - far in', '- b') },
  { name: 'sibling sub-lists of different types', md: lines('- a', '    - x', '- b', '    1. y', '- c', '    - [ ] z') },
  { name: 'a sub-list under a three-digit number', md: lines('- a', '    99. x', '    100. y', '        * z', '- b') },
  { name: 'a sub-list that changes type half way', md: lines('- a', '    - x', '    1. y', '    - [ ] z', '- b') },

  // ------------------------------------------------------- a very large document
  { name: 'a very large document', md: largeDocument() },
]

/**
 * A long made-up manuscript: a few hundred sections, each with every kind of
 * block, so a mistake that only shows at size (a position counted wrong, a
 * list renumbered) has somewhere to show.
 */
function largeDocument(): string {
  const places = ['Harrow Quay', 'the Salt Stair', 'Mirefield', 'Cold Lantern Row', 'the Ninth Lock', 'Tollin Reach']
  const people = ['Odalys', 'Brannick', 'Sister Wen', 'the ferryman', 'Corvane', 'old Hesper']
  const out: string[] = ['# The Long Crossing', '']
  for (let part = 1; part <= 120; part++) {
    const place = places[part % places.length]
    const who = people[part % people.length]
    const other = people[(part * 5 + 1) % people.length]
    out.push(
      `## Part ${part}: ${place}`,
      '',
      `${who} reached ${place} on the ${part}th morning, **tired** and _not at all_ sure of the way.  `,
      `The tide tables said ~~noon~~ dusk; ${other} said nothing, which was \`worse\`.`,
      '',
      `> "You are late," said ${other}.`,
      `> *${who} did not answer.*`,
      '',
      `- [${part % 2 === 0 ? 'x' : ' '}] pay the toll at ${place}`,
      '- [ ] find the lamp',
      `    ${(part % 90) + 1}. ask ${other}`,
      `    ${(part % 90) + 2}. ask again`,
      '        * and once more',
      '',
      '```text',
      `ledger ${part}`,
      `\tcoin\t${part * 3}`,
      '  rope  ok',
      '```',
      '',
      ...table([
        ['Item', 'Count'],
        ['lamps', String(part)],
        [`[maps](https://example.test/maps/${part})`, String(part * 2)],
      ]),
      '',
      part % 7 === 0 ? '' : `See #[part-${part}.md](qtap://Notes/part-${part}.md) and [the index](https://example.test/index "Index").`,
      '',
    )
  }
  out.push('The end, with no newline after it')
  return out.join('\n')
}

/** A table the way the editor writes one (padded to its widest cells), so the large document is not rewritten. */
function table(rows: string[][]): string[] {
  const widths = rows[0].map((_, column) => Math.max(3, ...rows.map((row) => row[column].length)))
  const line = (cells: string[]): string => `| ${cells.map((cell, column) => cell.padEnd(widths[column])).join(' | ')} |`
  return [line(rows[0]), line(widths.map((width) => '-'.repeat(width))), ...rows.slice(1).map(line)]
}
