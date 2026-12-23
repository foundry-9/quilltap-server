import {
  $createParagraphNode,
  $createTextNode,
  $getNodeByKey,
  $getRoot,
  $getSelection,
  $isElementNode,
  $isNodeSelection,
  type NodeKey,
} from 'lexical'

import { $createDocumentReferenceDataNode, $isDocumentReferenceDataNode } from '@/lib/editor/lexical/doc-reference'

import { clearBody } from '../../testing/dom'
import { mountTypeaheadEditor, type TypeaheadHarness } from '../typeahead/spec-harness'
import { registerDocReferenceChips } from './doc-ref-chip'

/**
 * The chip a `#` document reference draws, against a real Lexical editor: the
 * markup React's `DocumentReferenceChip` renders outside the link service
 * (`components/chat/lexical/nodes/DocumentReferenceNode.tsx`), and the two
 * things the keyboard and the pointer do to it.
 */

describe('registerDocReferenceChips', () => {
  let harness: TypeaheadHarness | undefined

  afterEach(() => {
    harness?.destroy()
    harness = undefined
    clearBody()
  })

  /** A paragraph of `before`, a reference and `after`, the caret at its end. Returns the reference's key. */
  function mount(uri: string, displayName: string, before = 'See ', after = ' today'): { h: TypeaheadHarness; key: NodeKey } {
    const h = mountTypeaheadEditor(() => [registerDocReferenceChips])
    harness = h
    let key: NodeKey = ''
    h.editor.update(
      () => {
        const root = $getRoot()
        root.clear()
        const chip = $createDocumentReferenceDataNode({ mountPointId: 'mp-1', path: 'notes.md', uri, displayName })
        const tail = $createTextNode(after)
        const paragraph = $createParagraphNode()
        if (before) paragraph.append($createTextNode(before))
        paragraph.append(chip, tail)
        root.append(paragraph)
        tail.selectEnd()
        key = chip.getKey()
      },
      { discrete: true },
    )
    return { h, key }
  }

  const chipOf = (h: TypeaheadHarness) => h.root.querySelector<HTMLElement>('span.qt-doc-ref > span.qt-doc-ref-chip')

  it('draws the chip React draws: the address, the name as its title, a file icon and the label', () => {
    const { h } = mount('qtap://Research/notes.md', 'notes.md')

    const host = h.root.querySelector('span.qt-doc-ref')!
    expect(host.children).toHaveLength(1)
    const chip = chipOf(h)!
    expect(chip.className).toBe('qt-doc-ref-chip')
    expect(chip.getAttribute('title')).toBe('notes.md')
    expect(chip.getAttribute('data-doc-ref-uri')).toBe('qtap://Research/notes.md')

    expect(Array.from(chip.children).map((child) => child.className)).toEqual([
      'qt-icon qt-doc-ref-chip-icon',
      'qt-doc-ref-chip-label',
    ])
    const icon = chip.querySelector('.qt-doc-ref-chip-icon')!
    expect(icon.tagName).toBe('SPAN')
    expect(icon.getAttribute('data-icon')).toBe('file')
    expect(icon.getAttribute('aria-hidden')).toBe('true')
    expect(chip.querySelector('span.qt-doc-ref-chip-label')!.textContent).toBe('notes.md')
    expect(chip.querySelector('.qt-doc-ref-chip-note')).toBeNull()
  })

  it('marks an address that will not parse as missing', () => {
    const { h } = mount('not-an-address', 'lost.md')

    const chip = chipOf(h)!
    expect(chip.className).toBe('qt-doc-ref-chip qt-doc-ref-chip-missing')
    expect(chip.getAttribute('title')).toBe('Missing document: lost.md')
    expect(chip.getAttribute('data-doc-ref-uri')).toBe('not-an-address')
    expect(Array.from(chip.children).map((child) => child.className)).toEqual([
      'qt-icon qt-doc-ref-chip-icon',
      'qt-doc-ref-chip-label',
      'qt-doc-ref-chip-note',
    ])
    expect(chip.querySelector('.qt-doc-ref-chip-icon')!.getAttribute('data-icon')).toBe('alert-triangle')
    expect(chip.querySelector('span.qt-doc-ref-chip-label')!.textContent).toBe('lost.md')
    expect(chip.querySelector('span.qt-doc-ref-chip-note')!.textContent).toBe('Missing document')
  })

  it('is selected by a click: the class appears and a NodeSelection holds it', () => {
    const { h, key } = mount('qtap://Research/notes.md', 'notes.md')
    expect(chipOf(h)!.classList.contains('qt-doc-ref-chip-selected')).toBe(false)

    const click = new MouseEvent('click', { bubbles: true, cancelable: true })
    chipOf(h)!.dispatchEvent(click)
    h.flush()

    expect(click.defaultPrevented).toBe(true)
    expect(chipOf(h)!.classList.contains('qt-doc-ref-chip-selected')).toBe(true)
    const held = h.editor.getEditorState().read(() => {
      const selection = $getSelection()
      return $isNodeSelection(selection) ? selection.getNodes().map((node) => node.getKey()) : null
    })
    expect(held).toEqual([key])
  })

  it('loses the selected class when the selection moves off it', () => {
    const { h } = mount('qtap://Research/notes.md', 'notes.md')
    chipOf(h)!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    h.flush()
    expect(chipOf(h)!.classList.contains('qt-doc-ref-chip-selected')).toBe(true)

    h.editor.update(() => $getRoot().selectEnd(), { discrete: true })
    expect(chipOf(h)!.classList.contains('qt-doc-ref-chip-selected')).toBe(false)
  })

  it('goes whole on a Backspace after it', () => {
    const { h, key } = mount('qtap://Research/notes.md', 'notes.md', 'See ', '')
    // The caret sits straight after the chip.
    h.editor.update(
      () => {
        const chip = $getNodeByKey(key)
        if ($isDocumentReferenceDataNode(chip)) chip.selectNext(0, 0)
      },
      { discrete: true },
    )

    h.press('Backspace')

    expect(h.root.querySelector('.qt-doc-ref')).toBeNull()
    expect(h.text()).toBe('See ')
    expect(h.editor.getEditorState().read(() => $getNodeByKey(key))).toBeNull()
  })

  it('goes whole on a Backspace while it is selected', () => {
    const { h, key } = mount('qtap://Research/notes.md', 'notes.md')
    chipOf(h)!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    h.flush()

    h.press('Backspace')

    expect(h.root.querySelector('.qt-doc-ref')).toBeNull()
    expect(h.text()).toBe('See  today')
    expect(h.editor.getEditorState().read(() => $getNodeByKey(key))).toBeNull()
  })

  it('draws a chip made after it was registered, and one read back from Markdown text', () => {
    const { h } = mount('qtap://Research/notes.md', 'notes.md')
    h.editor.update(
      () => {
        const second = $createDocumentReferenceDataNode({ mountPointId: '', path: '', uri: 'qtap://Research/plan.md', displayName: 'plan.md' })
        const paragraph = $getRoot().getFirstChild()
        if ($isElementNode(paragraph)) paragraph.append(second)
      },
      { discrete: true },
    )

    const chips = Array.from(h.root.querySelectorAll('span.qt-doc-ref > span.qt-doc-ref-chip'))
    expect(chips.map((chip) => chip.getAttribute('data-doc-ref-uri'))).toEqual(['qtap://Research/notes.md', 'qtap://Research/plan.md'])
    expect(chips.map((chip) => chip.querySelector('.qt-doc-ref-chip-label')!.textContent)).toEqual(['notes.md', 'plan.md'])
  })
})
