/**
 * @jest-environment jsdom
 */

/**
 * The line-start half of the `@` typeahead: which nodes start a line a query
 * can live on, finding that line again, and taking the `@` off with the caret
 * kept where the writer left it.
 */

import { $createListItemNode, $createListNode } from '@lexical/list'
import { $createHeadingNode } from '@lexical/rich-text'
import { $createTableCellNode, $createTableNode, $createTableRowNode } from '@lexical/table'
import {
  $createLineBreakNode,
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $getSelection,
  $isRangeSelection,
  $isTextNode,
  $setSelection,
  type ParagraphNode,
  type TextNode,
} from 'lexical'

import { $dropLeadingCharacter, $firstNodeOfLine, $lineStartOf } from '@/lib/editor/lexical/mention-line-start'
import { mountPluginEditor, type PluginHarness } from '../../../../helpers/lexical-plugin-harness'

let harness: PluginHarness

beforeEach(() => {
  harness = mountPluginEditor()
})

afterEach(() => harness.unmount())

function inEditor(body: () => void): void {
  harness.editor.update(body, { discrete: true })
}

/** A paragraph of the given lines, one text node per non-empty line. */
function paragraphOf(...lines: string[]): { paragraph: ParagraphNode; texts: TextNode[] } {
  const paragraph = $createParagraphNode()
  const texts: TextNode[] = []
  lines.forEach((line, i) => {
    if (i > 0) paragraph.append($createLineBreakNode())
    if (line) {
      const text = $createTextNode(line)
      texts.push(text)
      paragraph.append(text)
    }
  })
  $getRoot().clear().append(paragraph)
  return { paragraph, texts }
}

describe('$lineStartOf', () => {
  it('names the paragraph and counts soft line breaks', () => {
    inEditor(() => {
      const { paragraph, texts } = paragraphOf('one', '', '@Perpetua')
      expect($lineStartOf(texts[0])).toEqual({ paragraph, lineIndex: 0 })
      expect($lineStartOf(texts[1])).toEqual({ paragraph, lineIndex: 2 })
    })
  })

  it('refuses a node that does not start its line', () => {
    inEditor(() => {
      const { paragraph } = paragraphOf('hello ')
      const second = $createTextNode('@Perpetua').setFormat('bold')
      paragraph.append(second)
      expect($lineStartOf(second)).toBeNull()
    })
  })

  it('refuses a heading', () => {
    inEditor(() => {
      const text = $createTextNode('@Perpetua')
      $getRoot().clear().append($createHeadingNode('h2').append(text))
      expect($lineStartOf(text)).toBeNull()
    })
  })

  it('refuses a list item', () => {
    inEditor(() => {
      const item = $createListItemNode()
      const text = $createTextNode('@Perpetua')
      item.append(text)
      $getRoot().clear().append($createListNode('bullet').append(item))
      expect($lineStartOf(text)).toBeNull()
    })
  })

  it('refuses a paragraph inside a table cell', () => {
    inEditor(() => {
      const text = $createTextNode('@Perpetua')
      const cell = $createTableCellNode().append($createParagraphNode().append(text))
      $getRoot().clear().append($createTableNode().append($createTableRowNode().append(cell)))
      expect($lineStartOf(text)).toBeNull()
    })
  })
})

describe('$firstNodeOfLine', () => {
  it('finds the first node of each line', () => {
    inEditor(() => {
      const { paragraph, texts } = paragraphOf('one', 'two', 'three')
      expect($firstNodeOfLine(paragraph, 0)?.getKey()).toBe(texts[0].getKey())
      expect($firstNodeOfLine(paragraph, 1)?.getKey()).toBe(texts[1].getKey())
      expect($firstNodeOfLine(paragraph, 2)?.getKey()).toBe(texts[2].getKey())
    })
  })

  it('is null for an empty line, a line past the end and an empty paragraph', () => {
    inEditor(() => {
      const { paragraph } = paragraphOf('one', '', 'three')
      expect($firstNodeOfLine(paragraph, 1)).toBeNull()
      expect($firstNodeOfLine(paragraph, 7)).toBeNull()
      expect($firstNodeOfLine(paragraphOf('').paragraph, 0)).toBeNull()
    })
  })
})

describe('$dropLeadingCharacter', () => {
  function run(anchor: number, focus = anchor): { text: string; anchor: number; focus: number } {
    let node!: TextNode
    inEditor(() => {
      node = paragraphOf('@Perpetua, hello').texts[0]
      node.select(anchor, focus)
      $dropLeadingCharacter(node)
    })
    let result = { text: '', anchor: -1, focus: -1 }
    harness.editor.getEditorState().read(() => {
      const selection = $getSelection()
      const text = $getRoot().getFirstDescendant()
      if ($isTextNode(text) && $isRangeSelection(selection)) {
        result = { text: text.getTextContent(), anchor: selection.anchor.offset, focus: selection.focus.offset }
      }
    })
    return result
  }

  it('removes the @ and keeps the caret beside the same letter', () => {
    expect(run(10)).toEqual({ text: 'Perpetua, hello', anchor: 9, focus: 9 })
  })

  it('moves both ends of a selection', () => {
    expect(run(2, 6)).toEqual({ text: 'Perpetua, hello', anchor: 1, focus: 5 })
  })

  it('leaves a caret at the very start where it is', () => {
    expect(run(0)).toEqual({ text: 'Perpetua, hello', anchor: 0, focus: 0 })
  })

  it('leaves a caret in another node alone', () => {
    let node!: TextNode
    let other!: TextNode
    inEditor(() => {
      const { texts } = paragraphOf('@Perpetua', 'later')
      node = texts[0]
      other = texts[1]
      other.select(3, 3)
      $dropLeadingCharacter(node)
      const selection = $getSelection()
      expect($isRangeSelection(selection) && [selection.anchor.key, selection.anchor.offset]).toEqual([other.getKey(), 3])
    })
  })

  it('works with no selection at all', () => {
    inEditor(() => {
      const node = paragraphOf('@Perpetua').texts[0]
      $setSelection(null)
      $dropLeadingCharacter(node)
      expect(node.getTextContent()).toBe('Perpetua')
    })
  })
})
