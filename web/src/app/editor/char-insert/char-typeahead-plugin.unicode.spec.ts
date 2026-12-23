import { COMMAND_PRIORITY_HIGH, KEY_ENTER_COMMAND, KEY_TAB_COMMAND } from 'lexical'

import { UNICODE_PROFILE } from '@/lib/char-insert/profiles/unicode'
import { buildIndex, findByAlias } from '@/lib/char-insert/search'
import { registerTextReplacement } from '@/lib/editor/lexical/plugins/text-replacement'
import { compileRules, type CompiledRules } from '@/lib/text-replacement/rules'

import datasetPayload from '../../../../../public/unicode/unicode-index.v1.json'
import { clearBody } from '../../testing/dom'
import { jsonResponse } from '../../testing/query-harness'
import { CharRecents } from '../../ui/char-recents'
import type { EditorPlugin } from '../lexical-mount'
import { mountTypeaheadEditor, type TypeaheadHarness } from '../typeahead/spec-harness'
import { charTypeaheadPlugin } from './char-typeahead-plugin'
import { insertCharAtSelection } from './insert-char'

/**
 * The Unicode profile of the character typeahead: the same adapter and engine
 * as emoji, a second dataset, so the two suites differ only where the profiles
 * do. The trailing-space commit, the math bail, alias case, code points, and
 * the rule that the space bar never fetches the dataset. The cases are React's
 * (`CharTypeaheadPlugin.unicode.test.tsx`), then this port's own: the menu.
 */

const index = buildIndex(datasetPayload)
/** Found by lookup, so no invisible code point is transcribed into a spec. */
const ARROW = findByAlias(index, 'to', { caseSensitive: true })!.char
const PHI_LOWER = findByAlias(index, 'phi', { caseSensitive: true })!.char
const PHI_UPPER = findByAlias(index, 'Phi', { caseSensitive: true })!.char
const DEGREE = findByAlias(index, 'degree', { caseSensitive: true })!.char

const NO_RULES = compileRules([])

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

