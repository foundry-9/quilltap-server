/**
 * @jest-environment jsdom
 */

/**
 * Composer punctuation warnings — the Lexical adapter.
 *
 * The rules are pinned by the engine's corpus (`lib/punctuation-lint/__tests__`),
 * so this suite proves only what the adapter adds: that the editor is turned into
 * the right blocks, that the painted ranges land on the right DOM characters, that
 * the text is never touched, and that the setting turns it off.
 *
 * jsdom has no CSS Custom Highlight API, so a minimal stand-in records what the
 * plugin publishes.
 */

import {
  createPunctuationLintState,
  registerPunctuationLint,
  registerPunctuationLintHover,
  type PunctuationLintOptions,
} from '@/lib/editor/lexical/plugins/punctuation-lint'
import {
  NARRATION_HIGHLIGHT_NAME,
  NO_DIALOGUE_HIGHLIGHT_NAME,
  OOC_HIGHLIGHT_NAME,
  PUNCTUATION_HIGHLIGHT_NAME,
} from '@/lib/punctuation-lint/highlight-paint'

import { $createParagraphNode, $createTextNode, $getRoot, $createLineBreakNode } from 'lexical'

import {
  mountPluginEditor,
  seedParagraph,
  seedCodeBlock,
  readText,
  flush,
  type PluginHarness,
} from '../../../../../helpers/lexical-plugin-harness'

class FakeHighlight {
  ranges: Range[]
  priority = 0
  constructor(...ranges: Range[]) {
    this.ranges = ranges
  }
}

const registry = new Map<string, FakeHighlight>()

/** The characters currently painted under one highlight name, in document order. */
function paintedText(name: string = PUNCTUATION_HIGHLIGHT_NAME): string[] {
  return (registry.get(name)?.ranges ?? []).map((r) => r.toString())
}

