/**
 * @jest-environment jsdom
 */

/**
 * What the formatting toolbar's buttons do: button names, stranded dividers,
 * the code-block watch, each button over the source textarea and over a real
 * rich editor, and the roleplay template's delimiter row.
 */

import {
  codeSource,
  delimitSource,
  formatEditor,
  formatSource,
  indentSource,
  markdownButtonName,
  markStrandedDividers,
  registerCodeBlockWatch,
  sourceState,
  toggleEditorCode,
  toolbarDelimiters,
} from '@/lib/editor/formatting-toolbar'
import { APPLY_DELIMITER_COMMAND, registerFormattingCommands } from '@/lib/editor/lexical/plugins/formatting-commands'
import { getEditorMarkdown, setEditorMarkdown } from '@/lib/editor/lexical/plugins/markdown-bridge'
import { DOC_REFERENCE_DATA_TRANSFORMER } from '@/lib/editor/lexical/doc-reference'
import { composerTransformers } from '@/lib/editor/lexical/markdown-bridge'
import type { TemplateDelimiter } from '@/lib/schemas/template.types'

import { $isListItemNode, $isListNode, type ListItemNode } from '@lexical/list'
import { $createLineBreakNode, $createParagraphNode, $createRangeSelection, $createTextNode, $getRoot, $getSelection, $isTextNode, $setSelection, type ElementNode, type LexicalNode } from 'lexical'

import { mountPluginEditor, seedParagraph, seedCodeBlock, readCaretOffset, flush, type PluginHarness } from '../../../helpers/lexical-plugin-harness'

const state = (value: string, start: number, end = start) => ({ value, start, end })

describe('markdownButtonName', () => {
  it('keeps the glyph a person can see when the words lack it', () => {
    expect(markdownButtonName({ label: 'H4', tooltip: 'Heading 4' })).toBe('Heading 4, H4')
    expect(markdownButtonName({ label: '1. …', tooltip: 'Ordered List' })).toBe('Ordered List, 1')
  })

  it('is the tooltip when the words already hold the label, or the label is a symbol', () => {
    expect(markdownButtonName({ label: 'B', tooltip: 'Bold' })).toBe('Bold')
    expect(markdownButtonName({ label: '•', tooltip: 'Bulleted list' })).toBe('Bulleted list')
    expect(markdownButtonName({ label: '\u201C', tooltip: 'Blockquote' })).toBe('Blockquote')
  })
})

describe('markStrandedDividers', () => {
  function element(className: string, top: number): HTMLElement {
    const el = document.createElement('div')
    el.className = className
    el.getBoundingClientRect = () => ({ top, height: 20 }) as DOMRect
    return el
  }
  const button = (top: number) => element('qt-formatting-button', top)
  const divider = (top: number) => element('qt-formatting-toolbar-divider', top)

  function toolbarOf(...children: HTMLElement[]): HTMLElement {
    const toolbar = document.createElement('div')
    toolbar.append(...children)
    return toolbar
  }

  it('hides a divider at either end of a row and keeps one between neighbours', () => {
    const first = divider(0)
    const between = divider(0)
    const lineEnd = divider(0)
    const lineStart = divider(40)
    const last = divider(40)
    markStrandedDividers(toolbarOf(first, button(0), between, button(1), lineEnd, button(40), button(40), last))
    markStrandedDividers(toolbarOf(button(0), lineStart, button(40)))

    expect(first.dataset.wrapped).toBe('true')
    expect(between.dataset.wrapped).toBeUndefined()
    expect(lineEnd.dataset.wrapped).toBe('true')
    expect(lineStart.dataset.wrapped).toBe('true')
    expect(last.dataset.wrapped).toBe('true')
  })

  it('looks through sections and clears a mark that no longer applies', () => {
    const section = element('qt-formatting-toolbar-section', 500)
    const inside = divider(0)
    inside.dataset.wrapped = 'true'
    section.append(button(0), inside)
    markStrandedDividers(toolbarOf(section, button(0)))
    expect(inside.dataset.wrapped).toBeUndefined()
  })
})

