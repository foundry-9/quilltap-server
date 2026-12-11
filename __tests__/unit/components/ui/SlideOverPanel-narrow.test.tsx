/**
 * SlideOverPanel on a narrow viewport (workspace-navigation spec §5.5, "Side
 * panels"): below 640 pixels it takes the full width, whatever width the
 * caller asks for (the LLM Inspector asks for a fixed one); wider, the
 * caller's width stands.
 */

import { SlideOverPanel } from '@/components/ui/SlideOverPanel'
import { NARROW_MEDIA_QUERY } from '@/lib/layout/breakpoints'

import { render, screen } from '@testing-library/react'

function installViewport(narrow: boolean) {
  const matchMedia = jest.fn((query: string) => ({
    matches: query === NARROW_MEDIA_QUERY ? narrow : false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }) as unknown as MediaQueryList)
  Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: matchMedia })
}

describe('SlideOverPanel width', () => {
  const originalMatchMedia = window.matchMedia

  afterEach(() => {
    Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: originalMatchMedia })
  })

  it.each([
    ['a narrow viewport', true, '100%'],
    ['a wide viewport', false, '720px'],
  ])('on %s it is %s wide', (_label, narrow, width) => {
    installViewport(narrow)
    render(
      <SlideOverPanel isOpen onClose={jest.fn()} title="Inspector" width="720px">
        <p>Inside</p>
      </SlideOverPanel>,
    )

    expect(screen.getByRole('dialog', { name: 'Inspector' }).style.width).toBe(width)
  })
})
