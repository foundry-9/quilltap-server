/**
 * What a page asks of the dynamic backgrounds: the window's orientation, the
 * settings with their defaults, and the address.
 */

import { currentOrientation, dynamicBackgroundUrl, selectDynamicBackgrounds } from '@/lib/ui/dynamic-background'

describe('currentOrientation', () => {
  const holder = globalThis as unknown as { window?: unknown }
  const realWindow = holder.window

  afterEach(() => {
    holder.window = realWindow
  })

  it.each([
    [1200, 800, 'landscape'],
    [800, 800, 'landscape'],
    [799, 800, 'portrait'],
  ])('reads a %i by %i window as %s', (innerWidth, innerHeight, orientation) => {
    holder.window = { innerWidth, innerHeight }
    expect(currentOrientation()).toBe(orientation)
  })

  it('assumes landscape with no window', () => {
    delete holder.window
    expect(currentOrientation()).toBe('landscape')
  })
})

describe('selectDynamicBackgrounds', () => {
  it('is off, moderated, at the default pace when the row says nothing', () => {
    const settings = selectDynamicBackgrounds({})
    expect(settings.enabled).toBe(false)
    expect(settings.allowUncensored).toBe(false)
    expect(settings.refreshMinutes).toBeGreaterThan(0)
  })

  it('takes what the row says over the defaults', () => {
    expect(selectDynamicBackgrounds({ dynamicBackgrounds: { enabled: true, refreshMinutes: 17 } })).toEqual({
      enabled: true,
      allowUncensored: false,
      refreshMinutes: 17,
    })
  })
})

describe('dynamicBackgroundUrl', () => {
  const base = '/api/v1/system/dynamic-backgrounds'

  it('asks for the home collage without an id', () => {
    expect(dynamicBackgroundUrl('home', 'stray', 'portrait')).toBe(`${base}?scope=home&orientation=portrait`)
  })

  it.each(['project', 'character'] as const)('names the %s', (scope) => {
    expect(dynamicBackgroundUrl(scope, 'abc 1', 'landscape')).toBe(`${base}?scope=${scope}&orientation=landscape&id=abc+1`)
  })

  it('sends no id it does not have', () => {
    expect(dynamicBackgroundUrl('project', undefined, 'landscape')).toBe(`${base}?scope=project&orientation=landscape`)
  })
})
