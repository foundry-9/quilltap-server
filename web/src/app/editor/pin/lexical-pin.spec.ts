import { $getRoot, $isElementNode, $isTabNode, $isTextNode, type LexicalNode, type TextNode } from 'lexical'
import { afterEach, describe, expect, it } from 'vitest'

import { getEditorMarkdown, setEditorMarkdown } from '@/lib/editor/lexical/plugins/markdown-bridge'

import { EDITOR_TRANSFORMERS, mountLexical, type LexicalMount } from '../lexical-mount'
import record from './lexical-pin.json'

/**
 * The pin (5.0 spec 2 §5.7). `lexical-pin.json` is what today's Lexical
 * editor saves for each document of the corpus, recorded by
 * `__tests__/unit/editor-pin/lexical-pin.test.ts`. This editor must write the
 * same bytes: for a document opened and saved with nothing typed, and for the
 * same document after one small edit. Here the document is loaded into the
 * editor `qt-rich-editor` mounts and saved from it, by the two functions the
 * component calls.
 *
 * It is also the round-trip corpus. A round trip through the editor must not
 * change a character the user did not type, so beyond agreeing with React:
 *
 *  - every document React saves unchanged is saved unchanged here, byte for
 *    byte, and the documents React itself changes are the ones listed in
 *    `REACT_CHANGES_ON_SAVE`, no more and no fewer
 *  - a second save changes nothing
 *  - the one-letter edit shows in the saved document as that one letter,
 *    except in the cases listed in `EDIT_WRITES_MORE_THAN_THE_LETTER`.
 */

interface PinRecord {
  name: string
  md: string
  saved: string
  resaved?: string
  edited: string
}

const PIN = record as PinRecord[]

const mounts: LexicalMount[] = []

afterEach(() => {
  for (const mount of mounts.splice(0)) {
    const element = mount.editor.getRootElement()
    mount.dispose()
    element?.remove()
  }
})

/** The letter the recorded edit adds (`PIN_EDIT_TEXT` in the recorder). */
const EDIT = 'Z'

/**
 * Documents today's React editor rewrites when they are opened and saved
 * untouched, each with what it does. The Angular editor, being the same editor, does the same
 * none is "improved". A document in the corpus that is not named here must
 * come back byte for byte.
 */
const REACT_CHANGES_ON_SAVE: Record<string, string> = {
  'bold with underscores': '`__bold__` is written `**bold**`',
  'bold italic, underscore then stars': '`_**x**_` is written `**_x_**`',
  'inline code with double backticks': 'a double-backtick span gains a space inside each fence',
  'underscores with spaces inside': '`__init__` is read as bold and written `**init**`',
  'escaped stars': '`\\*` loses its backslash',
  'escaped underscores': '`\\_` loses its backslash',
  'escaped backtick and tilde': '`\\`` and `\\~` lose their backslashes',
  'escaped hash at line start': '`\\#` loses its backslash, so the line becomes a heading on the next load',
  'escaped list marker': '`\\-` and `1\\.` lose their backslashes, so the lines become list items on the next load',
  'escaped brackets': '`\\[`, `\\]`, `\\(` and `\\)` lose their backslashes',
  'two backslashes': '`\\\\` is written as one backslash',
  'an escaped backslash at the end of a quote line':
    '`\\\\` at the end of a quote line is written as one backslash, which is a hard line break on the next load',
  'display maths': '`\\,` loses its backslash',
  'html entities': 'a numeric entity (`&#169;`) is written as its character',
  'mixed markers in one list': 'a list takes the bullet of its last item',
  'a numbered list all ones': 'a numbered list is renumbered from its first number',
  'a numbered list out of order': 'a numbered list is renumbered from its first number',
  'nested with tabs': 'tab indentation of a sub-list becomes four spaces',
  'mixed lists nested with tabs': 'tab indentation of a sub-list becomes four spaces',
  'a sub-list under a three-digit number': 'a list nested under item 100 of a sub-list is indented one more space, to the width of its number',
  'a nested list that starts the document': 'a list indented at the start of the document loses its indentation',
  'check list': '`[X]` is written `[x]`',
  'brackets that are not a check box': '`- []` is read as an unchecked box and written `- [ ]`',
  'a fenced block holding markdown': '`\\*` inside a fence loses its backslash',
  'an unclosed fence': 'a fence left open is closed',
  'a single-line fence': 'a fence opened and closed on one line is written over three',
  'an indented fence': 'an indented fence loses its indentation',
  'a fence in a list item': 'a fence inside a list item loses its indentation and leaves the list',
  'a bold link': '`**[x](u)**` is written `[**x**](u)`',
  'a link with parentheses in the address': 'parentheses in a link address are escaped',
  'a link with an empty address': '`[x]()` is written `[x](<>)`',
  'a document reference with brackets in its name': 'escaped brackets in a reference name lose their backslashes',
  'a tight table': 'a table is padded to its widest cells',
  'a table with alignment': 'a table is padded, and its alignment row is written without colons',
  'a table with ragged rows': 'a table is padded, a short row filled and a long row cut to the header',
  'a table with emphasis in cells': 'a table is padded to its widest cells',
  'a table with escaped pipes': 'a table is padded to its widest cells',
  'a table with empty cells': 'a table is padded to its widest cells',
  'a table between paragraphs': 'a table is padded to its widest cells',
  'a table hard against text': 'a table is padded to its widest cells',
  'a header-only table': 'a table is padded to its widest cells',
  'a table with a link in a cell': 'a table is padded to its widest cells',
  'a wide table': 'a table is padded to its widest cells',
  'a spaced rule': '`- - -` is read as a list item and takes the bullet of the next',
  'front matter with a list': 'an indented list in front matter loses its indentation (Document Mode keeps front matter out of the editor)',
  'a chapter draft': 'its table is padded to its widest cells',
}