describe('source view buttons', () => {
  it('reads a textarea', () => {
    const textarea = document.createElement('textarea')
    textarea.value = 'Hello there'
    textarea.setSelectionRange(2, 5)
    expect(sourceState(textarea)).toEqual({ value: 'Hello there', start: 2, end: 5 })
  })

  it('wraps a selection in bold and italic marks', () => {
    expect(formatSource(state('Hello', 0, 5), 'bold')?.value).toBe('**Hello**')
    expect(formatSource(state('Hello', 0, 5), 'italic')?.value).toBe('_Hello_')
  })

  it.each([
    ['h1', '# '],
    ['h2', '## '],
    ['h3', '### '],
    ['h4', '#### '],
    ['h5', '##### '],
    ['h6', '###### '],
    ['ul', '- '],
    ['ol', '1. '],
    ['blockquote', '> '],
  ] as const)('%s prefixes the current line', (type, prefix) => {
    expect(formatSource(state('one\ntwo\nthree', 5), type)).toEqual({
      value: `one\n${prefix}two\nthree`,
      cursor: 4 + prefix.length + 3,
    })
  })

  it('prefixes every line a selection touches, the last line and the first included', () => {
    expect(formatSource(state('one\ntwo\nthree', 1, 10), 'ul')?.value).toBe('- one\n- two\n- three')
    expect(formatSource(state('first\nsecond', 0), 'ul')?.value).toBe('- first\nsecond')
  })

  it('prefixes an empty first line, not the one after it', () => {
    expect(formatSource(state('\nabc', 0), 'h1')).toEqual({ value: '# \nabc', cursor: 2 })
  })

  it('answers null for a format with no source form', () => {
    expect(formatSource(state('x', 0), 'strikethrough' as never)).toBeNull()
  })

  it('backticks a selection', () => {
    expect(codeSource(state('run it now', 4, 6)).value).toBe('run `it` now')
  })

  it('makes a fenced block at the caret, on lines of its own', () => {
    expect(codeSource(state('', 0))).toEqual({ value: '```\n\n```', cursor: 4 })
    expect(codeSource(state('Hello', 5))).toEqual({ value: 'Hello\n```\n\n```', cursor: 10 })
    expect(codeSource(state('ab', 1))).toEqual({ value: 'a\n```\n\n```\nb', cursor: 6 })
    expect(codeSource(state('a\n\nb', 2))).toEqual({ value: 'a\n```\n\n```\nb', cursor: 6 })
  })

  it("moves list items by the document's own unit, and only list items", () => {
    const nested = '- a\n    - b\n- c'
    const at = nested.indexOf('c')
    expect(indentSource(state(nested, at), 'indent').value).toBe('- a\n    - b\n    - c')
    expect(indentSource(state(nested, nested.indexOf('b')), 'outdent').value).toBe('- a\n- b\n- c')
    expect(indentSource(state('plain', 0), 'indent').value).toBe('plain')
  })

  it('applies each kind of delimiter', () => {
    const wrap: TemplateDelimiter = { kind: 'wrap', name: 'OOC', buttonName: 'OOC', delimiters: ['((', '))'], style: 's' }
    const line: TemplateDelimiter = { kind: 'linePrefix', name: 'Note', buttonName: 'N', marker: '// ', style: 's' }
    const tag: TemplateDelimiter = { kind: 'tagPrefix', name: 'Who', buttonName: 'W', open: '[', close: ']', style: 's' }
    expect(delimitSource(state('aside', 0, 5), wrap).value).toBe('((aside))')
    expect(delimitSource(state('aside', 2), line).value).toBe('// aside')
    expect(delimitSource(state('one\nAye', 6), tag)).toEqual({ value: 'one\n[]Aye', cursor: 5 })
  })
})

