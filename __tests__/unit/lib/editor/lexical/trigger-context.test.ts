/**
 * @jest-environment jsdom
 */
/**
 * What the composer's typeaheads know of the caret: the text before it, the
 * places a typing aid stays out of, and whether an opener is glued to the run
 * before.
 */

import {
  $createNodeSelection,
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $setSelection,
  type LexicalEditor,
  type TextNode,
} from 'lexical'

import type { TriggerConfig } from '@/lib/char-insert/types'
import { $isGluedToPreviousRun, $textBeforeCursor } from '@/lib/editor/lexical/trigger-context'
import {
  mountPluginEditor,
  seedCodeBlock,
  seedInlineCode,
  seedParagraph,
  type PluginHarness,
} from '@/__tests__/helpers/lexical-plugin-harness'

let harness: PluginHarness
let editor: LexicalEditor

beforeEach(() => {
  harness = mountPluginEditor()
  editor = harness.editor
})
afterEach(() => harness.unmount())

function before(): string | null {
  let text: string | null = null
  editor.getEditorState().read(() => {
    text = $textBeforeCursor()?.text ?? null
  })
  return text
}

/** One paragraph holding `runs`; `place` puts the selection. */
function seedRuns(runs: Array<{ text: string; format?: 'bold'; mode?: 'token' }>, place: (nodes: TextNode[]) => void) {
  editor.update(
    () => {
      const paragraph = $createParagraphNode()
      const nodes = runs.map((run) => {
        const node = $createTextNode(run.text)
        if (run.format) node.setFormat(run.format)
        if (run.mode) node.setMode(run.mode)
        return node
      })
      paragraph.append(...nodes)
      $getRoot().clear().append(paragraph)
      place(nodes)
    },
    { discrete: true },
  )
}

describe('$textBeforeCursor', () => {
  it('gives the caret’s node and the text up to the caret', () => {
    seedRuns([{ text: 'hello :smi and more' }], ([node]) => node.select(10, 10))
    editor.getEditorState().read(() => {
      const context = $textBeforeCursor()
      expect(context?.text).toBe('hello :smi')
      expect(context?.node.getTextContent()).toBe('hello :smi and more')
    })
  })

  it('stays out of a range, and of no selection at all', () => {
    seedRuns([{ text: 'hello' }], ([node]) => node.select(1, 4))
    expect(before()).toBeNull()
    editor.update(() => $setSelection(null), { discrete: true })
    expect(before()).toBeNull()
  })

  it('stays out of a selection that is not a range', () => {
    seedParagraph(editor, 'hello')
    editor.update(() => $setSelection($createNodeSelection()), { discrete: true })
    expect(before()).toBeNull()
  })

  it('stays out of code, fenced or inline', () => {
    seedCodeBlock(editor, 'a :smi')
    expect(before()).toBeNull()
    seedInlineCode(editor, 'a :smi')
    expect(before()).toBeNull()
  })

  it('stays out of an element anchor and of a token run', () => {
    editor.update(
      () => {
        const paragraph = $createParagraphNode()
        $getRoot().clear().append(paragraph)
        paragraph.select(0, 0)
      },
      { discrete: true },
    )
    expect(before()).toBeNull()
    seedRuns([{ text: '@Name', mode: 'token' }], ([node]) => node.select(5, 5))
    expect(before()).toBeNull()
  })
})

describe('$isGluedToPreviousRun', () => {
  const loose = { opener: '\\', openerContext: 'anything-but-opener' } as TriggerConfig

  function glued(previous: string | null, start: number, config?: TriggerConfig): boolean {
    const runs: Array<{ text: string; format?: 'bold' }> = [{ text: ':smi' }]
    if (previous !== null) runs.unshift({ text: previous, format: 'bold' })
    let result = false
    seedRuns(runs, (nodes) => {
      result = $isGluedToPreviousRun(nodes[nodes.length - 1], start, config)
    })
    return result
  }

  it('is glued to a word in the run before, not to a space or bracket', () => {
    expect(glued('bold', 0)).toBe(true)
    expect(glued('bold ', 0)).toBe(false)
    expect(glued('(', 0)).toBe(false)
  })

  it('is not glued past offset 0, or with no run before', () => {
    expect(glued('bold', 2)).toBe(false)
    expect(glued(null, 0)).toBe(false)
  })

  it('holds a profile to its own looser rule', () => {
    expect(glued('0', 0, loose)).toBe(false)
    expect(glued('\\', 0, loose)).toBe(true)
  })
})
