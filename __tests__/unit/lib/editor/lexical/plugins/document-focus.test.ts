/**
 * @jest-environment jsdom
 */

/**
 * `doc_focus` against a real editor: which block an anchor, a highlight or a
 * line resolves to, the scroll to it, the fading overlay and the position
 * reported for the gutter.
 */

import { $createHeadingNode } from '@lexical/rich-text'
import { $createParagraphNode, $createTextNode, $getRoot, type LexicalEditor } from 'lexical'
import { runDocumentFocus, type DocumentFocusOptions, type FocusRequest } from '@/lib/editor/lexical/plugins/document-focus'
import { mountPluginEditor, type PluginHarness } from '../../../../../helpers/lexical-plugin-harness'

/** The blocks, in order; each is measured at 100px times its index. */
const BLOCKS: Array<['h1' | 'h2' | 'h3' | 'p', string]> = [
  ['h1', 'The Harbour'], // 0
  ['p', 'A lamp by the quay.'], // 1
  ['h2', 'Tides'], // 2
  ['p', 'High water at noon.'], // 3
  ['h3', 'Spring tides'], // 4
  ['p', 'The Lamp burns late.'], // 5
  ['h2', 'Boats'], // 6
  ['p', 'A lamp in the bow.'], // 7
]

let harness: PluginHarness
let editor: LexicalEditor
let container: HTMLElement
let scrollTo: jest.Mock
let rangeSize: number
const blockIndexForLine = jest.fn()
const onFocusResolved = jest.fn()
const onFocusProcessed = jest.fn()

const rect = (top: number, width = 50, height = 10) => ({ top, left: 5, width, height }) as DOMRect

function blockElements(): HTMLElement[] {
  return Array.from(editor.getRootElement()!.children) as HTMLElement[]
}

beforeEach(() => {
  jest.useFakeTimers()
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  blockIndexForLine.mockReset().mockReturnValue(3)
  onFocusResolved.mockReset()
  onFocusProcessed.mockReset()

  harness = mountPluginEditor()
  editor = harness.editor
  editor.update(
    () => {
      const root = $getRoot()
      root.clear()
      for (const [tag, text] of BLOCKS) {
        const node = tag === 'p' ? $createParagraphNode() : $createHeadingNode(tag)
        node.append($createTextNode(text))
        root.append(node)
      }
    },
    { discrete: true },
  )
  blockElements().forEach((el, i) => {
    el.getBoundingClientRect = () => rect(1000 + i * 100)
    Object.defineProperty(el, 'offsetTop', { configurable: true, value: i * 100 })
  })
  const root = editor.getRootElement()!
  root.getBoundingClientRect = () => rect(1000)
  root.scrollTop = 0

  rangeSize = 0
  Range.prototype.getBoundingClientRect = function () {
    const block = blockElements().findIndex((el) => el.contains(this.startContainer))
    return rect(1007 + block * 100, rangeSize, rangeSize)
  }

  container = document.createElement('div')
  Object.defineProperty(container, 'clientHeight', { configurable: true, value: 300 })
  scrollTo = jest.fn()
  container.scrollTo = scrollTo as unknown as typeof container.scrollTo
})

afterEach(() => {
  harness.unmount()
  document.body.innerHTML = ''
  jest.useRealTimers()
  jest.restoreAllMocks()
})

function run(focusRequest: FocusRequest | null, over: Partial<DocumentFocusOptions> = {}) {
  runDocumentFocus(editor, {
    focusRequest,
    markdown: 'body',
    lineOffset: 0,
    markdownBlockIndexForLine: blockIndexForLine,
    getScrollContainer: () => container,
    onFocusResolved,
    onFocusProcessed,
    ...over,
  })
}

/** Run a request to its end and answer the block index it resolved to. */
function resolve(focusRequest: FocusRequest): number {
  onFocusResolved.mockReset()
  onFocusProcessed.mockReset()
  run(focusRequest)
  jest.advanceTimersByTime(700)
  expect(onFocusProcessed).toHaveBeenCalledTimes(1)
  // A found highlight is measured a few pixels into its block.
  return Math.floor(onFocusResolved.mock.calls[0][0] / 100)
}

const overlays = () => Array.from(document.body.querySelectorAll<HTMLElement>('div')).filter((d) => d.style.position === 'fixed')

