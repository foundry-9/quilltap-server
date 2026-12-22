/**
 * Copy, cut and paste inside the editor lose nothing, and plain text comes
 * in with its blank lines.
 *
 * Each case copies a selection through the view's real clipboard path (the
 * HTML and text ProseMirror would put on the clipboard) and pastes that HTML
 * back, then compares what is saved.
 */

import { undo } from 'prosemirror-history'
import type { Node as PMNode } from 'prosemirror-model'
import { TextSelection } from 'prosemirror-state'
import type { EditorView } from 'prosemirror-view'

import { markdownOf, viewOf } from './spec-harness'

/** jsdom has no ClipboardEvent for ProseMirror to make; a browser always has. */
function pasteEvent(): ClipboardEvent {
  return new Event('paste') as ClipboardEvent
}

/** The clipboard's HTML and text for the selection. */
function copy(view: EditorView): { html: string; text: string } {
  const { dom, text } = view.serializeForClipboard(view.state.selection.content())
  return { html: dom.innerHTML, text }
}

/** Cut the selection and paste it back where it was. */
function cutAndPaste(markdown: string): string {
  const view = viewOf(markdown)
  const { html } = copy(view)
  view.dispatch(view.state.tr.deleteSelection())
  view.pasteHTML(html, pasteEvent())
  return markdownOf(view.state.doc)
}

/** Copy everything in `markdown` and paste it into an empty document; the document that results. */
function copyAllInto(markdown: string, target = '‸'): PMNode {
  const source = viewOf(markdown)
  source.dispatch(
    source.state.tr.setSelection(TextSelection.create(source.state.doc, 0, source.state.doc.content.size)),
  )
  const { html } = copy(source)
  const view = viewOf(target)
  view.pasteHTML(html, pasteEvent())
  return view.state.doc
}

const WHOLE_DOCUMENTS: ReadonlyArray<readonly [name: string, markdown: string]> = [
  ['a fenced block with a language', 'before\n```js\nconst a = 1\n\n  indented()\n```\nafter'],
  ['a fenced block with a long fence and an info string', '````md title="x"\n```\ninner\n```\n````'],
  ['a check list', '- [x] done\n- [ ] not yet'],
  ['a numbered list from seven', '7. seven\n8. eight'],
  ['a star list', '* one\n* two'],
  ['a plus list', '+ one\n+ two'],
  ['nested lists of mixed types', '- a\n    1. x\n    2. y\n        - [x] deep\n- b'],
  ['a quote of three lines', '> one\n> two\n> three'],
  ['a quote with a hard break of spaces', '> First line  \n> second line'],
  ['a quote with a hard break of a backslash', '> First line\\\n> second line'],
  ['headings and blank lines', '# One\n\n## Two\n\n\ntext'],
  ['a table', '| a | b |\n| --- | --- |\n| **c** | d |'],
  ['a link with a title', 'see [the map](https://example.test/map "The map") now'],
  ['two links side by side', '[a](u)[b](u)'],
  ['a link partly bold', '[**a** b](https://example.test/)'],
  ['every format', '**b** _i_ ~~s~~ `c` ==h== **_bi_**'],
  ['a document reference', 'see #[notes.md](qtap://Store/notes.md) now'],
  ['a tab in text', 'a\tb'],
]

