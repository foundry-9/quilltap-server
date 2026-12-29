import { signal } from '@angular/core'
import { $getRoot, $getSelection, $isElementNode, $isRangeSelection } from 'lexical'

import type { DocReferenceCandidate } from '@/lib/doc-references/search'
import { $isDocumentReferenceDataNode } from '@/lib/editor/lexical/doc-reference'

import { clearBody } from '../../testing/dom'
import { mountTypeaheadEditor, type TypeaheadHarness } from '../typeahead/spec-harness'
import { DOC_REFERENCE_TAG, docRefTypeaheadPlugin, type DocReferenceSource } from './doc-ref-typeahead-plugin'

/**
 * The composer's `#` document menu, against a REAL Lexical editor: the old
 * React editor's cases, same shelves, same keystrokes, same expected text.
 *
 * Where a trigger starts is pinned in `lib/doc-references/__tests__`, and the
 * search's scope and ordering beside the search itself; this suite is about the
 * wiring — that the menu opens on a typed fragment and asks the source for it,
 * that a pick lands a chip and a space in one undoable step, and that a heading
 * and the setting keep it shut.
 */

const SHELVES: DocReferenceCandidate[] = [
  { mountPointId: 'mp-1', mountPointName: 'Novel Drafts', fileId: 'f-1', linkId: 'l-1', fileName: '01-opening.md', relativePath: 'scenes/01-opening.md', uri: 'qtap://Novel%20Drafts/scenes/01-opening.md' },
  { mountPointId: 'mp-1', mountPointName: 'Novel Drafts', fileId: 'f-2', linkId: 'l-2', fileName: '02-scene (old).md', relativePath: 'scenes/02-scene (old).md', uri: 'qtap://Novel%20Drafts/scenes/02-scene%20(old).md' },
  { mountPointId: 'mp-2', mountPointName: 'Research', fileId: 'f-3', linkId: 'l-3', fileName: 'outline.md', relativePath: 'outline.md', uri: 'qtap://Research/outline.md' },
]

const LISTBOX_ID = 'qt-doc-reference-typeahead-listbox'

type Catalogue = 'answers' | 'never' | 'fails' | 'slow'

