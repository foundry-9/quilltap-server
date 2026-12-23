import { BLUR_COMMAND, COMMAND_PRIORITY_HIGH, FOCUS_COMMAND, KEY_ENTER_COMMAND, KEY_TAB_COMMAND } from 'lexical'

import { EMOJI_PROFILE } from '@/lib/char-insert/profiles/emoji'
import { buildIndex, searchChars } from '@/lib/char-insert/search'
import { registerTextReplacement } from '@/lib/editor/lexical/plugins/text-replacement'
import { compileRules, type CompiledRules } from '@/lib/text-replacement/rules'

import datasetPayload from '../../../../../public/emoji/emoji-index.v2.json'
import { clearBody } from '../../testing/dom'
import { jsonResponse } from '../../testing/query-harness'
import { CharRecents } from '../../ui/char-recents'
import type { EditorPlugin } from '../lexical-mount'
import { mountTypeaheadEditor, type TypeaheadHarness } from '../typeahead/spec-harness'
import { charTypeaheadPlugin } from './char-typeahead-plugin'
import { insertCharAtSelection } from './insert-char'

/**
 * The emoji profile of the character typeahead, against the real Lexical
 * editor and the real committed dataset (served through a fetch stub, as the
 * browser would fetch it): the lazy load, the trigger, the closing-colon
 * commit, the bail conditions, the menu and its keys, and undo. The cases are
 * React's (`CharTypeaheadPlugin.emoji.test.tsx`), then this port's own: the
 * menu, which React leaves to `@lexical/react`. The `:name` match rules
 * themselves are pinned in `lib/char-insert/__tests__`.
 */

/** The dataset's own characters, found by lookup so no invisible code point is transcribed. */
const SMILE = (datasetPayload.emoji as { c: string; s: string[] }[]).find((entry) => entry.s.includes('smile'))!.c

/** What the menu should list for `:smi`, taken from the engine rather than transcribed. */
const SMI_ROWS = searchChars(buildIndex(datasetPayload), 'smi', 10)

const rule = (fromText: string, toText: string): CompiledRules =>
  compileRules([{ id: 'r1', fromText, toText, enabled: true, caseSensitive: false, sortOrder: 0, createdAt: '', updatedAt: '' }])

const NO_RULES = compileRules([])

const recents = () => JSON.parse(window.localStorage.getItem(EMOJI_PROFILE.recentsStorageKey) ?? 'null') as string[] | null

/**
 * Who hears Enter and Tab beneath the menu: the composer sends on Enter at
 * high priority (`KeyboardPlugin`), so a key the menu leaves alone must arrive
 * there. Without it, rich text takes both keys itself and prevents their
 * default, which says nothing about the menu.
 */
function keysBeneath(h: TypeaheadHarness): string[] {
  const heard: string[] = []
  const hear = (event: KeyboardEvent | null) => {
    heard.push(event?.shiftKey ? `Shift+${event.key}` : (event?.key ?? ''))
    return true
  }
  h.editor.registerCommand(KEY_ENTER_COMMAND, hear, COMMAND_PRIORITY_HIGH)
  h.editor.registerCommand(KEY_TAB_COMMAND, hear, COMMAND_PRIORITY_HIGH)
  return heard
}

