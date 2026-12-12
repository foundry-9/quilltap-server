/**
 * useNarrowLayout and NarrowLayoutProvider (workspace-navigation spec §5.5):
 * the hook follows the viewport media query, answers false on the server so
 * hydration never mismatches, and the provider keeps `--qt-app-height` on
 * <html> from visualViewport only while narrow.
 */

import { act, render, screen } from '@testing-library/react'
import { renderToString } from 'react-dom/server'
import { NarrowLayoutProvider, useNarrowLayout } from '@/hooks/useNarrowLayout'
import { NARROW_MAX_WIDTH, NARROW_MEDIA_QUERY } from '@/lib/layout/breakpoints'

type Listener = () => void

/** A controllable matchMedia: `set(true)` narrows the window. */
function installMatchMedia(initial: boolean) {
  let matches = initial
  const listeners = new Set<Listener>()
  const queries: string[] = []
  const matchMedia = jest.fn((query: string) => {
    queries.push(query)
    return {
      get matches() {
        return matches
      },
      media: query,
      addEventListener: (_: string, fn: Listener) => listeners.add(fn),
      removeEventListener: (_: string, fn: Listener) => listeners.delete(fn),
    } as unknown as MediaQueryList
  })
  Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: matchMedia })
  return {
    queries,
    listenerCount: () => listeners.size,
    set(next: boolean) {
      matches = next
      for (const fn of [...listeners]) fn()
    },
  }
}

/** A controllable visualViewport. */
function installVisualViewport(height: number) {
  const listeners = new Set<Listener>()
  const viewport = {
    height,
    addEventListener: (_: string, fn: Listener) => listeners.add(fn),
    removeEventListener: (_: string, fn: Listener) => listeners.delete(fn),
  }
  Object.defineProperty(window, 'visualViewport', { configurable: true, writable: true, value: viewport })
  return {
    resize(next: number) {
      viewport.height = next
      for (const fn of [...listeners]) fn()
    },
  }
}

function Probe() {
  return <p>{useNarrowLayout() ? 'narrow' : 'wide'}</p>
}

const appHeight = () => document.documentElement.style.getPropertyValue('--qt-app-height')

describe('useNarrowLayout', () => {
  const originalMatchMedia = window.matchMedia
  const originalViewport = window.visualViewport

  afterEach(() => {
    Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: originalMatchMedia })
    Object.defineProperty(window, 'visualViewport', { configurable: true, writable: true, value: originalViewport })
    document.documentElement.style.removeProperty('--qt-app-height')
  })

  it('asks the one breakpoint', () => {
    const media = installMatchMedia(false)
    render(<Probe />)
    expect(NARROW_MEDIA_QUERY).toBe(`(max-width: ${NARROW_MAX_WIDTH}px)`)
    expect(media.queries).toContain(NARROW_MEDIA_QUERY)
  })

  it('follows the window as it narrows and widens', () => {
    const media = installMatchMedia(false)
    render(<Probe />)
    expect(screen.getByText('wide')).toBeInTheDocument()
    act(() => media.set(true))
    expect(screen.getByText('narrow')).toBeInTheDocument()
    act(() => media.set(false))
    expect(screen.getByText('wide')).toBeInTheDocument()
  })

  it('answers wide on the server, whatever the window', () => {
    installMatchMedia(true)
    expect(renderToString(<Probe />)).toContain('wide')
  })

  it('answers wide where matchMedia is missing', () => {
    Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: undefined })
    render(<Probe />)
    expect(screen.getByText('wide')).toBeInTheDocument()
  })

  it('stops listening on unmount', () => {
    const media = installMatchMedia(false)
    const { unmount } = render(<Probe />)
    expect(media.listenerCount()).toBeGreaterThan(0)
    unmount()
    expect(media.listenerCount()).toBe(0)
  })
})

describe('NarrowLayoutProvider', () => {
  const originalMatchMedia = window.matchMedia
  const originalViewport = window.visualViewport

  afterEach(() => {
    Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: originalMatchMedia })
    Object.defineProperty(window, 'visualViewport', { configurable: true, writable: true, value: originalViewport })
    document.documentElement.style.removeProperty('--qt-app-height')
  })

  it('sets --qt-app-height from the visual viewport while narrow, and follows it', () => {
    installMatchMedia(true)
    const viewport = installVisualViewport(812)
    render(<NarrowLayoutProvider><p>child</p></NarrowLayoutProvider>)
    expect(screen.getByText('child')).toBeInTheDocument()
    expect(appHeight()).toBe('812px')
    // An on-screen keyboard opens.
    act(() => viewport.resize(431.6))
    expect(appHeight()).toBe('432px')
  })

  it('leaves --qt-app-height unset while wide, and removes it on widening', () => {
    const media = installMatchMedia(false)
    installVisualViewport(812)
    render(<NarrowLayoutProvider />)
    expect(appHeight()).toBe('')
    act(() => media.set(true))
    expect(appHeight()).toBe('812px')
    act(() => media.set(false))
    expect(appHeight()).toBe('')
  })

  it('removes --qt-app-height on unmount', () => {
    installMatchMedia(true)
    installVisualViewport(700)
    const { unmount } = render(<NarrowLayoutProvider />)
    expect(appHeight()).toBe('700px')
    unmount()
    expect(appHeight()).toBe('')
  })
})
