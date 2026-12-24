/**
 * @jest-environment jsdom
 */
/**
 * The Help dialog's front tab, remembered for the browser tab: the Guide until
 * told otherwise, and still usable when storage is not.
 */

import { getInitialTab, rememberTab } from '@/lib/help-guide/help-tab'

beforeEach(() => sessionStorage.clear())
afterEach(() => jest.restoreAllMocks())

describe('help tab', () => {
  it('opens on the Guide', () => {
    expect(getInitialTab()).toBe('guide')
  })

  it.each(['ask', 'guide'] as const)('brings back %s', (tab) => {
    rememberTab(tab)
    expect(getInitialTab()).toBe(tab)
    expect(sessionStorage.getItem('quilltap:help-tab')).toBe(tab)
  })

  it('ignores a value it does not know', () => {
    sessionStorage.setItem('quilltap:help-tab', 'settings')
    expect(getInitialTab()).toBe('guide')
  })

  it('carries on when storage refuses', () => {
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied')
    })
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('full')
    })
    expect(getInitialTab()).toBe('guide')
    expect(() => rememberTab('ask')).not.toThrow()
  })
})