describe('the clipboard', () => {
  describe('copying a whole document and pasting it into an empty one', () => {
    for (const [name, markdown] of WHOLE_DOCUMENTS) {
      it(`keeps ${name}`, () => {
        const pasted = copyAllInto(markdown)
        // Loaded last, so both are saved with this document's list indentation.
        const source = viewOf(markdown).state.doc
        expect(markdownOf(pasted)).toBe(markdownOf(source))
      })
    }
  })

  describe('cutting a selection and pasting it back', () => {
    const CASES: ReadonlyArray<readonly [name: string, markdown: string]> = [
      ['words in a paragraph', 'one ‸two three‸ four'],
      ['a whole code block and its neighbours', '‸before\n```js\nlet a\n```\nafter‸'],
      ['two items of a check list', '- [ ] a\n- [x] ‸b\n- [ ] c‸\n- [x] d'],
      ['items of a numbered list from three', '3. a\n4. ‸b\n5. c‸\n6. d'],
      ['items of a star list', '* a\n* ‸b\n* c‸\n* d'],
      ['lines of a quote', '> one\n> ‸two\n> three‸\n> four'],
      ['part of a link', 'a [one ‸two‸ three](https://example.test/ "T") b'],
      ['bold text and a reference', 'a **‸b** #[n.md](qtap://S/n.md) c‸ d'],
      ['a hard break in a quote', '> a‸  \n> b‸ c'],
    ]
    for (const [name, markdown] of CASES) {
      it(`puts back ${name}`, () => {
        const saved = markdownOf(viewOf(markdown).state.doc)
        expect(cutAndPaste(markdown)).toBe(saved)
      })
    }
  })

  it('keeps a pasted link apart from the link it was copied from', () => {
    const view = viewOf('‸[a](u)‸')
    const { html } = copy(view)
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, view.state.selection.to)))
    view.pasteHTML(html, pasteEvent())
    expect(markdownOf(view.state.doc)).toBe('[a](u)[a](u)')
  })

  describe('as plain text', () => {
    it('copies a quote with its lines apart', () => {
      expect(copy(viewOf('> ‸one\n> two‸')).text).toBe('one\ntwo')
    })

    it('copies a document reference as its Markdown', () => {
      expect(copy(viewOf('‸see #[notes.md](qtap://Store/notes.md)‸')).text).toBe('see #[notes.md](qtap://Store/notes.md)')
    })

    it('copies blocks a blank line apart', () => {
      expect(copy(viewOf('‸one\ntwo‸')).text).toBe('one\n\ntwo')
    })
  })

  describe('pasting plain text', () => {
    it('keeps every blank line', () => {
      const view = viewOf('‸')
      view.pasteText('First.\n\nSecond.\n\n\nThird.', pasteEvent())
      expect(markdownOf(view.state.doc)).toBe('First.\n\nSecond.\n\n\nThird.')
    })

    it('reads nothing as Markdown', () => {
      const view = viewOf('‸')
      view.pasteText('# not a heading\n- not a list', pasteEvent())
      expect(markdownOf(view.state.doc)).toBe('# not a heading\n- not a list')
    })

    it('goes into a code block as it is written', () => {
      const view = viewOf('```\n    a‸\n```')
      view.pasteText('b\n\nc', pasteEvent())
      expect(markdownOf(view.state.doc)).toBe('```\n    ab\n\nc\n```')
    })

    it('makes new items in a list', () => {
      const view = viewOf('- a‸\n- z')
      view.pasteText('b\nc', pasteEvent())
      expect(markdownOf(view.state.doc)).toBe('- ab\n- c\n- z')
    })

    it('is one step to undo', () => {
      const view = viewOf('x‸')
      const before = view.state.doc
      view.pasteText('a\n\nb', pasteEvent())
      expect(view.state.doc.eq(before)).toBe(false)
      undo(view.state, view.dispatch)
      expect(view.state.doc.eq(before)).toBe(true)
    })
  })

  describe('HTML from somewhere else', () => {
    const paste = (html: string): string => {
      const view = viewOf('‸')
      view.pasteHTML(html, pasteEvent())
      return markdownOf(view.state.doc)
    }

    it('reads a fenced block drawn the way this editor draws one as a code block, not as inline code', () => {
      expect(paste('<code class="qt-lexical-code-block" data-language="js">let a</code>')).toBe('```js\nlet a\n```')
    })

    it('reads a numbered list from its first number', () => {
      expect(paste('<ol start="4"><li>a</li><li>b</li></ol>')).toBe('4. a\n5. b')
    })

    it('reads a check list with its ticks', () => {
      expect(
        paste(
          '<ul class="qt-lexical-checklist"><li role="checkbox" aria-checked="true">a</li><li role="checkbox" aria-checked="false">b</li></ul>',
        ),
      ).toBe('- [x] a\n- [ ] b')
    })

    it('keeps two links to one address apart', () => {
      expect(paste('<p><a href="u">a</a><a href="u">b</a></p>')).toBe('[a](u)[b](u)')
    })
  })
})
