/**
 * The provider badge's data: whether a plugin's icon can be drawn, and how a
 * catalogue row is read.
 */

import { isDrawable, mapProviders } from '@/lib/ui/provider-mark'

describe('isDrawable', () => {
  it('draws a raw svg', () => {
    expect(isDrawable({ svg: '<svg/>' })).toBe(true)
  })

  it('draws a view box with paths, circles or text', () => {
    const viewBox = '0 0 1 1'
    expect(isDrawable({ viewBox, paths: [{ d: 'M0 0' }] })).toBe(true)
    expect(isDrawable({ viewBox, circles: [{ cx: 0, cy: 0, r: 1 }] })).toBe(true)
    expect(isDrawable({ viewBox, text: { content: 'Q' } })).toBe(true)
  })

  it('does not draw nothing', () => {
    expect(isDrawable(null)).toBe(false)
    expect(isDrawable(undefined)).toBe(false)
    expect(isDrawable({})).toBe(false)
    expect(isDrawable({ viewBox: '0 0 1 1', paths: [], circles: [] })).toBe(false)
    expect(isDrawable({ paths: [{ d: 'M0 0' }] })).toBe(false)
  })
})

describe('mapProviders', () => {
  it('reads a full row', () => {
    const row = {
      id: 'x',
      name: 'X',
      displayName: 'Ex',
      abbreviation: 'EX',
      icon: { svg: '<svg/>' },
      type: 'image',
      legacyNames: ['OLD_X'],
    }
    expect(mapProviders([row])).toEqual([row])
  })

  it('fills in what a row leaves out', () => {
    expect(mapProviders([{ id: 'x', name: 'X', legacyNames: 'nope' }])).toEqual([
      { id: 'x', name: 'X', displayName: 'X', abbreviation: '', icon: null, type: 'llm', legacyNames: [] },
    ])
  })
})