describe('docRefTypeaheadPlugin', () => {
  let harness: TypeaheadHarness | undefined
  /** Every `search` the plugin made for a term, `[term, limit]`. */
  let searches: [string, number][] = []
  /** The slow catalogue's answer to the term last asked for comes; the last list stands till then. */
  let answer = () => {}
  /** The chat setting `composerDocReferences`. */
  const setting = signal(true)

  beforeEach(() => setting.set(true))

  afterEach(() => {
    harness?.destroy()
    harness = undefined
    clearBody()
  })

  function mount(options: { catalogue?: Catalogue; incomplete?: boolean } = {}): TypeaheadHarness {
    const catalogue = options.catalogue ?? 'answers'
    const term = signal('')
    searches = []
    const answered = signal('')
    answer = () => answered.set(term())
    // The server's matching, near enough: a case-insensitive substring of the path.
    const source: DocReferenceSource = {
      search: (next, limit) => {
        if (next) searches.push([next, limit])
        term.set(next)
      },
      results: () => {
        const listed = catalogue === 'answers' ? term() : catalogue === 'slow' ? answered() : ''
        return listed ? SHELVES.filter((doc) => doc.relativePath.toLowerCase().includes(listed.toLowerCase())) : undefined
      },
      isPending: () => catalogue === 'never' || !term() || (catalogue === 'slow' && !answered()),
      isFetching: () => (catalogue === 'never' || (catalogue === 'slow' && answered() !== term())) && term().length > 0,
      isPrevious: () => catalogue === 'slow' && answered() !== '' && answered() !== term(),
      isError: () => catalogue === 'fails' && term().length > 0,
      isIncomplete: () => options.incomplete === true,
    }
    harness = mountTypeaheadEditor((injector) => [docRefTypeaheadPlugin({ source: () => (setting() ? source : null), injector })])
    return harness
  }

  /** Long enough for the debounce and the render that follows. */
  async function settle(h: TypeaheadHarness): Promise<void> {
    await h.settle()
    await new Promise((resolve) => setTimeout(resolve, 150))
    await h.settle()
  }

  async function openMenu(h: TypeaheadHarness, text: string): Promise<void> {
    h.seed(text)
    await settle(h)
  }

  const menuMessage = (h: TypeaheadHarness) => h.menu()?.querySelector('.qt-typeahead-empty')?.textContent?.trim() ?? null

  /** The paragraph's children: a chip as `ref:<uri>`, text as itself. */
  function describeLine(h: TypeaheadHarness): string[] {
    return h.editor.getEditorState().read(() => {
      const paragraph = $getRoot().getFirstChild()
      if (!$isElementNode(paragraph)) return []
      return paragraph
        .getChildren()
        .map((node) => ($isDocumentReferenceDataNode(node) ? `ref:${node.getUri()}` : node.getTextContent()))
    })
  }

  describe('the menu', () => {
    it('opens on a typed fragment and lists the matching documents', async () => {
      const h = mount()
      await openMenu(h, 'Read #scen')

      expect(searches).toEqual([['scen', 12]])
      expect(h.menuRows()).toEqual(['scenes/01-opening.md', 'scenes/02-scene (old).md'])
      // The store rides as the row's detail, and a file icon leads it.
      const row = h.menu()!.querySelector('[role="option"]')!
      expect(row.querySelector('.qt-typeahead-option-detail')!.textContent!.trim()).toBe('Novel Drafts')
      const icon = row.querySelector('.qt-typeahead-option-glyph .qt-icon')!
      expect(icon.getAttribute('data-icon')).toBe('file')
      expect(icon.classList.contains('w-4')).toBe(true)
      expect(icon.classList.contains('h-4')).toBe(true)
    })

    it('is the wider documents menu, a listbox the editable points at', async () => {
      const h = mount()
      await openMenu(h, '#scen')

      expect(h.menu()!.id).toBe(LISTBOX_ID)
      expect(h.menu()!.classList.contains('qt-typeahead-menu-documents')).toBe(true)
      expect(h.root.getAttribute('aria-controls')).toBe(LISTBOX_ID)
      expect(h.root.getAttribute('aria-expanded')).toBe('true')
      expect(h.root.getAttribute('aria-activedescendant')).toBe(h.menu()!.querySelector('[role="option"]')!.id)
    })

    it('narrows as the writer types', async () => {
      const h = mount()
      await openMenu(h, '#scen')
      h.type('es/01')
      await settle(h)

      expect(h.menuRows()).toEqual(['scenes/01-opening.md'])
    })

    it('asks once typing has paused, not at every keystroke', async () => {
      const h = mount()
      h.seed('')
      h.type('#sc')
      await h.settle()
      h.type('en')
      await h.settle()
      expect(searches).toEqual([])

      await settle(h)
      expect(searches).toEqual([['scen', 12]])
    })

    it('counts the pause from the last change of the query, not from the last update', async () => {
      const h = mount()
      h.seed('#scen')
      await new Promise((resolve) => setTimeout(resolve, 80))
      // An update that leaves the query as it is.
      h.flush()
      await new Promise((resolve) => setTimeout(resolve, 80))
      await h.settle()

      expect(searches).toEqual([['scen', 12]])
    })

    it('does not say that a document is not there when some stores could not be read', async () => {
      const h = mount({ incomplete: true })
      await openMenu(h, '#zzz')
      expect(menuMessage(h)).toBe('No such document upon the shelves that could be read; some could not')
    })

    it('says so when nothing matches, and lets Enter through', async () => {
      const h = mount()
      await openMenu(h, '#zzz')

      expect(h.menuRows()).toEqual([])
      expect(menuMessage(h)).toBe('No such document upon the shelves')
      // Nothing to pick: Enter is the editor's (a new paragraph here; a send in the composer).
      expect(h.press('Tab').handled).toBe(false)
      h.press('Enter')
      expect(describeLine(h).some((part) => part.startsWith('ref:'))).toBe(false)
      expect(h.text()).not.toBe('#zzz')
    })

    for (const text of ['# Chapter One', '#', '# ', '## Part', 'C#', 'issue#4', 'tagged #scen and on']) {
      it(`stays shut and asks nothing for ${JSON.stringify(text)}`, async () => {
        const h = mount()
        await openMenu(h, text)

        expect(h.menuRows()).toBeNull()
        expect(searches).toEqual([])
      })
    }

    it('stays shut against the run before it, as within one', async () => {
      const h = mount()
      h.seedAfterBoldRun('issue', '#scen')
      await settle(h)

      expect(h.menuRows()).toBeNull()
      expect(searches).toEqual([])
    })

    it('stays shut in a code block and in inline code', async () => {
      const h = mount()
      h.seedCodeBlock('#scen')
      await settle(h)
      expect(h.menuRows()).toBeNull()

      h.seedInlineCode('#scen')
      await settle(h)
      expect(h.menuRows()).toBeNull()
      expect(searches).toEqual([])
    })

    it('stays shut during an IME composition', async () => {
      const h = mount()
      h.seed('')
      h.setComposing(true)
      h.type('#scen')
      await settle(h)

      expect(h.menuRows()).toBeNull()
      expect(searches).toEqual([])
    })

    it('never mounts while the setting is off', async () => {
      setting.set(false)
      const h = mount()
      await openMenu(h, '#scen')

      expect(h.menuRows()).toBeNull()
      expect(searches).toEqual([])
      expect(h.text()).toBe('#scen')
      expect(h.press('Tab').handled).toBe(false)
    })

    it('never offers the list of an earlier #', async () => {
      const h = mount()
      await openMenu(h, '#scen')
      h.seed('nothing here')
      await settle(h)
      h.seed('#out')
      // Before the pause is over, the menu is open on nothing.
      await h.settle()
      expect(h.menuRows()).toEqual([])

      await settle(h)
      expect(h.menuRows()).toEqual(['outline.md'])
    })
  })

  describe('while the catalogue has not answered', () => {
    it('says it is consulting the catalogue before the pause is over, and holds Enter and Tab', async () => {
      const h = mount()
      h.seed('#scen')
      await h.settle()

      expect(menuMessage(h)).toBe('Consulting the catalogue…')
      expect(h.press('Enter').handled).toBe(true)
      expect(h.press('Tab').handled).toBe(true)
      // Held: no new paragraph.
      expect(h.text()).toBe('#scen')
    })

    it('goes on saying so, and holding, while the first answer is on its way', async () => {
      const h = mount({ catalogue: 'never' })
      await openMenu(h, '#scen')

      expect(menuMessage(h)).toBe('Consulting the catalogue…')
      expect(h.press('Enter').handled).toBe(true)
      expect(h.press('Tab').handled).toBe(true)
      expect(h.text()).toBe('#scen')

      // Escape closes the menu and releases both keys.
      h.press('Escape')
      expect(h.menuRows()).toBeNull()
      expect(h.press('Tab').handled).toBe(false)
      h.press('Enter')
      expect(h.text()).not.toBe('#scen')
    })

    it('says so when the catalogue cannot be reached, and lets Enter through', async () => {
      const h = mount({ catalogue: 'fails' })
      await openMenu(h, '#scen')

      expect(menuMessage(h)).toBe('The catalogue could not be reached')
      expect(h.press('Tab').handled).toBe(false)
      h.press('Enter')
      expect(h.text()).not.toBe('#scen')
    })
  })

  describe('while the last list stands in for the next (#846)', () => {
    it('holds Enter and Tab until the list answers the text now typed', async () => {
      const h = mount({ catalogue: 'slow' })
      await openMenu(h, '#scen')
      answer()
      await h.settle()
      expect(h.menuRows()).toEqual(['scenes/01-opening.md', 'scenes/02-scene (old).md'])

      // Before the pause is over.
      h.type('es/02')
      await h.settle()
      expect(h.menuRows()).toHaveLength(2)
      expect(h.press('Enter').handled).toBe(true)
      expect(h.press('Tab').handled).toBe(true)
      expect(h.text()).toBe('#scenes/02')

      // And while the answer is on its way.
      await settle(h)
      expect(searches.at(-1)).toEqual(['scenes/02', 12])
      expect(h.menuRows()).toHaveLength(2)
      expect(h.press('Enter').handled).toBe(true)
      expect(h.press('Tab').handled).toBe(true)
      expect(h.text()).toBe('#scenes/02')

      answer()
      await h.settle()
      expect(h.press('Enter').handled).toBe(true)
      expect(describeLine(h)[0]).toBe('ref:qtap://Novel%20Drafts/scenes/02-scene%20%28old%29.md')
    })

    it('lets go of both keys at Escape', async () => {
      const h = mount({ catalogue: 'slow' })
      await openMenu(h, '#scen')
      answer()
      await h.settle()
      h.type('es')
      await h.settle()
      h.press('Escape')
      expect(h.press('Tab').handled).toBe(false)
      h.press('Enter')
      expect(h.text()).not.toBe('#scenes')
    })
  })

  describe('a pick', () => {
    it('Enter replaces the fragment with a chip and a space', async () => {
      const h = mount()
      await openMenu(h, 'Read #scen')

      expect(h.press('Enter').handled).toBe(true)

      expect(describeLine(h)).toEqual(['Read ', 'ref:qtap://Novel%20Drafts/scenes/01-opening.md', ' '])
      expect(h.text()).toBe('Read #[scenes/01-opening.md](qtap://Novel%20Drafts/scenes/01-opening.md) ')
      expect(h.menuRows()).toBeNull()
    })

    it('carries the store and the path on the chip', async () => {
      const h = mount()
      await openMenu(h, '#outl')
      h.press('Enter')

      const chip = h.editor.getEditorState().read(() => {
        const paragraph = $getRoot().getFirstChild()
        const node = $isElementNode(paragraph) ? paragraph.getFirstChild() : null
        return $isDocumentReferenceDataNode(node) ? node.exportJSON() : null
      })
      expect(chip).toMatchObject({
        type: 'doc-ref',
        uri: 'qtap://Research/outline.md',
        displayName: 'outline.md',
        mountPointId: 'mp-2',
        path: 'outline.md',
      })
    })

    it('leaves the caret after the space, ready for the next word', async () => {
      const h = mount()
      await openMenu(h, '#outl')
      h.press('Enter')
      h.type('is the plan')

      expect(describeLine(h)).toEqual(['ref:qtap://Research/outline.md', ' is the plan'])
    })

    it('Tab picks as Enter does, and so does a press on a row', async () => {
      const h = mount()
      await openMenu(h, '#outl')
      expect(h.press('Tab').handled).toBe(true)
      expect(describeLine(h)[0]).toBe('ref:qtap://Research/outline.md')

      await openMenu(h, '#scen')
      h.menu()!
        .querySelectorAll('[role="option"]')[1]
        .dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
      h.flush()
      expect(describeLine(h)[0]).toBe('ref:qtap://Novel%20Drafts/scenes/02-scene%20%28old%29.md')
    })

    it('takes the row the arrow keys moved to', async () => {
      const h = mount()
      await openMenu(h, '#scen')
      h.press('ArrowDown')
      h.press('Enter')

      // Parentheses in the path are encoded, or they would end the Markdown link.
      expect(describeLine(h)[0]).toBe('ref:qtap://Novel%20Drafts/scenes/02-scene%20%28old%29.md')
      expect(h.text()).toBe('#[scenes/02-scene (old).md](qtap://Novel%20Drafts/scenes/02-scene%20%28old%29.md) ')
    })

    it('draws the chip it lands', async () => {
      const h = mount()
      await openMenu(h, '#outl')
      h.press('Enter')

      // The chip's own drawing is `doc-ref-chip.ts`'s; the node's element is there for it.
      expect(h.root.querySelector('span.qt-doc-ref')).not.toBeNull()
    })

    it('is one undo: the chip goes and the typed fragment comes back', async () => {
      const h = mount()
      h.seed('Read ')
      // In one insertion. Typed a key at a time, the pick falls within
      // Lexical's history delay of the last key and reads to it as one more
      // character typed (a new one-character text node, the caret after it), so
      // the undo takes the typing with it.
      h.editor.update(
        () => {
          const selection = $getSelection()
          if ($isRangeSelection(selection)) selection.insertText('#scen')
        },
        { discrete: true },
      )
      await settle(h)
      const tags: string[] = []
      const stop = h.editor.registerUpdateListener((update) => {
        tags.push(...update.tags)
      })
      h.press('Enter')
      stop()
      expect(describeLine(h).some((part) => part.startsWith('ref:'))).toBe(true)
      expect(tags).toContain(DOC_REFERENCE_TAG)

      h.undo()
      expect(h.text()).toBe('Read #scen')
    })
  })

  describe('Escape', () => {
    it('closes the menu and leaves the text as typed', async () => {
      const h = mount()
      await openMenu(h, '#scen')

      expect(h.press('Escape').handled).toBe(true)
      expect(h.menuRows()).toBeNull()
      expect(h.text()).toBe('#scen')
    })

    it('keeps it shut as the writer goes on typing the same fragment', async () => {
      const h = mount()
      await openMenu(h, '#scen')
      h.press('Escape')
      h.type('es')
      await settle(h)

      expect(h.menuRows()).toBeNull()
      expect(h.text()).toBe('#scenes')
    })
  })
})
