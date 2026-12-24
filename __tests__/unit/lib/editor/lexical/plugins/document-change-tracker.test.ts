/**
 * @jest-environment jsdom
 */
/**
 * Document Mode's change markers: the changed blocks against the saved text and
 * each block's place for the gutter, reported once typing pauses.
 */

import { $createParagraphNode, $createTextNode, $getRoot, type LexicalEditor } from 'lexical'

import { readBlockTexts, registerDocumentChangeTracker } from '@/lib/editor/lexical/plugins/document-change-tracker'
import { mountPluginEditor, type PluginHarness } from '../../../../../helpers/lexical-plugin-harness'

const onChangedLines = jest.fn()
const onLinePositions = jest.fn()
let baseline: string[] = []
let harness: PluginHarness | null = null

function write(editor: LexicalEditor, blocks: string[]) {
  editor.update(
    () => {
      const root = $getRoot()
      root.clear()
      for (const text of blocks) root.append($createParagraphNode().append($createTextNode(text)))
    },
    { discrete: true },
  )
}

function mount() {
  harness = mountPluginEditor((editor) =>
    registerDocumentChangeTracker(editor, { getBaselineTexts: () => baseline, onChangedLines, onLinePositions }),
  )
  return harness.editor
}

beforeEach(() => {
  jest.useFakeTimers()
  jest.clearAllMocks()
  baseline = ['one', 'two', 'three']
})

afterEach(() => {
  harness?.unmount()
  harness = null
  jest.restoreAllMocks()
  jest.useRealTimers()
})

describe('readBlockTexts', () => {
  it('reads one string per block', () => {
    const editor = mount()
    write(editor, ['one', 'two'])
    expect(readBlockTexts(editor.getEditorState())).toEqual(['one', 'two'])
  })
})

describe('registerDocumentChangeTracker', () => {
  it('waits for a pause, then reports only the new or altered blocks', () => {
    const editor = mount()
    write(editor, ['one', 'first draft', 'three'])
    jest.advanceTimersByTime(200)
    write(editor, ['zero', 'one', 'two', 'three!'])
    jest.advanceTimersByTime(299)
    expect(onChangedLines).not.toHaveBeenCalled()
    jest.advanceTimersByTime(1)
    expect(onChangedLines).toHaveBeenCalledTimes(1)
    expect([...onChangedLines.mock.calls[0][0]].sort()).toEqual([0, 3])
  })

  it('places each block against the scrolled root', () => {
    const editor = mount()
    const root = editor.getRootElement()!
    Object.defineProperty(root, 'scrollTop', { value: 40, configurable: true })
    Object.defineProperty(root, 'scrollHeight', { value: 500, configurable: true })
    jest.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const at = this === root ? -1 : Array.from(root.children).indexOf(this)
      return { top: at < 0 ? 100 : 100 + at * 20, height: at < 0 ? 300 : 18 + at } as DOMRect
    })
    write(editor, ['one', 'two'])
    jest.advanceTimersByTime(400)
    expect(onLinePositions).toHaveBeenCalledWith(
      [
        { index: 0, top: 40, height: 18 },
        { index: 1, top: 60, height: 19 },
      ],
      500,
    )
  })

  it('measures nothing once the editor has no root', () => {
    const editor = mount()
    write(editor, ['changed'])
    editor.setRootElement(null)
    jest.advanceTimersByTime(400)
    expect(onChangedLines).toHaveBeenCalled()
    expect(onLinePositions).not.toHaveBeenCalled()
  })

  it('reports nothing after it is unregistered, a pending report included', () => {
    const editor = mountPluginEditor().editor
    const stop = registerDocumentChangeTracker(editor, { getBaselineTexts: () => baseline, onChangedLines, onLinePositions })
    write(editor, ['pending'])
    stop()
    write(editor, ['after'])
    jest.advanceTimersByTime(1000)
    expect(onChangedLines).not.toHaveBeenCalled()
    editor.getRootElement()?.remove()
  })
})
