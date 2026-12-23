import { signal } from '@angular/core'

import type { SlashCommandContext } from '@/lib/editor/slash-command-host'
import type { SlashBuiltInToolSource, SlashCustomToolSource } from '@/lib/slash-commands'

import { clearBody } from '../../testing/dom'
import { mountTypeaheadEditor, type TypeaheadHarness } from '../typeahead/spec-harness'
import { SLASH_COMMAND_TAG, slashCommandPlugin, type SlashCommandHost } from './slash-command-plugin'

/**
 * The composer's `/` command menu, against a REAL Lexical editor: React's
 * cases (`SlashCommandPlugin.test.tsx`), same tools, same keystrokes, same
 * expected text.
 *
 * Trigger, ranking and registry rules are pinned in `lib/slash-commands/__tests__`;
 * this suite is about the wiring — that the menu opens and narrows, that a pick
 * removes the typed `/query` in one undoable step and then dispatches to the
 * right handler, and that prose and the setting keep it shut.
 */

const BUILT_INS: SlashBuiltInToolSource[] = [
  { id: 'self_inventory', name: 'Self Inventory', description: 'Look in your pockets', category: 'utility', parameters: { type: 'object', properties: {} } },
  { id: 'wardrobe_wear', name: 'Wear Wardrobe Items', description: 'Put things on', category: 'wardrobe', parameters: { type: 'object', properties: { operations: { type: 'array' } } } },
  { id: 'generate_image', name: 'Generate Image', description: 'Paint', available: false, unavailableReason: 'no profile' },
]

const ROSTER: SlashCustomToolSource[] = [
  { name: 'unlock', title: 'Force the Lock', description: 'Pick it', parameters: { bonus: { type: 'number' } }, asCharacterId: 'char-1' },
  { name: 'wear_regalia', title: 'Wear Regalia', description: 'Dress up', parameters: {}, asCharacterId: 'char-1' },
]

const LISTBOX_ID = 'slash-command-listbox'

