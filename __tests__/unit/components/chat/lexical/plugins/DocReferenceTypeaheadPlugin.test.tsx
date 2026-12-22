/**
 * The composer's `#` document menu, against a REAL Lexical editor.
 *
 * Where a trigger starts is pinned in `lib/doc-references/__tests__`, and the
 * search's scope and ordering beside the search itself; this suite is about the
 * wiring — that the menu opens on a typed fragment and asks the server for it,
 * that a pick lands a chip and a space in one undoable step, and that a heading
 * and the setting keep it shut.
 */

import React from 'react'
import { act, screen } from '@testing-library/react'
import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $getSelection,
  $isElementNode,
  $isRangeSelection,
  KEY_DOWN_COMMAND,
  KEY_ENTER_COMMAND,
  KEY_ESCAPE_COMMAND,
  UNDO_COMMAND,
  type LexicalEditor,
} from 'lexical'

import { DocReferenceTypeaheadPlugin } from '@/components/chat/lexical/plugins/DocReferenceTypeaheadPlugin'
import { $isDocumentReferenceNode } from '@/components/chat/lexical/nodes/DocumentReferenceNode'
import { renderPluginEditor, readText, flush, type PluginHarness } from '../../../../../helpers/lexicalPluginHarness'

const zeroRect = () =>
  ({ x: 0, y: 0, top: 0, left: 0, bottom: 0, right: 0, width: 0, height: 0, toJSON: () => ({}) }) as DOMRect
const realRangeRect = Range.prototype.getBoundingClientRect
const realRangeRects = Range.prototype.getClientRects
const realResizeObserver = global.ResizeObserver
const realFetch = global.fetch

const SHELVES = [
  { mountPointId: 'mp-1', mountPointName: 'Novel Drafts', fileId: 'f-1', linkId: 'l-1', fileName: '01-opening.md', relativePath: 'scenes/01-opening.md', uri: 'qtap://Novel%20Drafts/scenes/01-opening.md' },
  { mountPointId: 'mp-1', mountPointName: 'Novel Drafts', fileId: 'f-2', linkId: 'l-2', fileName: '02-scene (old).md', relativePath: 'scenes/02-scene (old).md', uri: 'qtap://Novel%20Drafts/scenes/02-scene%20(old).md' },
  { mountPointId: 'mp-2', mountPointName: 'Research', fileId: 'f-3', linkId: 'l-3', fileName: 'outline.md', relativePath: 'outline.md', uri: 'qtap://Research/outline.md' },
]

function jsonResponse(body: unknown) {
  return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) } as unknown as Response
}

let fetchMock: jest.Mock

beforeAll(() => {
  Range.prototype.getBoundingClientRect = zeroRect
  Range.prototype.getClientRects = (() => []) as unknown as Range['getClientRects']
  ;(Node.prototype as unknown as { getBoundingClientRect: () => DOMRect }).getBoundingClientRect = zeroRect
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

afterAll(() => {
  Range.prototype.getBoundingClientRect = realRangeRect
  Range.prototype.getClientRects = realRangeRects
  delete (Node.prototype as unknown as { getBoundingClientRect?: unknown }).getBoundingClientRect
  global.ResizeObserver = realResizeObserver
  global.fetch = realFetch
})

beforeEach(() => {
  // The server's matching, near enough: a case-insensitive substring of the path.
  fetchMock = jest.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://localhost')
    if (url.searchParams.get('action') !== 'search-files') return jsonResponse({})
    const q = (url.searchParams.get('q') ?? '').toLowerCase()
    return jsonResponse({ results: SHELVES.filter((doc) => doc.relativePath.toLowerCase().includes(q)) })
  })
  global.fetch = fetchMock as unknown as typeof fetch
})