describe('charTypeaheadPlugin, the Unicode profile', () => {
  let harness: TypeaheadHarness | undefined
  let datasetFetches = 0

  function stubFetch({ datasetFails = false } = {}) {
    datasetFetches = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (!String(input).includes('unicode-index.v1.json')) return jsonResponse({}, 404)
        datasetFetches += 1
        return datasetFails ? jsonResponse({ error: 'nope' }, 500) : jsonResponse(datasetPayload)
      }),
    )
  }

  beforeEach(() => {
    UNICODE_PROFILE.loader.resetForTests()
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
      charTypeaheadPlugin({ profile: UNICODE_PROFILE, enabled: () => enabled, injector }),
      textReplacement,
    ])
    return harness
  }

  /**
   * Warm the lazy dataset the way the app does. The `\` typeahead fetches from
   * the trigger path, never from the space bar, so drive it with a typed query.
   */
  async function warmIndex(h: TypeaheadHarness) {
    h.seed('warm \\ab')
    await h.settle()
  }

  describe('the trailing-space commit', () => {
    it('commits an exact alias and keeps the space the writer typed', async () => {
      const h = mount()
      await warmIndex(h)

      h.seed('go \\to')
      expect(h.press(' ').handled).toBe(true)
      expect(h.text()).toBe(`go ${ARROW} `)
    })

    it('leaves the caret after the space', async () => {
      const h = mount()
      await warmIndex(h)

      h.seed('\\to')
      h.press(' ')

      expect(h.text()).toBe(`${ARROW} `)
      expect(h.caretOffset()).toBe(`${ARROW} `.length)
    })

    it('respects alias case: \\phi is φ and \\Phi is Φ', async () => {
      const h = mount()
      await warmIndex(h)

      h.seed('\\phi')
      h.press(' ')
      expect(h.text()).toBe(`${PHI_LOWER} `)

      h.seed('\\Phi')
      h.press(' ')
      expect(h.text()).toBe(`${PHI_UPPER} `)

      expect(PHI_LOWER).not.toBe(PHI_UPPER)
    })

    it('commits a code point with no table lookup', async () => {
      const h = mount()
      await warmIndex(h)

      h.seed('\\u{1D538}')
      h.press(' ')

      expect(h.text()).toBe('\u{1D538} ')
    })

    it('lets an unknown alias through as literal text', async () => {
      const h = mount()
      await warmIndex(h)

      h.seed('hello \\notacommand')
      expect(h.press(' ').handled).toBe(false)
      expect(h.text()).toBe('hello \\notacommand')
    })

    it('records the pick in the Unicode recents, not the emoji ones', async () => {
      const h = mount()
      await warmIndex(h)

      h.seed('\\to')
      h.press(' ')
      await h.settle()

      expect(JSON.parse(window.localStorage.getItem(UNICODE_PROFILE.recentsStorageKey)!)).toEqual([ARROW])
      expect(window.localStorage.getItem('quilltap.emoji.recents.v1')).toBeNull()
    })

    it('reverts to the literal typed text in one undo', async () => {
      const h = mount()
      await warmIndex(h)

      h.seed('go \\to')
      h.press(' ')
      expect(h.text()).toBe(`go ${ARROW} `)

      h.undo()
      expect(h.text()).toBe('go \\to')
    })

    it('stands down for a trigger the writer pressed Escape on', async () => {
      const h = mount()
      await warmIndex(h)

      h.seed('30 \\degree')
      expect(h.menuRows()).not.toBeNull()
      h.press('Escape')

      expect(h.press(' ').handled).toBe(false)
      expect(h.text()).toBe('30 \\degree')

      // Once the writer has moved off it, it commits as ever.
      h.seed('elsewhere')
      h.seed('30 \\degree')
      expect(h.press(' ').handled).toBe(true)
      expect(h.text()).toBe(`30 ${DEGREE} `)
    })
  })

  describe('triggers that must never fire', () => {
    const cases: [string, string][] = [
      ['a markdown escape', 'literal \\*'],
      ['an escaped underscore', 'literal \\_'],
      ['an escaped bracket', 'literal \\['],
      ['a Windows path', 'open C:\\User'],
      ['a lone backslash', 'a \\'],
    ]
    for (const [label, text] of cases) {
      it(`does not commit on ${label}`, async () => {
        const h = mount()
        await warmIndex(h)

        h.seed(text)
        expect(h.press(' ').handled).toBe(false)
        expect(h.text()).toBe(text)
      })
    }

    it('does not commit on a doubled (escaped) backslash', async () => {
      const h = mount()
      await warmIndex(h)

      h.seed('literal \\\\to')
      expect(h.press(' ').handled).toBe(false)
      expect(h.text()).toBe('literal \\\\to')
    })
  })

  describe('a backslash glued to the text before it', () => {
    it('commits against a word', async () => {
      const h = mount()
      await warmIndex(h)

      h.seed('x\\to')
      h.press(' ')

      expect(h.text()).toBe(`x${ARROW} `)
    })

    it('commits across a run boundary, the same rule as within one', async () => {
      const h = mount()
      await warmIndex(h)

      // The anchor text node starts at `\`; `bold` precedes it in another run.
      h.seedAfterBoldRun('bold', '\\to')
      h.press(' ')

      expect(h.text()).toBe(`bold${ARROW} `)
    })

    it('does not commit when the run before it ends in a backslash', async () => {
      const h = mount()
      await warmIndex(h)

      h.seedAfterBoldRun('bold\\', '\\to')
      expect(h.press(' ').handled).toBe(false)
      expect(h.text()).toBe('bold\\\\to')
    })
  })

  /** The hazard the spec singles out: a `\` typeahead that eats people's LaTeX. */
  describe('the math bail', () => {
    const cases: [string, string][] = [
      ['display math', '$$\\to'],
      ['single-dollar math', '$\\to'],
      ['a backslash-paren span', '\\(\\to'],
      ['a backslash-bracket span', '\\[\\to'],
    ]
    for (const [label, text] of cases) {
      it(`leaves ${label} alone`, async () => {
        const h = mount()
        await warmIndex(h)

        h.seed(text)
        expect(h.menuRows()).toBeNull()
        expect(h.press(' ').handled).toBe(false)
        expect(h.text()).toBe(text)
      })
    }

    it('still fires after a currency amount, which is not math', async () => {
      const h = mount()
      await warmIndex(h)

      h.seed('costs $5 and \\to')
      expect(h.press(' ').handled).toBe(true)
      expect(h.text()).toBe(`costs $5 and ${ARROW} `)
    })

    it('still fires after a closed formula', async () => {
      const h = mount()
      await warmIndex(h)

      h.seed('$$x$$ and \\to')
      h.press(' ')

      expect(h.text()).toBe(`$$x$$ and ${ARROW} `)
    })
  })

  describe('bail conditions', () => {
    it('does nothing inside a fenced code block', async () => {
      const h = mount()
      await warmIndex(h)

      h.seedCodeBlock('const x = \\to')
      expect(h.menuRows()).toBeNull()
      expect(h.press(' ').handled).toBe(false)
      expect(h.text()).toBe('const x = \\to')
    })

    it('does nothing inside an inline code run', async () => {
      const h = mount()
      await warmIndex(h)

      h.seedInlineCode('\\to')
      expect(h.menuRows()).toBeNull()
      expect(h.press(' ').handled).toBe(false)
      expect(h.text()).toBe('\\to')
    })

    it('does nothing while an IME composition is active', async () => {
      const h = mount()
      await warmIndex(h)

      h.seed('\\to')
      h.setComposing(true)

      expect(h.press(' ').handled).toBe(false)
      expect(h.text()).toBe('\\to')
    })

    it('is inert when composerUnicode is off, and never even fetches the dataset', async () => {
      const h = mount({ enabled: false })

      h.seed('\\to')
      await h.settle()
      expect(h.press(' ').handled).toBe(false)
      expect(h.text()).toBe('\\to')
      expect(h.menuRows()).toBeNull()
      expect(datasetFetches).toBe(0)
    })

    it('is inert, without throwing, when the dataset cannot be loaded', async () => {
      stubFetch({ datasetFails: true })
      vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      const h = mount()
      await warmIndex(h)

      h.seed('\\to')
      expect(h.press(' ').handled).toBe(false)
      expect(h.text()).toBe('\\to')
      expect(h.menuRows()).toBeNull()
    })
  })

  describe('the lazy dataset', () => {
    // The space bar is the commit key, and the most-pressed key there is.
    // Fetching from it would mean every instance downloads the dataset the
    // moment anyone types a sentence.
    it('is never fetched from the space bar', async () => {
      const h = mount()

      h.seed('no backslashes here')
      h.press(' ')
      h.press(' ')
      await h.settle()

      expect(datasetFetches).toBe(0)
    })

    it('is fetched once a `\\` query is in play, and only once', async () => {
      const h = mount()
      await warmIndex(h)
      expect(datasetFetches).toBe(1)

      h.seed('\\to')
      h.press(' ')
      h.seed('\\phi')
      h.press(' ')

      expect(datasetFetches).toBe(1)
    })
  })

  describe('the menu', () => {
    it('puts a code-point query first, ahead of the name matches', async () => {
      const h = mount()
      await warmIndex(h)

      h.seed('\\u2192')
      expect(h.menuRows()![0]).toBe('rightwards arrow')
      expect(h.menu()!.querySelector('.qt-typeahead-option-glyph')!.textContent).toBe(ARROW)
    })

    it('shows an alias as it is typed', async () => {
      const h = mount()
      await warmIndex(h)

      h.seed('\\rightarro')
      expect(h.menu()!.querySelector('.qt-typeahead-option-detail')!.textContent).toMatch(/^\\/)
    })

    it('commits the highlighted row on Enter with no trailing space', async () => {
      const h = mount()
      await warmIndex(h)

      const beneath = keysBeneath(h)
      h.seed('go \\u2192')
      expect(h.press('Enter').handled).toBe(true)
      expect(beneath).toEqual([])
      // The menu took no keystroke of the writer's, so it adds no space.
      expect(h.text()).toBe(`go ${ARROW}`)
    })

    it('with nothing to list, leaves Enter and Tab alone', async () => {
      const h = mount()
      await warmIndex(h)

      const beneath = keysBeneath(h)
      h.seed('\\zzqxw')
      expect(h.menuRows()).toEqual([])
      expect(h.menu()!.querySelector('.qt-typeahead-empty')!.textContent).toBe(UNICODE_PROFILE.ui.emptyLabel)
      h.press('Enter')
      h.press('Tab')
      expect(beneath).toEqual(['Enter', 'Tab'])
      expect(h.press('Escape').handled).toBe(true)
      expect(h.menuRows()).toBeNull()
    })

    it('never opens inside a math span', async () => {
      const h = mount()
      await warmIndex(h)

      h.seed('$$\\phi')
      expect(h.menuRows()).toBeNull()
    })
  })

  describe('with text replacement beneath it', () => {
    it('lets a space typed after a replaceable word still fire the replacement', async () => {
      const h = mount({
        rules: compileRules([
          { id: 'r1', fromText: 'fn', toText: 'function', enabled: true, caseSensitive: false, sortOrder: 0, createdAt: '', updatedAt: '' },
        ]),
      })
      await warmIndex(h)

      h.seed('fn')
      h.press(' ')

      // No `\` trigger to commit, so the key went on to the replacement.
      expect(h.text()).toBe('function ')
    })
  })

  describe('the picker path', () => {
    it('inserts at the cursor with no trailing space and records a recent', async () => {
      const h = mount()
      h.seed('hi ')

      insertCharAtSelection(h.editor, UNICODE_PROFILE, ARROW, h.injector.get(CharRecents))
      h.flush()
      await h.settle()

      expect(h.text()).toBe(`hi ${ARROW}`)
      expect(JSON.parse(window.localStorage.getItem(UNICODE_PROFILE.recentsStorageKey)!)).toEqual([ARROW])
    })

    it('still works when composerUnicode is off: the flag governs only the `\\` trigger', () => {
      const h = mount({ enabled: false })
      h.seed('hi ')

      insertCharAtSelection(h.editor, UNICODE_PROFILE, ARROW, h.injector.get(CharRecents))
      h.flush()

      expect(h.text()).toBe(`hi ${ARROW}`)
    })
  })
})