/**
 * Documents where today's React editor, given the one-letter edit, writes
 * more than that letter. The Angular editor writes the same.
 */
const EDIT_WRITES_MORE_THAN_THE_LETTER: Record<string, string> = {
  'italic with underscores': 'a letter that ends a word hard against `_italic_` is written as an entity (`&#90;`), so the underscore still opens',
  'italic inside bold': 'the same entity, inside bold',
  'every format nested': 'the same entity, inside bold',
  'an empty fence': 'an empty fence gains the line the letter is on',
  'a padded table': 'the table is padded again to its widest cells',
  'a tight table': 'the table is padded again to its widest cells',
  'a table with alignment': 'the table is padded again to its widest cells',
  'a table with ragged rows': 'the cell keeps its width: the letter takes the place of one padding space',
  'a table with emphasis in cells': 'the cell keeps its width: the letter takes the place of one padding space',
  'a table with escaped pipes': 'the cell keeps its width: the letter takes the place of one padding space',
  'a table with empty cells': 'the cell keeps its width: the letter takes the place of one padding space',
  'a header-only table': 'the cell keeps its width: the letter takes the place of one padding space',
  'a table with a link in a cell': 'the cell keeps its width: the letter takes the place of one padding space',
  'a wide table': 'the cell keeps its width: the letter takes the place of one padding space',
}

/** A mounted editor holding `markdown`, as `qt-rich-editor` loads it. */
function open(markdown: string): LexicalMount {
  const element = document.createElement('div')
  element.contentEditable = 'true'
  document.body.appendChild(element)
  const mount = mountLexical(element, {
    namespace: 'editor-pin',
    editable: true,
    tables: true,
    onError: (error) => {
      throw error
    },
  })
  setEditorMarkdown(mount.editor, markdown, EDITOR_TRANSFORMERS)
  // The load is a batched update; commit it before anything reads.
  mount.editor.update(() => {}, { discrete: true })
  mounts.push(mount)
  return mount
}

/** What `qt-rich-editor`'s `getMarkdown()` returns. */
function save(mount: LexicalMount): string {
  return getEditorMarkdown(mount.editor, EDITOR_TRANSFORMERS)
}

/** The first run of text in document order (a tab is not one), or null in a document with none. */
function $firstText(node: LexicalNode): TextNode | null {
  if ($isTextNode(node)) return $isTabNode(node) || node.getTextContent() === '' ? null : node
  if ($isElementNode(node)) {
    for (const child of node.getChildren()) {
      const found = $firstText(child)
      if (found) return found
    }
  }
  return null
}

/**
 * The recorded edit, as the recorder makes it: the letter joins the end of
 * the first run of text, in that run's own format. A document with no text
 * gets it in its first block.
 */
function typeLetter(mount: LexicalMount): LexicalMount {
  mount.editor.update(
    () => {
      const first = $firstText($getRoot())
      if (first) {
        first.setTextContent(first.getTextContent() + EDIT)
        return
      }
      $getRoot().selectStart().insertText(EDIT)
    },
    { discrete: true },
  )
  return mount
}

/** Whether `longer` is `shorter` with exactly one `EDIT` letter added. */
function isOneLetterMore(shorter: string, longer: string): boolean {
  if (longer.length !== shorter.length + EDIT.length) return false
  for (let i = longer.indexOf(EDIT); i !== -1; i = longer.indexOf(EDIT, i + 1)) {
    if (longer.slice(0, i) + longer.slice(i + EDIT.length) === shorter) return true
  }
  return false
}

describe('the pin: this editor saves what the Lexical editor saves', () => {
  it('has a record to hold to', () => {
    expect(PIN.length).toBeGreaterThanOrEqual(225)
  })

  for (const entry of PIN) {
    it(`untouched: ${entry.name}`, () => {
      expect(save(open(entry.md))).toBe(entry.saved)
    })

    it(`one letter typed: ${entry.name}`, () => {
      expect(save(typeLetter(open(entry.md)))).toBe(entry.edited)
    })
  }
})

describe('the round trip: nothing changes that the user did not type', () => {
  it('names exactly the documents React rewrites on an untouched save', () => {
    const changed = PIN.filter((entry) => entry.saved !== entry.md).map((entry) => entry.name)
    expect(changed.sort()).toEqual(Object.keys(REACT_CHANGES_ON_SAVE).sort())
  })

  it('names exactly the documents where the edit writes more than its letter', () => {
    const more = PIN.filter((entry) => !isOneLetterMore(entry.saved, entry.edited)).map((entry) => entry.name)
    expect(more.sort()).toEqual(Object.keys(EDIT_WRITES_MORE_THAN_THE_LETTER).sort())
  })

  for (const entry of PIN) {
    const reactChanges = entry.name in REACT_CHANGES_ON_SAVE

    it(`${reactChanges ? 'changed as React changes it' : 'byte for byte'}: ${entry.name}`, () => {
      const saved = save(open(entry.md))
      if (reactChanges) expect(saved).not.toBe(entry.md)
      else expect(saved).toBe(entry.md)
    })

    it(`a second save changes nothing: ${entry.name}`, () => {
      const saved = save(open(entry.md))
      expect(save(open(saved))).toBe(saved)
    })

    if (!(entry.name in EDIT_WRITES_MORE_THAN_THE_LETTER)) {
      it(`the edit is the only difference: ${entry.name}`, () => {
        const mount = open(entry.md)
        const before = save(mount)
        const after = save(typeLetter(mount))
        expect(isOneLetterMore(before, after)).toBe(true)
      })
    }
  }
})