describe('DocReferenceTypeaheadPlugin', () => {
  let harness: PluginHarness

  afterEach(() => harness?.unmount())

  function mount(chatSettings: Record<string, boolean> = { composerDocReferences: true }): LexicalEditor {
    harness = renderPluginEditor(<DocReferenceTypeaheadPlugin />, { chatSettings })
    harness.editor.getRootElement()?.focus()
    return harness.editor
  }

  function seed(editor: LexicalEditor, text: string) {
    editor.update(
      () => {
        const root = $getRoot()
        root.clear()
        const paragraph = $createParagraphNode()
        if (text) paragraph.append($createTextNode(text))
        root.append(paragraph)
        paragraph.selectEnd()
      },
      { discrete: true },
    )
  }

  /** Long enough for the debounce, the fetch and the render that follows. */
  async function settle() {
    for (let i = 0; i < 6; i += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 40))
      })
    }
  }

  async function openMenu(editor: LexicalEditor, text: string) {
    seed(editor, text)
    await settle()
  }

  async function press(editor: LexicalEditor, command: typeof KEY_ENTER_COMMAND | typeof KEY_ESCAPE_COMMAND) {
    const event = new KeyboardEvent('keydown', { cancelable: true })
    act(() => {
      editor.dispatchCommand(command, event)
    })
    flush(editor)
    await settle()
    return event.defaultPrevented
  }

  async function key(editor: LexicalEditor, keyName: string) {
    const event = new KeyboardEvent('keydown', { key: keyName, cancelable: true })
    act(() => {
      editor.dispatchCommand(KEY_DOWN_COMMAND, event)
    })
    flush(editor)
    await settle()
    return event.defaultPrevented
  }

  async function typeMore(editor: LexicalEditor, text: string) {
    editor.update(
      () => {
        const selection = $getSelection()
        if ($isRangeSelection(selection)) selection.insertText(text)
      },
      { discrete: true },
    )
    await settle()
  }

  function optionLabels() {
    return screen.queryAllByRole('option').map((option) => option.querySelector('.qt-typeahead-option-label')?.textContent ?? '')
  }

  /** The paragraph's children: a chip as `ref:<uri>`, text as itself. */
  function describeLine(editor: LexicalEditor): string[] {
    let out: string[] = []
    editor.getEditorState().read(() => {
      const paragraph = $getRoot().getFirstChild()
      if (!$isElementNode(paragraph)) return
      out = paragraph
        .getChildren()
        .map((node) => ($isDocumentReferenceNode(node) ? `ref:${node.getUri()}` : node.getTextContent()))
    })
    return out
  }

  function searchedFor(): string[] {
    return fetchMock.mock.calls
      .map(([input]) => new URL(String(input), 'http://localhost'))
      .filter((url) => url.searchParams.get('action') === 'search-files')
      .map((url) => url.searchParams.get('q') ?? '')
  }

  describe('the menu', () => {
    it('opens on a typed fragment and lists the matching documents', async () => {
      const editor = mount()
      await openMenu(editor, 'Read #scen')

      expect(searchedFor()).toEqual(['scen'])
      expect(optionLabels()).toEqual(['scenes/01-opening.md', 'scenes/02-scene (old).md'])
      // The store rides as the row's detail.
      expect(screen.getAllByRole('option')[0].textContent).toContain('Novel Drafts')
    })

    it('narrows as the writer types', async () => {
      const editor = mount()
      await openMenu(editor, '#scen')
      await typeMore(editor, 'es/01')

      expect(optionLabels()).toEqual(['scenes/01-opening.md'])
    })

    it('says so when nothing matches, and lets Enter through', async () => {
      const editor = mount()
      await openMenu(editor, '#zzz')

      expect(screen.queryAllByRole('option')).toHaveLength(0)
      expect(screen.getByText('No such document upon the shelves')).toBeTruthy()
      // Nothing to pick: Enter is the editor's (a send, in the composer).
      await press(editor, KEY_ENTER_COMMAND)
      expect(describeLine(editor).some((part) => part.startsWith('ref:'))).toBe(false)
    })

    it.each(['# Chapter One', '#', '# ', '## Part', 'C#', 'issue#4', 'tagged #scen and on'])(
      'stays shut and asks nothing for %j',
      async (text) => {
        const editor = mount()
        await openMenu(editor, text)

        expect(screen.queryAllByRole('option')).toHaveLength(0)
        expect(searchedFor()).toEqual([])
      },
    )

    it('never mounts while the setting is off', async () => {
      const editor = mount({ composerDocReferences: false })
      await openMenu(editor, '#scen')

      expect(screen.queryAllByRole('option')).toHaveLength(0)
      expect(searchedFor()).toEqual([])
      expect(readText(editor)).toBe('#scen')
    })
  })

  describe('a pick', () => {
    it('Enter replaces the fragment with a chip and a space', async () => {
      const editor = mount()
      await openMenu(editor, 'Read #scen')

      expect(await press(editor, KEY_ENTER_COMMAND)).toBe(true)

      expect(describeLine(editor)).toEqual(['Read ', 'ref:qtap://Novel%20Drafts/scenes/01-opening.md', ' '])
      expect(readText(editor)).toBe(
        'Read #[scenes/01-opening.md](qtap://Novel%20Drafts/scenes/01-opening.md) ',
      )
      expect(screen.queryAllByRole('option')).toHaveLength(0)
    })

    it('leaves the caret after the space, ready for the next word', async () => {
      const editor = mount()
      await openMenu(editor, '#outl')
      await press(editor, KEY_ENTER_COMMAND)
      await typeMore(editor, 'is the plan')

      expect(describeLine(editor)).toEqual(['ref:qtap://Research/outline.md', ' is the plan'])
    })

    it('takes the row the arrow keys moved to', async () => {
      const editor = mount()
      await openMenu(editor, '#scen')
      await key(editor, 'ArrowDown')
      await press(editor, KEY_ENTER_COMMAND)

      // Parentheses in the path are encoded, or they would end the Markdown link.
      expect(describeLine(editor)[0]).toBe('ref:qtap://Novel%20Drafts/scenes/02-scene%20%28old%29.md')
      expect(readText(editor)).toBe(
        '#[scenes/02-scene (old).md](qtap://Novel%20Drafts/scenes/02-scene%20%28old%29.md) ',
      )
    })

    it('is one undo: the chip goes and the typed fragment comes back', async () => {
      const editor = mount()
      await openMenu(editor, 'Read ')
      await typeMore(editor, '#scen')
      await press(editor, KEY_ENTER_COMMAND)
      expect(describeLine(editor).some((part) => part.startsWith('ref:'))).toBe(true)

      act(() => {
        editor.dispatchCommand(UNDO_COMMAND, undefined)
      })
      flush(editor)
      await settle()

      expect(readText(editor)).toBe('Read #scen')
    })
  })

  describe('Escape', () => {
    it('closes the menu and leaves the text as typed', async () => {
      const editor = mount()
      await openMenu(editor, '#scen')
      await key(editor, 'Escape')
      await press(editor, KEY_ESCAPE_COMMAND)

      expect(screen.queryAllByRole('option')).toHaveLength(0)
      expect(readText(editor)).toBe('#scen')
    })
  })
})