describe('which block', () => {
  it('takes the heading an anchor names, in any capitals, or in part', () => {
    expect(resolve({ anchor: 'BOATS' })).toBe(6)
    expect(resolve({ anchor: 'spring' })).toBe(4)
  })

  it('does not take a paragraph for an anchor', () => {
    expect(resolve({ anchor: 'lamp' })).toBe(0)
  })

  it('takes the first block holding the highlight', () => {
    expect(resolve({ highlight: 'LAMP' })).toBe(1)
  })

  it('looks for the highlight inside the anchor’s section, subsections included', () => {
    expect(resolve({ anchor: 'Tides', highlight: 'lamp' })).toBe(5)
  })

  it('ends the section at the next heading of its level', () => {
    expect(resolve({ anchor: 'Tides', highlight: 'bow' })).toBe(2)
  })

  it('searches the whole document for the highlight when the anchor is missing', () => {
    expect(resolve({ anchor: 'Nowhere', highlight: 'bow' })).toBe(7)
  })

  it('counts a line in the whole file, past the frontmatter', () => {
    run({ line: 12 }, { markdown: 'the body', lineOffset: 4 })
    jest.advanceTimersByTime(700)
    expect(blockIndexForLine).toHaveBeenCalledWith('the body', 8)
    expect(onFocusResolved).toHaveBeenCalledWith(300)
  })

  it('prefers a found highlight to the line, and falls back to the line', () => {
    expect(resolve({ highlight: 'bow', line: 9 })).toBe(7)
    expect(resolve({ highlight: 'absent', line: 9 })).toBe(3)
  })

  it('stops at the last block for a line past the end', () => {
    blockIndexForLine.mockReturnValue(99)
    expect(resolve({ line: 500 })).toBe(7)
  })

  it('goes to the top with nothing to go on', () => {
    expect(resolve({})).toBe(0)
  })
})

describe('scrolling', () => {
  it('smooth-scrolls the block to a third from the top and waits for the scroll to end', () => {
    run({ anchor: 'Boats' })
    jest.advanceTimersByTime(20)
    expect(scrollTo).toHaveBeenCalledWith({ top: 500, behavior: 'smooth' })
    expect(onFocusProcessed).not.toHaveBeenCalled()
    container.dispatchEvent(new Event('scrollend'))
    expect(onFocusResolved).toHaveBeenCalledWith(600)
    jest.advanceTimersByTime(1000)
    expect(onFocusProcessed).toHaveBeenCalledTimes(1)
  })

  it('goes on without a scrollend, and only once', () => {
    run({ anchor: 'Boats' })
    jest.advanceTimersByTime(700)
    container.dispatchEvent(new Event('scrollend'))
    expect(onFocusProcessed).toHaveBeenCalledTimes(1)
  })

  it('does not wait when nothing has to move', () => {
    run({})
    jest.advanceTimersByTime(20)
    expect(scrollTo).toHaveBeenCalledWith({ top: 0 })
    expect(onFocusProcessed).toHaveBeenCalledTimes(1)
  })

  it('still reports the place with no scroll container', () => {
    run({ anchor: 'Boats' }, { getScrollContainer: () => null })
    jest.advanceTimersByTime(20)
    expect(onFocusResolved).toHaveBeenCalledWith(600)
    expect(onFocusProcessed).toHaveBeenCalledTimes(1)
  })

  it('counts the editor’s own scroll in the reported place', () => {
    editor.getRootElement()!.scrollTop = 40
    run({ anchor: 'Boats' })
    jest.advanceTimersByTime(700)
    expect(onFocusResolved).toHaveBeenCalledWith(640)
  })
})

describe('the highlight', () => {
  it('lays a fading overlay on the page over the words, then removes it', () => {
    rangeSize = 20
    run({ highlight: 'LAMP' })
    jest.advanceTimersByTime(700)
    const [overlay] = overlays()
    expect(overlay.parentElement).toBe(document.body)
    expect(overlay.style.top).toBe('1107px')
    expect(overlay.style.left).toBe('5px')
    expect(overlay.style.width).toBe('20px')
    expect(overlay.style.pointerEvents).toBe('none')
    expect(overlay.style.backgroundColor).toBe('rgba(250, 204, 21, 0.95)')
    expect(overlay.style.opacity).toBe('0')
    // The gutter marks the words, not the top of their block.
    expect(onFocusResolved).toHaveBeenCalledWith(107)
    jest.advanceTimersByTime(3000)
    expect(overlays()).toHaveLength(0)
  })

  it('counts the editor’s own scroll in the words’ place', () => {
    editor.getRootElement()!.scrollTop = 40
    run({ highlight: 'lamp' })
    jest.advanceTimersByTime(700)
    expect(onFocusResolved).toHaveBeenCalledWith(147)
  })

  it('takes the theme’s highlight colour', () => {
    rangeSize = 20
    editor.getRootElement()!.style.setProperty('--qt-focus-highlight-color', 'rgb(1, 2, 3)')
    run({ highlight: 'lamp' })
    jest.advanceTimersByTime(700)
    expect(overlays()[0].style.backgroundColor).toBe('rgb(1, 2, 3)')
  })

  it.each([
    ['no size', 0, 0],
    ['no height', 50, 0],
    ['no width', 0, 10],
  ])('draws nothing over words with %s, but still reports them', (_what, width, height) => {
    Range.prototype.getBoundingClientRect = () => rect(1107, width, height)
    run({ highlight: 'lamp' })
    jest.advanceTimersByTime(700)
    expect(overlays()).toHaveLength(0)
    expect(onFocusResolved).toHaveBeenCalledWith(107)
  })
})

describe('nothing to do', () => {
  it('ignores a missing request', () => {
    run(null)
    jest.advanceTimersByTime(700)
    expect(onFocusProcessed).not.toHaveBeenCalled()
  })

  it('finishes at once on an empty document', () => {
    editor.update(() => $getRoot().clear(), { discrete: true })
    run({ line: 1 })
    expect(onFocusProcessed).toHaveBeenCalledTimes(1)
    expect(onFocusResolved).not.toHaveBeenCalled()
  })
})