describe('punctuation lint', () => {
  let harness: PluginHarness

  beforeAll(() => {
    ;(globalThis as unknown as { Highlight: typeof FakeHighlight }).Highlight = FakeHighlight
    Object.defineProperty(globalThis, 'CSS', { value: { highlights: registry }, configurable: true })
  })

  beforeEach(() => {
    registry.clear()
  })

  afterEach(() => {
    harness?.unmount()
  })

  function mount(options: Partial<PunctuationLintOptions> = {}) {
    const state = createPunctuationLintState()
    harness = mountPluginEditor(
      (editor) => registerPunctuationLint(editor, state, { enabled: true, proseMode: false, ...options }),
      (editor) => registerPunctuationLintHover(editor, state),
    )
  }

  it('paints a double quote opened inside open dialogue, and nothing else', () => {
    mount()
    seedParagraph(harness.editor, '"He told me "go away" and left."')
    expect(paintedText()).toEqual(['"', '"'])
    const ranges = registry.get(PUNCTUATION_HIGHLIGHT_NAME)!.ranges
    expect(ranges[0].startOffset).toBe(12)
    expect(ranges[1].startOffset).toBe(20)
  })

  it('never changes the text', () => {
    mount()
    const text = '"He told me "go away" and *left.'
    seedParagraph(harness.editor, text)
    expect(paintedText().length).toBeGreaterThan(0)
    expect(readText(harness.editor)).toBe(text)
  })

  it('clears the paint once the mistake is fixed', () => {
    mount()
    seedParagraph(harness.editor, '"He told me "go away" and left."')
    expect(paintedText()).toHaveLength(2)
    seedParagraph(harness.editor, '"He told me \'go away\' and left."')
    expect(registry.has(PUNCTUATION_HIGHLIGHT_NAME)).toBe(false)
  })

  it('does not flag an opener the caret has just typed', () => {
    mount()
    seedParagraph(harness.editor, 'He said "')
    expect(paintedText()).toEqual([])
  })

  it('maps offsets across text nodes and soft line breaks', () => {
    mount()
    {
      harness.editor.update(
        () => {
          const root = $getRoot()
          root.clear()
          const paragraph = $createParagraphNode()
          const bold = $createTextNode('"Bold')
          bold.setFormat('bold')
          paragraph.append(bold, $createLineBreakNode(), $createTextNode('then "nested" and done."'))
          root.append(paragraph)
          root.selectStart()
        },
        { discrete: true },
      )
    }
    flush(harness.editor)
    const ranges = registry.get(PUNCTUATION_HIGHLIGHT_NAME)!.ranges
    expect(ranges.map((r) => [r.startContainer.textContent, r.startOffset])).toEqual([
      ['then "nested" and done."', 5],
      ['then "nested" and done."', 12],
    ])
  })

  it('leaves code blocks alone', () => {
    mount()
    seedCodeBlock(harness.editor, 'echo "a "b" c"')
    expect(paintedText()).toEqual([])
  })

  it('paints nothing when the setting is off', () => {
    mount({ enabled: false })
    seedParagraph(harness.editor, '"He told me "go away" and left."')
    expect(paintedText()).toEqual([])
  })

  describe('prose mode', () => {
    it('paints nothing of the kind outside prose mode', () => {
      mount()
      seedParagraph(harness.editor, 'She waits. ((brb))')
      expect(paintedText(NO_DIALOGUE_HIGHLIGHT_NAME)).toEqual([])
      expect(paintedText(NARRATION_HIGHLIGHT_NAME)).toEqual([])
      expect(paintedText(OOC_HIGHLIGHT_NAME)).toEqual([])
    })

    it('previews narration and asides, and flags a draft with no dialogue', () => {
      mount({ proseMode: true })
      seedParagraph(harness.editor, 'You came, Theo said. ((brb))')
      expect(paintedText(NARRATION_HIGHLIGHT_NAME)).toEqual(['You came, Theo said.'])
      expect(paintedText(OOC_HIGHLIGHT_NAME)).toEqual(['((brb))'])
      expect(paintedText(NO_DIALOGUE_HIGHLIGHT_NAME)).toEqual(['You came, Theo said.'])
    })

    it('drops the no-dialogue tint once a quote opens, keeping the preview', () => {
      mount({ proseMode: true })
      seedParagraph(harness.editor, '"You came," Theo said.')
      expect(paintedText(NO_DIALOGUE_HIGHLIGHT_NAME)).toEqual([])
      expect(paintedText(NARRATION_HIGHLIGHT_NAME)).toEqual(['Theo said.'])
    })

    it('keeps the preview but drops the tint when warnings are off', () => {
      mount({ enabled: false, proseMode: true })
      seedParagraph(harness.editor, 'She waits.')
      expect(paintedText(NO_DIALOGUE_HIGHLIGHT_NAME)).toEqual([])
      expect(paintedText(NARRATION_HIGHLIGHT_NAME)).toEqual(['She waits.'])
    })

    it('lifts the aside paint from selected text and restores it after', () => {
      mount({ proseMode: true })
      seedParagraph(harness.editor, 'You came, Theo said. ((brb))')
      const root = harness.editor.getRootElement()!
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      const text = walker.nextNode() as Text
      const at = text.data.indexOf('((')
      const select = (start: number, end: number) =>
        {
          const range = document.createRange()
          range.setStart(text, start)
          range.setEnd(text, end)
          const selection = document.getSelection()!
          selection.removeAllRanges()
          selection.addRange(range)
          document.dispatchEvent(new Event('selectionchange'))
        }

      select(0, text.length)
      expect(paintedText(OOC_HIGHLIGHT_NAME)).toEqual([])
      expect(paintedText(NARRATION_HIGHLIGHT_NAME)).toEqual(['You came, Theo said.'])

      select(at, at + 3)
      expect(paintedText(OOC_HIGHLIGHT_NAME)).toEqual(['rb))'])

      select(at + 3, at + 4)
      expect(paintedText(OOC_HIGHLIGHT_NAME)).toEqual(['((b', 'b))'])

      select(at, at)
      expect(paintedText(OOC_HIGHLIGHT_NAME)).toEqual(['((brb))'])
      expect(readText(harness.editor)).toBe('You came, Theo said. ((brb))')
    })

    it('ranks a specific warning above the tint above the preview', () => {
      mount({ proseMode: true })
      seedParagraph(harness.editor, 'She waits." ((brb))')
      const priority = (name: string) => registry.get(name)!.priority
      expect(priority(PUNCTUATION_HIGHLIGHT_NAME)).toBeGreaterThan(priority(NO_DIALOGUE_HIGHLIGHT_NAME))
      expect(priority(NO_DIALOGUE_HIGHLIGHT_NAME)).toBeGreaterThan(priority(OOC_HIGHLIGHT_NAME))
      expect(priority(OOC_HIGHLIGHT_NAME)).toBeGreaterThan(priority(NARRATION_HIGHLIGHT_NAME))
    })
  })
})
