/**
 * @jest-environment jsdom
 */
/**
 * `{{char}}` / `{{user}}` tinting in a Lexical editor: what is painted on the
 * next frame and after each edit, and what goes when the editor does.
 */

import type { LexicalEditor } from 'lexical'

import { registerTemplateTokenHighlight } from '@/lib/editor/lexical/plugins/template-token-highlight'
import { mountPluginEditor, seedParagraph, type PluginHarness } from '../../../../../helpers/lexical-plugin-harness'

class FakeHighlight {
  ranges: Range[]
  constructor(...ranges: Range[]) {
    this.ranges = ranges
  }
}

const highlights = new Map<string, FakeHighlight>()
const painted = (kind: 'char' | 'user') => (highlights.get(`qt-template-${kind}`)?.ranges ?? []).map((r) => r.toString())
const mounted: PluginHarness[] = []

function mount(instanceId: string, names: { characterName?: string; userName?: string } = {}) {
  let stop: (() => void) | undefined
  const harness = mountPluginEditor((editor) => (stop = registerTemplateTokenHighlight(editor, { instanceId, ...names })))
  mounted.push(harness)
  return { editor: harness.editor, stop: stop! }
}

const write = (editor: LexicalEditor, text: string) => {
  seedParagraph(editor, text)
  jest.advanceTimersByTime(20)
}

beforeEach(() => {
  jest.useFakeTimers()
  highlights.clear()
  ;(window as any).CSS = { highlights }
  ;(window as any).Highlight = FakeHighlight
})

afterEach(() => {
  for (const h of mounted.splice(0)) h.unmount()
  delete (window as any).CSS
  delete (window as any).Highlight
  jest.useRealTimers()
})

describe('registerTemplateTokenHighlight', () => {
  it('paints the tokens and the two names by kind, on the next frame', () => {
    const { editor } = mount('a', { characterName: 'Ottoline', userName: 'Percival' })
    seedParagraph(editor, '{{char}} greets {{user}}; Ottoline bows to Percival')
    expect(painted('char')).toEqual([])
    jest.advanceTimersByTime(20)
    expect(painted('char')).toEqual(['{{char}}', 'Ottoline'])
    expect(painted('user')).toEqual(['{{user}}', 'Percival'])
  })

  it('scans once for many edits in a frame, and again after later edits', () => {
    const { editor } = mount('a')
    jest.advanceTimersByTime(20)
    const frames = jest.spyOn(window, 'requestAnimationFrame')
    seedParagraph(editor, '{{user}}')
    seedParagraph(editor, '{{user}} {{user}}')
    expect(frames).toHaveBeenCalledTimes(1)
    jest.advanceTimersByTime(20)
    expect(painted('user')).toHaveLength(2)
    write(editor, 'nobody')
    expect(highlights.has('qt-template-user')).toBe(false)
    frames.mockRestore()
  })

  it('pools editors, and removing one leaves the other painted', () => {
    const one = mount('one')
    const two = mount('two')
    write(one.editor, '{{char}} one')
    write(two.editor, '{{CHAR}} two')
    expect(painted('char')).toEqual(['{{char}}', '{{CHAR}}'])
    one.stop()
    expect(painted('char')).toEqual(['{{CHAR}}'])
    two.stop()
    expect(highlights.size).toBe(0)
  })

  it('paints what the editor already holds when registered, with no edit', () => {
    const harness = mountPluginEditor()
    mounted.push(harness)
    write(harness.editor, '{{char}}')
    const stop = registerTemplateTokenHighlight(harness.editor, { instanceId: 'late' })
    jest.advanceTimersByTime(20)
    expect(painted('char')).toEqual(['{{char}}'])
    stop!()
  })

  it('stops listening once unregistered', () => {
    const { editor, stop } = mount('a')
    write(editor, '{{char}}')
    stop()
    write(editor, '{{char}} again')
    expect(highlights.size).toBe(0)
  })

  it('cancels a pending scan when unregistered', () => {
    const { editor, stop } = mount('a')
    seedParagraph(editor, '{{char}}')
    stop()
    jest.advanceTimersByTime(20)
    expect(highlights.size).toBe(0)
  })

  it('does nothing without the CSS Custom Highlight API', () => {
    delete (window as any).Highlight
    const frames = jest.spyOn(window, 'requestAnimationFrame')
    const { editor, stop } = mount('a')
    write(editor, '{{char}}')
    expect(stop).toBeUndefined()
    expect(frames).not.toHaveBeenCalled()
    frames.mockRestore()
  })
})
