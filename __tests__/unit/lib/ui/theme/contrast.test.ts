/** Legible ink over a theme's own colours, by WCAG luminance and contrast. */

import { getContrastingTextColor, getLuminance, getMutedTextColor, getSourceBadge } from '@/lib/ui/theme/contrast'

describe('getLuminance', () => {
  it.each([
    ['#000000', 0],
    ['#ffffff', 1],
    ['#fff', 1],
    ['#ff0000', 0.2126],
    ['#00ff00', 0.7152],
    ['#0000ff', 0.0722],
    ['#f00', 0.2126],
    ['#808080', 0.2159],
    ['#f00f', 0.2126],
    ['#ff000080', 0.2126],
    ['rgb(255, 0, 0)', 0.2126],
    ['rgb(0 255 0 / 0.5)', 0.7152],
    ['rgba(0, 0, 255, 0.2)', 0.0722],
    ['rgb(100% 0% 0%)', 0.2126],
    ['#050505', 0.00152],
    ['hsl(0, 100%, 50%)', 0.2126],
    ['hsl(120deg 100% 50%)', 0.7152],
    ['hsla(240, 100%, 50%, 0.5)', 0.0722],
    ['hsl(0, 0%, 100%)', 1],
    ['hsl(60 100% 50%)', 0.9278],
  ])('measures %s', (color, expected) => {
    expect(getLuminance(color)).toBeCloseTo(expected, 4)
  })

  it('treats a colour it cannot read as mid-grey', () => {
    expect(getLuminance('rebeccapurple')).toBe(0.5)
    expect(getLuminance('#12')).toBe(0.5)
    expect(getLuminance('#nothex')).toBe(0.5)
  })
})

describe('ink over a background', () => {
  it('is dark on light and white on dark', () => {
    expect(getContrastingTextColor('#ffffff')).toBe('#1a1a1a')
    expect(getContrastingTextColor('#101030')).toBe('#ffffff')
  })

  it('gives a mid tone the dark ink, which reads better than white', () => {
    expect(getContrastingTextColor('#8a8a8a')).toBe('#1a1a1a')
  })

  it('has muted inks of the same kind', () => {
    expect(getMutedTextColor('#ffffff')).toBe('#555555')
    expect(getMutedTextColor('#000000')).toBe('#b0b0b0')
  })
})

describe('getSourceBadge', () => {
  it('badges only a bundle', () => {
    expect(getSourceBadge('bundle')).toEqual({ label: 'Bundle' })
    expect(getSourceBadge('default')).toBeNull()
    expect(getSourceBadge()).toBeNull()
  })
})
