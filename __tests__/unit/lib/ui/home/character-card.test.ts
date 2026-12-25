/**
 * @jest-environment jsdom
 */
/**
 * The home page's portrait card without its markup: where it may be seen,
 * where it moves to be seen whole, which progressions it lists and in what
 * order, how it reads focus, and the profile's name on it.
 */

import {
  activeProgressions,
  fitCard,
  isKeyboardFocus,
  profileLabel,
  visibleBounds,
  type Bounds,
} from '@/lib/ui/home/character-card'

const rect = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height }) as DOMRect

const VISIBLE: Bounds = { top: 0, left: 0, right: 1000, bottom: 800 }

describe('fitCard', () => {
  it('leaves a card that is well where it is', () => {
    expect(fitCard(rect(300, 100, 200, 200), rect(300, 320, 200, 100), VISIBLE, 'above')).toBeNull()
  })

  it('shifts a card back inside the right and left edges, 8px clear', () => {
    const anchor = rect(400, 500, 100, 100)
    expect(fitCard(rect(900, 100, 200, 200), anchor, VISIBLE, 'above')).toEqual({ nudge: -108, nudgeY: 0, placement: null })
    expect(fitCard(rect(-30, 100, 200, 200), anchor, VISIBLE, 'above')).toEqual({ nudge: 38, nudgeY: 0, placement: null })
  })

  it('keeps the left edge in sight when the card is wider than the space', () => {
    expect(fitCard(rect(100, 100, 1200, 200), rect(400, 500, 100, 100), VISIBLE, 'above')?.nudge).toBe(-92)
  })

  it('flips below when there is no room above, and above when none below', () => {
    expect(fitCard(rect(300, 0, 200, 300), rect(300, 100, 200, 100), VISIBLE, 'above')).toEqual({
      nudge: 0,
      nudgeY: 0,
      placement: 'below',
    })
    expect(fitCard(rect(300, 0, 200, 300), rect(300, 600, 200, 100), VISIBLE, 'below')).toEqual({
      nudge: 0,
      nudgeY: 0,
      placement: 'above',
    })
  })

  it('takes the roomier side when neither holds it, and slides over the portrait', () => {
    const card = rect(300, 0, 200, 600)
    // 292px above, 392px below: below, 208px short.
    expect(fitCard(card, rect(300, 300, 200, 100), VISIBLE, 'above')).toEqual({
      nudge: 0,
      nudgeY: -208,
      placement: 'below',
    })
    // 392px above, 292px below: above, 208px short.
    expect(fitCard(card, rect(300, 400, 200, 100), VISIBLE, 'below')).toEqual({
      nudge: 0,
      nudgeY: 208,
      placement: 'above',
    })
  })

  it('stays on its own side when that is the roomier, sliding until it shows', () => {
    const card = rect(300, 0, 200, 600)
    expect(fitCard(card, rect(300, 400, 200, 100), VISIBLE, 'above')).toEqual({ nudge: 0, nudgeY: 208, placement: null })
    expect(fitCard(card, rect(300, 300, 200, 100), VISIBLE, 'below')).toEqual({ nudge: 0, nudgeY: -208, placement: null })
  })
})

describe('visibleBounds', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  function box(overflow: string, area: DOMRect, parent: Element): HTMLElement {
    const node = document.createElement('div')
    node.style.overflowX = overflow
    node.style.overflowY = overflow
    node.getBoundingClientRect = () => area
    parent.appendChild(node)
    return node
  }

  const window_ = () => ({ top: 0, left: 0, right: window.innerWidth, bottom: window.innerHeight })

  it('is the window when nothing clips', () => {
    const outer = box('visible', rect(100, 100, 50, 50), document.body)
    const inner = box('visible', rect(0, 0, 1, 1), outer)
    expect(visibleBounds(inner)).toEqual(window_())
  })

  it('narrows by each clipping ancestor, and passes over one with no size', () => {
    const pane = box('auto', rect(40, 50, 600, 500), document.body)
    const hidden = box('hidden', rect(0, 0, 0, 0), pane)
    const split = box('hidden', rect(60, 20, 2000, 300), hidden)
    const card = box('visible', rect(0, 0, 1, 1), split)
    expect(visibleBounds(card)).toEqual({ top: 50, left: 60, right: 640, bottom: 320 })
  })
})

describe('activeProgressions', () => {
  const at = (iso: string) => Date.parse(iso)
  const span = (name: string, start: string, end?: string) => ({
    name,
    startTime: start,
    ...(end ? { endTime: end } : {}),
    timeIncrement: 'day' as const,
    percentageReport: true,
    reportFrequency: 'turn',
    onComplete: 'keep' as const,
    public: true,
  })

  it('lists only what is under way, soonest end first, open-ended last by name', () => {
    const list = activeProgressions(
      {
        later: span('Voyage', '2026-01-01T00:00:00Z', '2026-09-01T00:00:00Z'),
        openB: span('Study', '2026-01-01T00:00:00Z'),
        soon: span('Ferment', '2026-01-01T00:00:00Z', '2026-07-01T00:00:00Z'),
        openA: span('The Apprenticeship', '2026-01-01T00:00:00Z'),
        twin: span('Brew', '2026-01-01T00:00:00Z', '2026-07-01T00:00:00Z'),
        done: span('Done', '2025-01-01T00:00:00Z', '2026-01-01T00:00:00Z'),
        pending: span('Pending', '2027-01-01T00:00:00Z', '2027-02-01T00:00:00Z'),
      },
      at('2026-06-01T00:00:00Z'),
    )
    expect(list.map((entry) => entry.id)).toEqual(['twin', 'soon', 'later', 'openA', 'openB'])
    expect(list[0].progression.name).toBe('Brew')
    expect(list[0].derived.state).toBe('active')
  })

  it('lists nothing for a character with none', () => {
    expect(activeProgressions(undefined as never, 0)).toEqual([])
  })
})

describe('isKeyboardFocus', () => {
  it('asks :focus-visible', () => {
    const matches = jest.fn((_selector: string) => false)
    expect(isKeyboardFocus({ matches } as unknown as Element)).toBe(false)
    expect(matches).toHaveBeenCalledWith(':focus-visible')
    matches.mockReturnValue(true)
    expect(isKeyboardFocus({ matches } as unknown as Element)).toBe(true)
  })

  it('counts every focus where the engine does not know the selector', () => {
    const element = {
      matches: () => {
        throw new SyntaxError('unknown pseudo-class')
      },
    } as unknown as Element
    expect(isKeyboardFocus(element)).toBe(true)
  })
})

describe('profileLabel', () => {
  const label = (name: string, provider = 'GROK', modelName = '') => profileLabel({ name, provider, modelName })

  it('drops a leading provider prefix, in either case', () => {
    expect(label('GROK/grok-9')).toBe('grok-9')
    expect(label('grok/grok-9')).toBe('grok-9')
    expect(label('My grok/fast')).toBe('My grok/fast')
  })

  it('falls back to the model, then to nothing', () => {
    expect(label('', 'GROK', 'grok/grok-9')).toBe('grok-9')
    expect(label('', 'GROK', '')).toBe('')
  })
})
