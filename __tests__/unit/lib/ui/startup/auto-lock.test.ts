/**
 * @jest-environment jsdom
 */

/**
 * What the auto-lock keeps in the browser: the address to return to, per tab,
 * and the latest activity the tabs share.
 */

import {
  AUTOLOCK_ACTIVITY_STORAGE_KEY,
  AUTOLOCK_RETURN_KEY,
  clearAutoLockReturn,
  readAutoLockReturn,
  readSharedActivity,
  saveAutoLockReturn,
  writeSharedActivity,
} from '@/lib/ui/startup/auto-lock'

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
})

afterEach(() => jest.restoreAllMocks())

const channelOf = (postMessage: jest.Mock) => ({ postMessage }) as unknown as BroadcastChannel
const stored = () => localStorage.getItem(AUTOLOCK_ACTIVITY_STORAGE_KEY)

describe('the return address', () => {
  it('is kept for this tab until cleared', () => {
    expect(readAutoLockReturn()).toBeNull()
    saveAutoLockReturn('/salon/abc?x=1')
    expect(sessionStorage.getItem(AUTOLOCK_RETURN_KEY)).toBe('/salon/abc?x=1')
    expect(localStorage.getItem(AUTOLOCK_RETURN_KEY)).toBeNull()
    expect(readAutoLockReturn()).toBe('/salon/abc?x=1')
    clearAutoLockReturn()
    expect(readAutoLockReturn()).toBeNull()
  })
})

describe('shared activity', () => {
  it('reads what another tab recorded, or zero', () => {
    expect(readSharedActivity()).toBe(0)
    localStorage.setItem(AUTOLOCK_ACTIVITY_STORAGE_KEY, '4500')
    expect(readSharedActivity()).toBe(4500)
    localStorage.setItem(AUTOLOCK_ACTIVITY_STORAGE_KEY, 'soon')
    expect(readSharedActivity()).toBe(0)
  })

  it('records and tells the other tabs', () => {
    const post = jest.fn()
    writeSharedActivity(1000, channelOf(post))
    expect(stored()).toBe('1000')
    expect(post).toHaveBeenCalledWith({ type: 'activity', at: 1000 })
  })

  it('never turns the shared clock back', () => {
    writeSharedActivity(5000, null)
    writeSharedActivity(1000, null)
    expect(stored()).toBe('5000')
    writeSharedActivity(6000, null)
    expect(stored()).toBe('6000')
  })

  it('still broadcasts when storage is unavailable', () => {
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('private')
    })
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota')
    })
    const post = jest.fn()
    expect(readSharedActivity()).toBe(0)
    expect(() => writeSharedActivity(10, channelOf(post))).not.toThrow()
    expect(post).toHaveBeenCalledWith({ type: 'activity', at: 10 })
  })

  it('still stores when the channel is closed', () => {
    const post = jest.fn(() => {
      throw new Error('closed')
    })
    expect(() => writeSharedActivity(20, channelOf(post))).not.toThrow()
    expect(stored()).toBe('20')
  })
})