describe('rich editor buttons', () => {
  let harness: PluginHarness

  beforeEach(() => {
    harness = mountPluginEditor(registerFormattingCommands)
  })

  afterEach(() => harness.unmount())

  const blocks = () =>
    harness.editor.getEditorState().read(() =>
      $getRoot()
        .getChildren()
        .map((node) => {
          const tag = (node as unknown as { getTag?: () => string }).getTag?.()
          return `${node.getType()}${tag ? `:${tag}` : ''} ${node.getTextContent()}`
        }),
    )
  const formats = () =>
    harness.editor.getEditorState().read(() =>
      ($getRoot().getFirstChildOrThrow() as ElementNode)
        .getChildren()
        .filter($isTextNode)
        .map((t) => ['bold', 'italic', 'code'].filter((f) => t.hasFormat(f as 'bold'))),
    )
  const selectAll = () =>
    harness.editor.update(
      () => {
        ;($getRoot().getFirstChildOrThrow() as ElementNode).select(0, 1)
      },
      { discrete: true },
    )
  const run = (act: () => void) => {
    act()
    flush(harness.editor)
  }

  it.each(['bold', 'italic'] as const)('%s formats the selection', (type) => {
    seedParagraph(harness.editor, 'word')
    selectAll()
    run(() => formatEditor(harness.editor, type))
    expect(formats()).toEqual([[type]])
  })

  it.each([
    ['h1', 'heading:h1 word'],
    ['h4', 'heading:h4 word'],
    ['h6', 'heading:h6 word'],
    ['ul', 'list:ul word'],
    ['ol', 'list:ol word'],
    ['blockquote', 'quote word'],
  ] as const)('%s turns the block', (type, expected) => {
    seedParagraph(harness.editor, 'word')
    run(() => formatEditor(harness.editor, type))
    expect(blocks()).toEqual([expected])
  })

  it('h2, h3 and h5 make their own headings', () => {
    for (const type of ['h2', 'h3', 'h5'] as const) {
      seedParagraph(harness.editor, 'word')
      run(() => formatEditor(harness.editor, type))
      expect(blocks()).toEqual([`heading:${type} word`])
    }
  })

  it('acts at the end of the first block when nothing is selected', () => {
    seedParagraph(harness.editor, 'word')
    harness.editor.update(() => $setSelection(null), { discrete: true })
    run(() => formatEditor(harness.editor, 'blockquote'))
    expect(blocks()).toEqual(['quote word'])
  })

  it('does nothing in an empty editor', () => {
    run(() => formatEditor(harness.editor, 'blockquote'))
    expect(blocks()).toEqual([])
    run(() => toggleEditorCode(harness.editor))
    expect(blocks()).toEqual([])
  })

  it('marks a selection as inline code', () => {
    seedParagraph(harness.editor, 'word')
    selectAll()
    run(() => toggleEditorCode(harness.editor))
    expect(formats()).toEqual([['code']])
    expect(blocks()).toEqual(['paragraph word'])
  })

  it('turns the block into a code block and back again', () => {
    seedParagraph(harness.editor, 'word')
    run(() => toggleEditorCode(harness.editor))
    expect(blocks()).toEqual(['code word'])
    run(() => toggleEditorCode(harness.editor))
    expect(blocks()).toEqual(['paragraph word'])
  })

  describe("a template's prefix buttons", () => {
    const note: TemplateDelimiter = { kind: 'linePrefix', name: 'Note', buttonName: 'N', marker: '// ', style: 's' }
    const who: TemplateDelimiter = { kind: 'tagPrefix', name: 'Who', buttonName: 'W', open: '[', close: ']', style: 's' }
    const press = (delimiter: TemplateDelimiter) =>
      run(() => harness.editor.dispatchCommand(APPLY_DELIMITER_COMMAND, delimiter))

    /** Every item with words of its own (not the wrapper round a sub-list), in order. */
    const $items = (node: LexicalNode = $getRoot()): ListItemNode[] => {
      const children = 'getChildren' in node ? (node as ElementNode).getChildren() : []
      const own = $isListItemNode(node) && !children.some($isListNode) ? [node] : []
      return [...own, ...children.flatMap((child) => $items(child))]
    }
    const items = () =>
      harness.editor.getEditorState().read(() => $items().map((item) => `${item.getIndent()} ${item.getTextContent()}`))

    /** Load a list and put the caret at the end of its `index`th item. */
    const seedList = (markdown: string, index: number) => {
      setEditorMarkdown(harness.editor, markdown, composerTransformers(DOC_REFERENCE_DATA_TRANSFORMER))
      flush(harness.editor)
      harness.editor.update(() => { $items()[index].selectEnd() }, { discrete: true })
    }

    it("a line prefix marks the caret's list item only, and a second press takes it off", () => {
      seedList('- one\n- two\n- three', 1)
      press(note)
      expect(items()).toEqual(['0 one', '0 // two', '0 three'])
      expect(blocks()).toHaveLength(1)
      press(note)
      expect(items()).toEqual(['0 one', '0 two', '0 three'])
    })

    it("a tag prefix opens the caret's list item only, with the caret inside the tag", () => {
      seedList('1. one\n2. two\n3. three', 1)
      press(who)
      expect(items()).toEqual(['0 one', '0 []two', '0 three'])
      expect(blocks()).toHaveLength(1)
      expect(readCaretOffset(harness.editor)).toBe(1)
    })

    it.each([
      [note, '// '],
      [who, '[]'],
    ])('reaches a nested item without touching its parent, and the parent without its sub-list', (delimiter, prefix) => {
      const nested = '- one\n    - inner\n- two'
      seedList(nested, 1)
      press(delimiter)
      expect(items()).toEqual(['0 one', `1 ${prefix}inner`, '0 two'])
      seedList(nested, 0)
      press(delimiter)
      expect(items()).toEqual([`0 ${prefix}one`, '1 inner', '0 two'])
    })

    it('marks an empty item', () => {
      seedList('- one\n- two', 1)
      harness.editor.update(() => { $items()[1].clear().select() }, { discrete: true })
      press(who)
      expect(items()).toEqual(['0 one', '0 []'])
    })

    it('still marks a paragraph, and leaves a code block alone', () => {
      seedParagraph(harness.editor, 'word')
      press(note)
      expect(blocks()).toEqual(['paragraph // word'])
      seedCodeBlock(harness.editor, 'x = 1')
      press(note)
      expect(blocks()).toEqual(['code x = 1'])
    })

    const transformers = composerTransformers(DOC_REFERENCE_DATA_TRANSFORMER)
    const seed = (markdown: string) => {
      setEditorMarkdown(harness.editor, markdown, transformers)
      flush(harness.editor)
    }
    const saved = () => getEditorMarkdown(harness.editor, transformers)
    const $texts = (node: ElementNode = $getRoot()): LexicalNode[] => node.getAllTextNodes()
    /** Select from the middle of the text node holding `from` to the middle of the one holding `to`. */
    const selectText = (from: string, to: string) =>
      harness.editor.update(
        () => {
          const at = (words: string) => {
            const node = $texts().find((text) => text.getTextContent().includes(words))
            if (!node) throw new Error(`no text holds ${words}`)
            return [node.getKey(), node.getTextContent().indexOf(words) + 1, 'text'] as const
          }
          const selection = $createRangeSelection()
          selection.anchor.set(...at(from))
          selection.focus.set(...at(to))
          $setSelection(selection)
        },
        { discrete: true },
      )
    const selectRoot = (from: number, to: number) =>
      harness.editor.update(() => { $getRoot().select(from, to) }, { discrete: true })
    const selectedText = () => harness.editor.getEditorState().read(() => $getSelection()?.getTextContent())

    const lineOf = 'one **two** see [the map](https://example.com) now'
    it.each([
      ['a paragraph', lineOf, 'one', (prefix: string) => `${prefix}${lineOf}`],
      ['a list item', `- ${lineOf}\n- last`, 'now', (prefix: string) => `- ${prefix}${lineOf}\n- last`],
      ['a block opening with bold', '**two** three', 'two', (prefix: string) => `${prefix}**two** three`],
      ['a block opening with a link', '[the map](https://example.com) now', 'map', (prefix: string) => `${prefix}[the map](https://example.com) now`],
      ['a block that is only a link', '- [the map](https://example.com)', 'map', (prefix: string) => `- ${prefix}[the map](https://example.com)`],
    ])('keeps the formatting and links of %s', (_where, markdown, caret, expected) => {
      seed(markdown)
      selectText(caret, caret)
      press(note)
      expect(saved()).toBe(expected('// '))
      press(note)
      expect(saved()).toBe(markdown)

      seed(markdown)
      selectText(caret, caret)
      press(who)
      expect(saved().replaceAll('\\', '')).toBe(expected('[]'))
      expect(readCaretOffset(harness.editor)).toBe(1)
    })

    // A blank line is an empty paragraph here, and is marked as the source view marks it.
    it.each([
      ['paragraphs', 'one\n\ntwo\n\nthree', '// one\n// \n// two\n// \n// three'],
      ['list items', '- one\n- two\n- three', '- // one\n- // two\n- // three'],
      ['blocks, some marked already', '// one\n\ntwo\n\n// three', '// // one\n// \n// two\n// \n// // three'],
      ['blocks of different kinds', '# one\n\n- two\n\n> three', '# // one\n// \n- // two\n// \n> // three'],
    ])('a line prefix marks every one of the selected %s, then unmarks them', (_what, before, after) => {
      for (const [from, to] of [['one', 'three'], ['three', 'one']]) {
        seed(before)
        selectText(from, to)
        const words = selectedText()
        press(note)
        expect(saved()).toBe(after)
        if (before.startsWith('one')) expect(after).toBe(delimitSource(state(before, 0, before.length), note).value)
        press(note)
        expect(saved()).toBe(before)
        expect(selectedText()).toBe(words)
      }
    })

    it('leaves the blocks outside the selection alone', () => {
      seed('one\n\ntwo\n\nthree\n\nfour')
      selectText('two', 'three')
      press(note)
      expect(saved()).toBe('one\n\n// two\n// \n// three\n\nfour')
    })

    it('a tag prefix opens only the block a selection begins in, whichever way it was made', () => {
      for (const [from, to] of [['one', 'two'], ['two', 'one']]) {
        seed('- one\n- two')
        selectText(from, to)
        press(who)
        expect(items()).toEqual(['0 []one', '0 two'])
        expect(readCaretOffset(harness.editor)).toBe(1)
      }
    })

    it('marks the blocks a selection on the document itself covers', () => {
      const text = 'one\n\ntwo\n\nthree'
      seed(text)
      selectRoot(0, 5)
      press(note)
      expect(saved()).toBe('// one\n// \n// two\n// \n// three')
      press(note)
      expect(saved()).toBe(text)

      selectRoot(0, 3)
      press(note)
      expect(saved()).toBe('// one\n// \n// two\n\nthree')

      for (const [offset, marked] of [[2, 'one\n\n// two\n\nthree'], [5, 'one\n\ntwo\n\n// three']] as const) {
        seed(text)
        selectRoot(offset, offset)
        press(note)
        expect(saved()).toBe(marked)
      }

      seed(text)
      selectRoot(2, 5)
      press(who)
      expect(blocks()).toEqual(['paragraph one', 'paragraph ', 'paragraph []two', 'paragraph ', 'paragraph three'])
    })

    it.each([[note, '// ', 3], [who, '[]', 1]] as const)('starts a line in an empty document', (delimiter, text, caret) => {
      harness.editor.update(() => { $getRoot().clear().select() }, { discrete: true })
      press(delimiter)
      expect(blocks()).toEqual([`paragraph ${text}`])
      expect(readCaretOffset(harness.editor)).toBe(caret)
    })

    it('puts the caret after the marker in an empty item', () => {
      seedList('- one\n- two', 1)
      harness.editor.update(() => { $items()[1].clear().select() }, { discrete: true })
      press(note)
      expect(items()).toEqual(['0 one', '0 // '])
      expect(readCaretOffset(harness.editor)).toBe(3)
      press(note)
      expect(items()).toEqual(['0 one', '0 '])
    })

    it('passes over a code block among the selected ones', () => {
      const text = 'one\n\n```\nx = 1\n```\n\nthree'
      seed(text)
      selectText('one', 'three')
      press(note)
      expect(saved()).toBe('// one\n// \n```\nx = 1\n```\n// \n// three')
      press(note)
      expect(saved()).toBe(text)
    })

    it('marks selected nested items without their parent', () => {
      seed('- one\n    - inner\n    - other\n- two')
      selectText('inner', 'other')
      press(note)
      expect(items()).toEqual(['0 one', '1 // inner', '1 // other', '0 two'])
    })

    describe('in a paragraph with soft breaks', () => {
      /** One paragraph: `one`, a bold `two`, `three` and an empty last line. */
      const seedSoft = () =>
        harness.editor.update(
          () => {
            const paragraph = $createParagraphNode()
            paragraph.append(
              $createTextNode('one'), $createLineBreakNode(),
              $createTextNode('two').toggleFormat('bold'), $createLineBreakNode(),
              $createTextNode('three'), $createLineBreakNode(),
            )
            $getRoot().clear().append(paragraph)
          },
          { discrete: true },
        )
      const selectSoft = (from: number, to: number) =>
        harness.editor.update(() => { ($getRoot().getFirstChildOrThrow() as ElementNode).select(from, to) }, { discrete: true })

      it.each([
        ['one', 'one', '// one\ntwo\nthree\n'],
        ['two', 'two', 'one\n// two\nthree\n'],
        ['two', 'three', 'one\n// two\n// three\n'],
        ['three', 'one', '// one\n// two\n// three\n'],
      ])('a line prefix marks only the lines from %s to %s, and gives them back', (from, to, after) => {
        seedSoft()
        selectText(from, to)
        press(note)
        expect(blocks()).toEqual([`paragraph ${after}`])
        press(note)
        expect(blocks()).toEqual(['paragraph one\ntwo\nthree\n'])
        expect(formats()).toEqual([[], ['bold'], []])
      })

      it('marks every line when the selection covers the paragraph from outside', () => {
        seedSoft()
        selectRoot(0, 1)
        press(note)
        expect(blocks()).toEqual(['paragraph // one\n// two\n// three\n// '])
      })

      it('marks the empty last line, with the caret after the marker', () => {
        seedSoft()
        selectSoft(6, 6)
        press(note)
        expect(blocks()).toEqual(['paragraph one\ntwo\nthree\n// '])
        expect(readCaretOffset(harness.editor)).toBe(3)
      })

      it.each([
        ['two', 'two', 'one\n[]two\nthree\n'],
        ['three', 'three', 'one\ntwo\n[]three\n'],
        ['three', 'two', 'one\n[]two\nthree\n'],
      ])('a tag prefix opens the line a selection from %s to %s begins in', (from, to, after) => {
        seedSoft()
        selectText(from, to)
        press(who)
        expect(blocks()).toEqual([`paragraph ${after}`])
        expect(readCaretOffset(harness.editor)).toBe(1)
      })
    })

    describe('around a table', () => {
      const table = '| x   | y   |\n| --- | --- |\n| 1   | 2   |'
      const text = `one\n\n${table}\n\nthree`

      it('passes over a table among the selected blocks', () => {
        for (const select of [() => selectRoot(0, 5), () => selectText('one', 'three')]) {
          seed(text)
          expect(blocks()).toHaveLength(5)
          select()
          press(note)
          expect(saved()).toBe(`// one\n// \n${table}\n// \n// three`)
          press(note)
          expect(saved()).toBe(text)
        }
      })

      it('leaves a table alone when nothing else is selected', () => {
        for (const delimiter of [note, who]) {
          seed(text)
          selectRoot(2, 3)
          press(delimiter)
          expect(saved()).toBe(text)
        }
      })

      it('marks the text of a cell the selection stays inside', () => {
        seed(text)
        selectText('x', 'x')
        press(note)
        expect(saved()).toContain('| // x | y   |')
        press(note)
        expect(saved()).toBe(text)
      })
    })

    it('takes off a marker that has been made bold with its line', () => {
      seed('**// two** three')
      selectText('three', 'three')
      press(note)
      expect(saved()).toBe('**two** three')
      seed('**//** three')
      selectText('three', 'three')
      press(note)
      expect(saved()).toBe('three')
    })
  })

  it('reports whether the caret is in a code block, until unregistered', () => {
    const seen = jest.fn()
    const stop = registerCodeBlockWatch(harness.editor, seen)

    seedCodeBlock(harness.editor, 'x = 1')
    expect(seen).toHaveBeenLastCalledWith(true)
    seedParagraph(harness.editor, 'word')
    expect(seen).toHaveBeenLastCalledWith(false)
    seedCodeBlock(harness.editor, 'x = 1')
    harness.editor.update(() => $setSelection(null), { discrete: true })
    expect(seen).toHaveBeenLastCalledWith(false)

    stop()
    seen.mockClear()
    seedCodeBlock(harness.editor, 'y')
    expect(seen).not.toHaveBeenCalled()
  })
})

