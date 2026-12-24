/**
 * @jest-environment jsdom
 */

/**
 * The home page's wall of portraits: how many stand abreast, how many are
 * shown, and which row is last.
 */

import { measureWallColumns, wallLayout } from '@/lib/ui/home/character-wall'

describe('measureWallColumns', () => {
  function wall(width: number, tracks?: string) {
    const element = document.createElement('div')
    Object.defineProperty(element, 'clientWidth', { value: width })
    if (tracks !== undefined) {
      const grid = document.createElement('div')
      grid.className = 'qt-characters-grid'
      element.appendChild(grid)
      jest.spyOn(window, 'getComputedStyle').mockReturnValue({ gridTemplateColumns: tracks } as CSSStyleDeclaration)
    }
    return element
  }

  afterEach(() => jest.restoreAllMocks())

  it('counts the grid’s resolved tracks over the width', () => {
    expect(measureWallColumns(wall(2000, '96px 96px 96px 96px'))).toBe(4)
  })

  it('works from the width when the grid resolves no tracks', () => {
    // 96px tiles with 8px between: five fit in 512px, four in 511px.
    expect(measureWallColumns(wall(512, 'none'))).toBe(5)
    expect(measureWallColumns(wall(511, 'none'))).toBe(4)
  })

  it('works from the width when there is no grid', () => {
    expect(measureWallColumns(wall(824))).toBe(8)
  })

  it('never goes below two abreast', () => {
    expect(measureWallColumns(wall(50))).toBe(2)
    expect(measureWallColumns(wall(500, '96px'))).toBe(2)
  })

  it('answers nothing for a wall that is not laid out', () => {
    expect(measureWallColumns(wall(0))).toBeNull()
  })

  it('trusts tracks even where the width reads zero', () => {
    expect(measureWallColumns(wall(0, '96px 96px 96px'))).toBe(3)
  })
})

describe('wallLayout', () => {
  it('shows everyone who fits in two rows', () => {
    expect(wallLayout(6, 12, 0)).toEqual({ shownCount: 12, overflowing: false, lastRow: 1 })
  })

  it('gives the last place to the "everyone" tile when there are more', () => {
    expect(wallLayout(6, 13, 0)).toEqual({ shownCount: 11, overflowing: true, lastRow: 1 })
  })

  it('keeps the "everyone" tile when only unsent characters remain', () => {
    expect(wallLayout(6, 3, 4)).toEqual({ shownCount: 3, overflowing: true, lastRow: 0 })
  })

  it('starts a new last row for the "everyone" tile', () => {
    expect(wallLayout(6, 6, 1)).toEqual({ shownCount: 6, overflowing: true, lastRow: 1 })
  })

  it('allows a third row on a narrow wall', () => {
    expect(wallLayout(3, 9, 0)).toEqual({ shownCount: 9, overflowing: false, lastRow: 2 })
    expect(wallLayout(3, 10, 0)).toEqual({ shownCount: 8, overflowing: true, lastRow: 2 })
    expect(wallLayout(4, 9, 0)).toEqual({ shownCount: 7, overflowing: true, lastRow: 1 })
  })

  it('shows at least one portrait', () => {
    expect(wallLayout(0, 5, 0).shownCount).toBe(1)
  })
})