describe('charTypeaheadPlugin, the emoji profile', () => {
  let harness: TypeaheadHarness | undefined
  let datasetFetches = 0

  function stubFetch({ datasetFails = false } = {}) {
    datasetFetches = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (!String(input).includes('emoji-index.v2.json')) return jsonResponse({}, 404)
        datasetFetches += 1
        return datasetFails ? jsonResponse({ error: 'nope' }, 500) : jsonResponse(datasetPayload)
      }),
    )
  }

  beforeEach(() => {
    EMOJI_PROFILE.loader.resetForTests()
    window.localStorage.clear()
    stubFetch()
  })

  afterEach(() => {
    harness?.destroy()
    harness = undefined
    vi.unstubAllGlobals()
    clearBody()
  })

  function mount(options: { enabled?: boolean; rules?: CompiledRules } = {}): TypeaheadHarness {
    const enabled = options.enabled ?? true
    const textReplacement: EditorPlugin = (editor) =>
      registerTextReplacement(editor, { isEnabled: () => true, getRules: () => options.rules ?? NO_RULES })
    // The typeahead sits before text replacement, as in the editor.
    harness = mountTypeaheadEditor((injector) => [
      charTypeaheadPlugin({ profile: EMOJI_PROFILE, enabled: () => enabled, injector }),
      textReplacement,
    ])
    return harness
  }

  /**
   * Warm the lazy dataset the way the app does: it is fetched once a `:` is in
   * play, so type one and let the promise settle.
   */
  async function warmIndex(h: TypeaheadHarness) {
    h.seed('warm :ab')
    h.press(':')
    await h.settle()
  }

  describe('the closing-colon commit', () => {
    it('commits an exact shortcode without the menu ever mattering', async () => {
      const h = mount()
      await warmIndex(h)

      h.seed('hello :smile')
      expect(h.press(':').handled).toBe(true)
      expect(h.text()).toBe(`hello ${SMILE}`)
    })

    it('inserts no trailing space and leaves the caret after the emoji', async () => {
      const h = mount()
      await warmIndex(h)

      h.seed(':smile')
      h.press(':')

      expect(h.text()).toBe(SMILE)
      expect(h.caretOffset()).toBe(SMILE.length)
    })

    it('lets an unknown shortcode through as literal text', async () => {
      const h = mount()
      await warmIndex(h)

      h.seed('hello :notanemoji')
      expect(h.press(':').handled).toBe(false)
      expect(h.text()).toBe('hello :notanemoji')
    })

    it('records the pick in recents', async () => {
      const h = mount()
      await warmIndex(h)

      h.seed(':smile')
      h.press(':')
      await h.settle()

      expect(recents()).toEqual([SMILE])
    })

    it('reverts to the literal typed text in one undo', async () => {
      const h = mount()
      await warmIndex(h)

      h.seed('hello :smile')
      h.press(':')
      expect(h.text()).toBe(`hello ${SMILE}`)

      h.undo()
      expect(h.text()).toBe('hello :smile')
    })

    it('keeps what is typed after it out of that undo step', async () => {
      const h = mount()
      await warmIndex(h)

      h.seed('hello :smile')
      h.press(':')
      h.type(' there')

      h.undo()
      expect(h.text()).toBe(`hello ${SMILE}`)
    })

    it('commits at the start of a line after a line break', async () => {
      const h = mount()
      await warmIndex(h)

      h.seedLines('first line', ':smile')
      expect(h.press(':').handled).toBe(true)
      expect(h.text()).toBe(`first line\n${SMILE}`)
    })
  })

  describe('triggers that must never fire', () => {
    const cases: [string, string][] = [
      ['a URL scheme', 'see http:/'],
      ['a clock time', 'meet at 10:3'],
      ['a Windows path', 'open C:\\User'],
      ['an emoticon', 'hah :'],
      ['a colon glued to a word', 'ratio a:b'],
    ]
    for (const [label, text] of cases) {
      it(`does not commit on ${label}`, async () => {
        const h = mount()
        await warmIndex(h)

        h.seed(text)
        expect(h.press(':').handled).toBe(false)
        expect(h.text()).toBe(text)
      })
    }

    it('does not commit when the colon is glued to a preceding bold run', async () => {
      const h = mount()
      await warmIndex(h)

      // The anchor text node starts at `:`, so a naive offset-0 check would read
      // it as the start of the block. It is not: `bold` precedes it.
      h.seedAfterBoldRun('bold', ':smile')
      expect(h.press(':').handled).toBe(false)
      expect(h.text()).toBe('bold:smile')
    })

    it('does not open when the colon is glued to a document chip', async () => {
      const h = mount()
      await warmIndex(h)

      h.seedAfterChip(':smi')
      expect(h.menuRows()).toBeNull()
    })
  })

  describe('bail conditions', () => {
    it('does nothing inside a fenced code block', async () => {
      const h = mount()
      await warmIndex(h)

      h.seedCodeBlock('const x = :smile')
      expect(h.menuRows()).toBeNull()
      expect(h.press(':').handled).toBe(false)
      expect(h.text()).toBe('const x = :smile')
    })

    it('does nothing inside an inline code run', async () => {
      const h = mount()
      await warmIndex(h)

      h.seedInlineCode(':smile')
      expect(h.menuRows()).toBeNull()
      expect(h.press(':').handled).toBe(false)
      expect(h.text()).toBe(':smile')
    })

    it('does nothing while an IME composition is active', async () => {
      const h = mount()
      await warmIndex(h)

      h.seed(':smile')
      h.setComposing(true)

      expect(h.press(':').handled).toBe(false)
      expect(h.text()).toBe(':smile')
    })

    it('is inert when composerEmoji is off, and never even fetches the dataset', async () => {
      const h = mount({ enabled: false })

      h.seed(':smile')
      await h.settle()
      expect(h.press(':').handled).toBe(false)
      expect(h.text()).toBe(':smile')
      expect(h.menuRows()).toBeNull()
      expect(datasetFetches).toBe(0)
    })

    it('is inert, without throwing, when the dataset cannot be loaded', async () => {
      stubFetch({ datasetFails: true })
      vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      const h = mount()
      await warmIndex(h)

      h.seed(':smile')
      expect(h.press(':').handled).toBe(false)
      expect(h.text()).toBe(':smile')
      expect(h.menuRows()).toBeNull()
    })
  })

  describe('the lazy dataset', () => {
    it('is not fetched until a `:` is in play', async () => {
      const h = mount()
      h.seed('no colons here')
      h.press(' ')
      expect(datasetFetches).toBe(0)

      await warmIndex(h)
      expect(datasetFetches).toBe(1)
    })

    it('is fetched exactly once no matter how many colons are typed', async () => {
      const h = mount()
      await warmIndex(h)

      h.seed(':smile')
      h.press(':')
      h.seed(':tada')
      h.press(':')

      expect(datasetFetches).toBe(1)
    })

    it('is fetched from the closing colon as well as from a live query', async () => {
      const h = mount()

      // Too short to be a query, so the trigger has not asked for the dataset.
      h.seed('hello :a')
      await h.settle()
      expect(datasetFetches).toBe(0)

      h.press(':')
      await h.settle()
      expect(datasetFetches).toBe(1)
    })

    it('opens the menu on the query already typed once the dataset lands', async () => {
      const h = mount()
      h.seed('hello :smi')
      expect(h.menuRows()).toBeNull()

      await h.settle()
      expect(h.menuRows()).toEqual(SMI_ROWS.map((entry) => entry.name))
    })
  })

  describe('the menu', () => {
    it('opens on a live query and lists matches by name', async () => {
      const h = mount()
      await warmIndex(h)

      h.seed('hello :smi')
      expect(h.menuRows()).toEqual(SMI_ROWS.map((entry) => entry.name))
      expect(h.activeRow()).toBe(SMI_ROWS[0].name)
    })

    it('draws each row as its character, its name and its shortcode', async () => {
      const h = mount()
      await warmIndex(h)

      h.seed('hello :smi')
      const first = h.menu()!.querySelector('[role="option"]')!
      expect(first.querySelector('.qt-typeahead-option-glyph')!.textContent).toBe(SMI_ROWS[0].char)
      expect(first.querySelector('.qt-typeahead-option-label')!.textContent).toBe(SMI_ROWS[0].name)
      expect(first.querySelector('.qt-typeahead-option-detail')!.textContent).toBe(`:${SMI_ROWS[0].aliases[0]}:`)
    })

    it('says so on the editable while it is open, and stops when it closes', async () => {
      const h = mount()
      await warmIndex(h)

      h.seed('hello :smi')
      const listboxId = EMOJI_PROFILE.ui.listboxId
      expect(h.menu()!.id).toBe(listboxId)
      expect(h.root.getAttribute('aria-controls')).toBe(listboxId)
      expect(h.root.getAttribute('aria-expanded')).toBe('true')
      expect(h.root.getAttribute('aria-activedescendant')).toBe(`${listboxId}-option-0`)

      h.press('ArrowDown')
      expect(h.root.getAttribute('aria-activedescendant')).toBe(`${listboxId}-option-1`)

      h.press('Escape')
      expect(h.root.hasAttribute('aria-controls')).toBe(false)
      expect(h.root.hasAttribute('aria-expanded')).toBe(false)
      expect(h.root.hasAttribute('aria-activedescendant')).toBe(false)
    })

    it('commits the highlighted row on Enter, taking the key from everything else', async () => {
      const h = mount()
      await warmIndex(h)

      const beneath = keysBeneath(h)
      h.seed('hello :smi')
      expect(h.press('Enter').handled).toBe(true)
      expect(beneath).toEqual([])
      expect(h.text()).toBe(`hello ${SMI_ROWS[0].char}`)
      expect(h.menuRows()).toBeNull()
      await h.settle()
      expect(recents()).toEqual([SMI_ROWS[0].char])
    })

    it('commits the highlighted row on Tab', async () => {
      const h = mount()
      await warmIndex(h)

      const beneath = keysBeneath(h)
      h.seed('hello :smi')
      expect(h.press('Tab').handled).toBe(true)
      expect(beneath).toEqual([])
      expect(h.text()).toBe(`hello ${SMI_ROWS[0].char}`)
    })

    it('leaves Shift+Enter a line break', async () => {
      const h = mount()
      await warmIndex(h)

      const beneath = keysBeneath(h)
      h.seed('hello :smi')
      h.press('Enter', { shiftKey: true })
      expect(beneath).toEqual(['Shift+Enter'])
      expect(h.text()).toBe('hello :smi')
    })

    it('reverts a menu pick to the typed text in one undo', async () => {
      const h = mount()
      await warmIndex(h)

      h.seed('hello :smi')
      h.press('Enter')
      h.undo()
      expect(h.text()).toBe('hello :smi')
    })

    it('moves the highlight with the arrows, wrapping, and commits the second row', async () => {
      const h = mount()
      await warmIndex(h)

      h.seed('hello :smi')
      h.press('ArrowUp')
      expect(h.activeRow()).toBe(SMI_ROWS[SMI_ROWS.length - 1].name)
      h.press('ArrowDown')
      h.press('ArrowDown')
      expect(h.activeRow()).toBe(SMI_ROWS[1].name)
      h.press('Enter')

      expect(h.text()).toBe(`hello ${SMI_ROWS[1].char}`)
    })

    it('moves the highlight with Ctrl+N and Ctrl+P', async () => {
      const h = mount()
      await warmIndex(h)

      h.seed('hello :smi')
      expect(h.press('n', { ctrlKey: true }).handled).toBe(true)
      expect(h.activeRow()).toBe(SMI_ROWS[1].name)
      expect(h.press('p', { ctrlKey: true }).handled).toBe(true)
      expect(h.activeRow()).toBe(SMI_ROWS[0].name)
    })

    it('picks with Space only once the highlight has been moved', async () => {
      const h = mount()
      await warmIndex(h)

      h.seed('hello :smi')
      expect(h.press(' ').handled).toBe(false)

      h.press('ArrowDown')
      expect(h.press(' ').handled).toBe(true)
      expect(h.text()).toBe(`hello ${SMI_ROWS[1].char}`)
    })

    it('starts again from the first row when the query changes', async () => {
      const h = mount()
      await warmIndex(h)

      h.seed('hello :sm')
      h.press('ArrowDown')
      h.type('i')
      expect(h.activeRow()).toBe(SMI_ROWS[0].name)
      // The highlight has not been moved for this query, so Space is a space.
      expect(h.press(' ').handled).toBe(false)
    })

    it('picks the row that is pressed, and highlights the row the pointer moves over', async () => {
      const h = mount()
      await warmIndex(h)

      h.seed('hello :smi')
      const rows = h.menu()!.querySelectorAll<HTMLElement>('[role="option"]')
      rows[2].dispatchEvent(new MouseEvent('mousemove', { movementX: 1 }))
      expect(h.activeRow()).toBe(SMI_ROWS[2].name)

      const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
      rows[1].dispatchEvent(press)
      h.flush()
      // The editor keeps its focus and its selection.
      expect(press.defaultPrevented).toBe(true)
      expect(h.text()).toBe(`hello ${SMI_ROWS[1].char}`)
      expect(h.menuRows()).toBeNull()
    })

    it('dismisses on Escape, leaves the typed text alone and stays shut for that trigger', async () => {
      const h = mount()
      await warmIndex(h)

      h.seed('hello :smi')
      const { handled, event } = h.press('Escape')
      expect(handled).toBe(true)
      // A dialog around the editor must not hear it.
      expect(event.defaultPrevented).toBe(true)
      expect(h.menuRows()).toBeNull()
      expect(h.text()).toBe('hello :smi')

      h.type('l')
      expect(h.menuRows()).toBeNull()
      // The closing colon stands down too.
      h.type('e')
      expect(h.press(':').handled).toBe(false)
    })

    it('opens again once the writer has moved off a dismissed trigger', async () => {
      const h = mount()
      await warmIndex(h)

      h.seed('hello :smi')
      h.press('Escape')
      h.type(' :smi')
      expect(h.menuRows()).not.toBeNull()
    })

    it('leaves Enter alone when it is shut: the composer still sends', async () => {
      const h = mount()
      await warmIndex(h)

      const beneath = keysBeneath(h)
      h.seed('hello there')
      expect(h.menuRows()).toBeNull()
      h.press('Enter')
      expect(beneath).toEqual(['Enter'])
    })

    it('with nothing to list, says so and leaves Enter and Tab alone: a typo plus Enter still sends', async () => {
      const h = mount()
      await warmIndex(h)

      const beneath = keysBeneath(h)
      h.seed('hello :zzqx')
      expect(h.menuRows()).toEqual([])
      expect(h.menu()!.querySelector('.qt-typeahead-empty')!.textContent).toBe(EMOJI_PROFILE.ui.emptyLabel)
      expect(h.root.hasAttribute('aria-activedescendant')).toBe(false)
      h.press('Enter')
      h.press('Tab')
      expect(beneath).toEqual(['Enter', 'Tab'])
      // The menu is on screen, so the arrows are still its own.
      expect(h.press('ArrowDown').handled).toBe(true)
      expect(h.press('Escape').handled).toBe(true)
      expect(h.menuRows()).toBeNull()
    })

    it('stays shut on a closed trigger: no jack-in-the-box after `:notanemoji:`', async () => {
      const h = mount()
      await warmIndex(h)

      h.seed('hello :notanemoji:')
      expect(h.menuRows()).toBeNull()
    })

    it('closes when the editor loses focus and comes back with it', async () => {
      const h = mount()
      await warmIndex(h)

      h.seed('hello :smi')
      h.editor.dispatchCommand(BLUR_COMMAND, new FocusEvent('blur'))
      expect(h.menuRows()).toBeNull()
      h.editor.dispatchCommand(FOCUS_COMMAND, new FocusEvent('focus'))
      expect(h.menuRows()).not.toBeNull()
    })

    it('goes with the editor', async () => {
      const h = mount()
      await warmIndex(h)

      h.seed('hello :smi')
      h.destroy()
      harness = undefined
      expect(document.querySelector('.qt-typeahead-menu')).toBeNull()
    })
  })

  describe('with text replacement beneath it', () => {
    it('lets a `:` typed after a replaceable word still fire the replacement', async () => {
      const h = mount({ rules: rule('fn', 'function') })
      await warmIndex(h)

      h.seed('fn')
      h.press(':')

      // No exact shortcode to commit, so the key went on to the replacement.
      expect(h.text()).toBe('function:')
    })

    it('swallows the `:` when it commits, so no replacement also runs', async () => {
      const h = mount({ rules: rule('smile', 'GRIN') })
      await warmIndex(h)

      h.seed(':smile')
      h.press(':')

      expect(h.text()).toBe(SMILE)
    })
  })

  describe('the picker path', () => {
    it('inserts at the cursor with no trailing space and records a recent', async () => {
      const h = mount()
      h.seed('hi ')

      insertCharAtSelection(h.editor, EMOJI_PROFILE, SMILE, h.injector.get(CharRecents))
      h.flush()
      await h.settle()

      expect(h.text()).toBe(`hi ${SMILE}`)
      expect(recents()).toEqual([SMILE])
    })

    it('still works when composerEmoji is off: the flag governs only the `:` trigger', () => {
      const h = mount({ enabled: false })
      h.seed('hi ')

      insertCharAtSelection(h.editor, EMOJI_PROFILE, SMILE, h.injector.get(CharRecents))
      h.flush()

      expect(h.text()).toBe(`hi ${SMILE}`)
    })
  })
})