describe('toolbarDelimiters', () => {
  const ooc: TemplateDelimiter = { kind: 'wrap', name: 'OOC', buttonName: 'OOC', delimiters: ['((', '))'], style: 's' }
  const stars: TemplateDelimiter = { kind: 'wrap', name: 'Action', buttonName: 'Act', delimiters: '*', style: 's' }
  const opens: TemplateDelimiter = { kind: 'wrap', name: 'Half', buttonName: 'H', delimiters: ['*', '+'], style: 's' }

  it("is the template's own buttons when it has no narration delimiters", () => {
    const own = [ooc]
    const offered = toolbarDelimiters(null, own)
    expect(offered).toEqual([ooc])
    expect(offered).not.toBe(own)
    expect(toolbarDelimiters(undefined, undefined)).toEqual([])
  })

  it('puts narration first and drops a button that would do the same', () => {
    const offered = toolbarDelimiters('*', [ooc, stars, opens])
    expect(offered.map((d) => d.buttonName)).toEqual(['Nar', 'OOC', 'H'])
    expect(offered[0]).toMatchObject({ kind: 'wrap', name: 'Narration', delimiters: '*', style: 'qt-chat-narration' })
  })

  it('matches a narration pair by both ends', () => {
    expect(toolbarDelimiters(['((', '))'], [ooc, stars]).map((d) => d.buttonName)).toEqual(['Nar', 'Act'])
    expect(toolbarDelimiters(['((', ']'], [ooc]).map((d) => d.buttonName)).toEqual(['Nar', 'OOC'])
    expect(toolbarDelimiters(['<', '))'], [ooc]).map((d) => d.buttonName)).toEqual(['Nar', 'OOC'])
    expect(toolbarDelimiters('*', undefined).map((d) => d.buttonName)).toEqual(['Nar'])
  })
})