describe('slashCommandPlugin', () => {
  let harness: TypeaheadHarness | undefined
  let context: SlashCommandContext
  const calls = {
    attach: vi.fn(),
    library: vi.fn(),
    inform: vi.fn(),
    d20: vi.fn(),
    openRunTool: vi.fn(),
    openCustomTool: vi.fn(),
    runBuiltInNow: vi.fn(async () => undefined),
    runCustomNow: vi.fn(async () => undefined),
  }
  /** Every `setMenuOpen` the plugin made. */
  let opens: boolean[] = []
  /** Whether the two lists answer once they are asked for. */
  const arrived = signal(true)
  /** The chat setting `composerSlashCommands`. */
  const setting = signal(true)

  beforeEach(() => {
    for (const call of Object.values(calls)) call.mockClear()
    arrived.set(true)
    setting.set(true)
  })

  afterEach(() => {
    harness?.destroy()
    harness = undefined
    clearBody()
  })

  function mount(options: { customToolsAvailable?: boolean } = {}): TypeaheadHarness {
    const menuOpen = signal(false)
    opens = []
    context = {
      chatId: 'chat-1',
      actions: { attach: calls.attach, library: calls.library, inform: calls.inform, d20: calls.d20 },
      openRunTool: calls.openRunTool,
      openCustomTool: calls.openCustomTool,
      runBuiltInNow: calls.runBuiltInNow,
      runCustomNow: calls.runCustomNow,
      customToolsAvailable: options.customToolsAvailable ?? true,
    }
    // The lists, as the composer's queries hold them: nothing until the menu opens.
    const listed = () => menuOpen() && arrived()
    const host: SlashCommandHost = {
      context,
      builtInTools: { tools: () => (listed() ? BUILT_INS : undefined), isPending: () => !listed() },
      customTools: { tools: () => (listed() ? ROSTER : undefined), isPending: () => !listed() },
      setMenuOpen: (open) => {
        opens.push(open)
        menuOpen.set(open)
      },
    }
    harness = mountTypeaheadEditor((injector) => [slashCommandPlugin({ host: () => (setting() ? host : null), injector })])
    return harness
  }

  async function openMenu(h: TypeaheadHarness, text: string): Promise<void> {
    h.seed(text)
    await h.settle()
  }

  const menuMessage = (h: TypeaheadHarness) => h.menu()?.querySelector('.qt-typeahead-empty')?.textContent?.trim() ?? null

  describe('the menu', () => {
    it('opens on a bare / with actions, custom tools and available built-ins', async () => {
      const h = mount()
      await openMenu(h, '/')

      const labels = h.menuRows()!
      expect(labels.some((label) => label.includes('/attach'))).toBe(true)
      expect(labels.some((label) => label.includes('/unlock'))).toBe(true)
      expect(labels.some((label) => label.includes('/wardrobe_wear'))).toBe(true)
      expect(labels.some((label) => label.includes('/generate_image'))).toBe(false)
      expect(labels.some((label) => label.includes('/pascal'))).toBe(true)
    })

    it('narrows as the writer types', async () => {
      const h = mount()
      await openMenu(h, 'then /un')

      expect(h.menuRows()).toEqual([expect.stringContaining('/unlock')])
    })

    it('finds a tool by a word of its id', async () => {
      const h = mount()
      await openMenu(h, '/wear')

      expect(h.menuRows()![0]).toContain('/wear_regalia')
      expect(h.menuRows()!.some((label) => label.includes('/wardrobe_wear'))).toBe(true)
    })

    for (const text of ['and/or', '10/15', 'see http://x']) {
      it(`stays shut in prose: ${JSON.stringify(text)}`, async () => {
        const h = mount()
        await openMenu(h, text)

        expect(h.menuRows()).toBeNull()
      })
    }

    it('stays shut against the run before it, as within one', async () => {
      const h = mount()
      h.seedAfterBoldRun('and', '/or')
      await h.settle()

      expect(h.menuRows()).toBeNull()
    })

    it('stays shut in a code block and in inline code', async () => {
      const h = mount()
      h.seedCodeBlock('/att')
      await h.settle()
      expect(h.menuRows()).toBeNull()

      h.seedInlineCode('/att')
      await h.settle()
      expect(h.menuRows()).toBeNull()
    })

    it('stays shut during an IME composition', async () => {
      const h = mount()
      h.seed('')
      h.setComposing(true)
      h.type('/att')
      await h.settle()

      expect(h.menuRows()).toBeNull()
    })

    it('never mounts while the setting is off', async () => {
      setting.set(false)
      const h = mount()
      await openMenu(h, '/att')

      expect(h.menuRows()).toBeNull()
      // Enter reaches the editor (a new paragraph here; a send in the composer).
      h.press('Enter')
      expect(h.text().startsWith('/att')).toBe(true)
      expect(h.text()).not.toBe('/att')
      expect(calls.attach).not.toHaveBeenCalled()
      expect(opens).toEqual([])
    })

    it('closes, and stops asking for the lists, when the setting goes off', async () => {
      const h = mount()
      await openMenu(h, '/att')
      expect(h.menuRows()).not.toBeNull()

      setting.set(false)
      await h.settle()
      expect(h.menuRows()).toBeNull()
      expect(opens).toEqual([true, false])
    })

    it('draws each row as React does: the command and its name, where it comes from, its icon', async () => {
      const h = mount()
      await openMenu(h, '/atta')

      const row = h.menu()!.querySelector('[role="option"]')!
      expect(row.querySelector('.qt-typeahead-option-label')!.textContent!.trim()).toMatch(/^\/attach — /)
      expect(row.querySelector('.qt-typeahead-option-detail')!.textContent!.trim().length).toBeGreaterThan(0)
      const icon = row.querySelector('.qt-typeahead-option-glyph .qt-icon')!
      expect(icon.getAttribute('data-icon')).toBe('paperclip')
      expect(icon.getAttribute('aria-hidden')).toBe('true')
      expect(icon.classList.contains('w-4')).toBe(true)
      expect(icon.classList.contains('h-4')).toBe(true)
    })

    it('is a listbox the editable points at while it is open', async () => {
      const h = mount()
      await openMenu(h, '/wear')

      expect(h.menu()!.id).toBe(LISTBOX_ID)
      expect(h.root.getAttribute('aria-controls')).toBe(LISTBOX_ID)
      expect(h.root.getAttribute('aria-expanded')).toBe('true')
      expect(h.root.getAttribute('aria-activedescendant')).toBe(h.menu()!.querySelector('[role="option"]')!.id)
    })

    it('asks for the lists only while there is a query at the caret', async () => {
      const h = mount()
      h.seed('no commands here')
      await h.settle()
      expect(opens).toEqual([])

      await openMenu(h, '/att')
      expect(opens).toEqual([true])

      // A space ends the trigger, and the query with it.
      h.type(' ')
      await h.settle()
      expect(opens).toEqual([true, false])
    })

    it('leaves Pascal out while the chat has no roster', async () => {
      const h = mount({ customToolsAvailable: false })
      await openMenu(h, '/')

      const labels = h.menuRows()!
      expect(labels.some((label) => label.includes('/pascal'))).toBe(false)
      expect(labels.some((label) => label.includes('/unlock'))).toBe(false)
      expect(labels.some((label) => label.includes('/tool'))).toBe(true)
    })
  })

  describe('while the lists are loading', () => {
    it('says so and holds Enter and Tab while nothing matches', async () => {
      arrived.set(false)
      const h = mount()
      await openMenu(h, '/self_inv')

      expect(menuMessage(h)).toBe('Consulting the tool room…')
      expect(h.press('Enter').handled).toBe(true)
      expect(h.press('Tab').handled).toBe(true)
      // Held: no new paragraph, and nothing ran.
      expect(h.text()).toBe('/self_inv')
      expect(h.menuRows()).toEqual([])
    })

    it('does not hold Enter when an action already matches', async () => {
      arrived.set(false)
      const h = mount()
      await openMenu(h, '/atta')

      expect(h.press('Enter').handled).toBe(true)
      expect(calls.attach).toHaveBeenCalledTimes(1)
    })

    it('turns the label into rows once the lists arrive', async () => {
      arrived.set(false)
      const h = mount()
      await openMenu(h, '/self_inv')
      expect(h.menuRows()).toEqual([])

      arrived.set(true)
      await h.settle()
      expect(h.menuRows()).toEqual([expect.stringContaining('/self_inventory')])
    })

    it('Escape closes the menu and releases both keys', async () => {
      arrived.set(false)
      const h = mount()
      await openMenu(h, '/self_inv')
      h.press('Escape')
      expect(h.menuRows()).toBeNull()

      expect(h.press('Tab').handled).toBe(false)
      // Enter is the editor's again: a new paragraph here.
      h.press('Enter')
      expect(h.text()).not.toBe('/self_inv')
    })

    it('a settled menu with nothing in it says so and lets Enter through', async () => {
      const h = mount()
      await openMenu(h, '/zzqx')

      expect(menuMessage(h)).toBe('No such command')
      expect(h.press('Tab').handled).toBe(false)
      h.press('Enter')
      expect(h.text()).not.toBe('/zzqx')
    })
  })

  describe('the shared typeahead keys', () => {
    it('ArrowDown moves the highlight', async () => {
      const h = mount()
      await openMenu(h, '/wear')
      expect(h.activeRow()).toContain('/wear_regalia')

      expect(h.press('ArrowDown').handled).toBe(true)
      expect(h.activeRow()).toContain('/wardrobe_wear')
    })

    it('Ctrl+N and Ctrl+P move the highlight down and up', async () => {
      const h = mount()
      await openMenu(h, '/wear')

      expect(h.press('n', { ctrlKey: true }).handled).toBe(true)
      expect(h.activeRow()).toContain('/wardrobe_wear')
      expect(h.press('p', { ctrlKey: true }).handled).toBe(true)
      expect(h.activeRow()).toContain('/wear_regalia')
    })

    it('Space picks the highlighted row once the writer has moved it', async () => {
      const h = mount()
      await openMenu(h, '/wear')
      h.press('ArrowDown')

      expect(h.press(' ').handled).toBe(true)
      expect(calls.openRunTool).toHaveBeenCalledWith('wardrobe_wear')
    })

    it('Space picks nothing before the highlight has moved', async () => {
      const h = mount()
      await openMenu(h, '/atta')

      expect(h.press(' ').handled).toBe(false)
      expect(calls.attach).not.toHaveBeenCalled()

      // The space the browser then types leaves the text as prose.
      h.type(' ')
      await h.settle()
      expect(h.text()).toBe('/atta ')
      expect(h.menuRows()).toBeNull()
    })

    it('Escape leaves the text and the menu stays shut as the writer keeps typing', async () => {
      const h = mount()
      await openMenu(h, '/att')
      h.press('Escape')
      expect(h.menuRows()).toBeNull()
      expect(h.text()).toBe('/att')

      h.type('a')
      await h.settle()
      expect(h.text()).toBe('/atta')
      expect(h.menuRows()).toBeNull()
      expect(calls.attach).not.toHaveBeenCalled()
    })

    it('a fresh trigger after an Escape opens again', async () => {
      const h = mount()
      await openMenu(h, '/att')
      h.press('Escape')
      h.type(' /infor')
      await h.settle()

      expect(h.menuRows()).toEqual([expect.stringContaining('/inform')])
    })
  })

  describe('picking a command', () => {
    it('Enter removes the typed text and runs the action', async () => {
      const h = mount()
      await openMenu(h, '/atta')

      expect(h.press('Enter').handled).toBe(true)
      expect(h.text()).toBe('')
      expect(calls.attach).toHaveBeenCalledTimes(1)
      expect(h.menuRows()).toBeNull()
    })

    it('Tab does the same', async () => {
      const h = mount()
      await openMenu(h, '/atta')

      expect(h.press('Tab').handled).toBe(true)
      expect(h.text()).toBe('')
      expect(calls.attach).toHaveBeenCalledTimes(1)
    })

    it('a press on a row takes it', async () => {
      const h = mount()
      await openMenu(h, '/atta')
      h.menu()!.querySelector('[role="option"]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
      h.flush()

      expect(h.text()).toBe('')
      expect(calls.attach).toHaveBeenCalledTimes(1)
    })

    it('keeps the surrounding text', async () => {
      const h = mount()
      await openMenu(h, 'hello /infor')
      h.press('Enter')

      expect(h.text()).toBe('hello ')
      expect(calls.inform).toHaveBeenCalledTimes(1)
    })

    it('one undo brings the typed text back', async () => {
      const h = mount()
      await openMenu(h, '/atta')
      h.press('Enter')
      expect(h.text()).toBe('')

      h.undo()
      expect(h.text()).toBe('/atta')
    })

    it('one undo brings back what was typed a key at a time, and not the typing before it', async () => {
      const h = mount()
      h.seed('')
      h.type('hello /atta')
      await h.settle()
      h.press('Enter')
      expect(h.text()).toBe('hello ')

      h.undo()
      expect(h.text()).toBe('hello /atta')
    })

    it('marks the removal, and runs the command once the text has gone', async () => {
      const h = mount()
      await openMenu(h, '/atta')
      const tags: string[] = []
      const stop = h.editor.registerUpdateListener((update) => {
        tags.push(...update.tags)
      })
      let textWhenRun: string | null = null
      calls.attach.mockImplementationOnce(() => {
        textWhenRun = h.text()
      })
      h.press('Enter')
      stop()

      expect(tags).toContain(SLASH_COMMAND_TAG)
      expect(textWhenRun).toBe('')
    })

    it('Escape closes the menu and leaves the text', async () => {
      const h = mount()
      await openMenu(h, '/atta')

      expect(h.press('Escape').handled).toBe(true)
      expect(h.menuRows()).toBeNull()
      expect(h.text()).toBe('/atta')
      expect(calls.attach).not.toHaveBeenCalled()
    })

    it('opens Run Tool on the form of a built-in with parameters', async () => {
      const h = mount()
      await openMenu(h, '/wardrobe_w')
      h.press('Enter')

      expect(calls.openRunTool).toHaveBeenCalledWith('wardrobe_wear')
      expect(calls.runBuiltInNow).not.toHaveBeenCalled()
    })

    it('runs a built-in with no parameters at once', async () => {
      const h = mount()
      await openMenu(h, '/self_inventory')
      h.press('Enter')

      expect(calls.runBuiltInNow).toHaveBeenCalledWith('self_inventory')
      expect(calls.openRunTool).not.toHaveBeenCalled()
    })

    it('opens the custom-tool dialog for a Pascal tool with parameters', async () => {
      const h = mount()
      await openMenu(h, '/unlock')
      h.press('Enter')

      expect(calls.openCustomTool).toHaveBeenCalledWith({ name: 'unlock', asCharacterId: 'char-1' })
    })

    it('runs a Pascal tool with no parameters at once', async () => {
      const h = mount()
      await openMenu(h, '/wear_regalia')
      h.press('Enter')

      expect(calls.runCustomNow).toHaveBeenCalledWith({ name: 'wear_regalia', asCharacterId: 'char-1' })
    })

    it('/roll opens Run Tool on rng; /d20 is the quick roll', async () => {
      const h = mount()
      await openMenu(h, '/roll')
      h.press('Enter')
      expect(calls.openRunTool).toHaveBeenCalledWith('rng')

      await openMenu(h, '/d20')
      h.press('Enter')
      expect(calls.d20).toHaveBeenCalledTimes(1)
    })

    it('/tool and /pascal open their dialogs with nothing chosen', async () => {
      const h = mount()
      await openMenu(h, '/tool')
      h.press('Enter')
      expect(calls.openRunTool).toHaveBeenCalledWith()

      await openMenu(h, '/pascal')
      h.press('Enter')
      expect(calls.openCustomTool).toHaveBeenCalledWith()
    })
  })
})
