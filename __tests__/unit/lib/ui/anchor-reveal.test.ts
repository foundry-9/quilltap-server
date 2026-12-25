/**
 * Asking a section to open: the window event and the anchor it carries, and
 * silence where there is no window.
 */

import { REVEAL_EVENT, revealAnchor } from '@/lib/ui/anchor-reveal'

describe('revealAnchor', () => {
  const scope = globalThis as { window?: unknown }
  const original = scope.window

  afterEach(() => {
    scope.window = original
  })

  it('sends the anchor on the window to whoever listens', () => {
    const target = new EventTarget()
    const heard = jest.fn()
    target.addEventListener(REVEAL_EVENT, (e) => heard(e.type, (e as CustomEvent<string>).detail))
    scope.window = target

    revealAnchor('physical-description')

    expect(heard).toHaveBeenCalledWith('qt:reveal-anchor', 'physical-description')
  })

  it('does nothing without a window', () => {
    scope.window = undefined
    expect(() => revealAnchor('metadata')).not.toThrow()
  })
})
