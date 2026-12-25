/**
 * The toast list's rules: a lifetime per type (errors stay), holds while the
 * pointer or focus is in the region, twins restart, stable ids replace, at most
 * three show, and the region lets go once it empties.
 */

import {
  createToastStore,
  toastIdFor,
  typedToastOptions,
  type ToastStore,
} from '@/lib/ui/toast-store'

let store: ToastStore
let changed: jest.Mock

beforeEach(() => {
  jest.useFakeTimers()
  changed = jest.fn()
  store = createToastStore(changed)
})
afterEach(() => jest.useRealTimers())

const texts = () => store.list().map((t) => t.message)
const advance = (ms: number) => jest.advanceTimersByTime(ms)

describe('lifetimes', () => {
  it.each([
    ['success' as const, 4000],
    ['info' as const, 5000],
    ['warning' as const, 8000],
  ])('%s goes after %ims', (type, ms) => {
    store.show('x', { type })
    advance(ms - 1)
    expect(texts()).toEqual(['x'])
    changed.mockClear()
    advance(1)
    expect(texts()).toEqual([])
    expect(changed).toHaveBeenCalledTimes(1)
  })

  it('takes a toast of no type for information', () => {
    store.show('x')
    expect(store.list()[0].type).toBe('info')
    advance(5000)
    expect(texts()).toEqual([])
  })

  it('keeps an error until dismissed', () => {
    const id = store.show('broke', { type: 'error' })
    advance(10 * 60 * 1000)
    expect(texts()).toEqual(['broke'])
    store.dismiss(id)
    expect(texts()).toEqual([])
  })

  it('lets a named duration win', () => {
    store.show('brief', { type: 'error', duration: 2000 })
    store.show('lingering', { type: 'success', duration: 'sticky' })
    advance(2000)
    expect(texts()).toEqual(['lingering'])
    advance(100000)
    expect(texts()).toEqual(['lingering'])
  })

  it('ignores an unknown id', () => {
    store.show('x')
    changed.mockClear()
    store.dismiss('nobody')
    expect(texts()).toEqual(['x'])
    expect(changed).not.toHaveBeenCalled()
  })
})

describe('holding the region', () => {
  it.each(['hovered' as const, 'focused' as const])('stops while %s and resumes with the time left', (how) => {
    store.show('x', { type: 'success' })
    advance(3000)
    store.setHeld({ [how]: true })
    advance(10000)
    expect(texts()).toEqual(['x'])
    store.setHeld({ [how]: false })
    advance(999)
    expect(texts()).toEqual(['x'])
    advance(1)
    expect(texts()).toEqual([])
  })

  it('stays held until both pointer and focus let go', () => {
    store.show('x', { type: 'success' })
    store.setHeld({ hovered: true })
    store.setHeld({ focused: true })
    store.setHeld({ hovered: false })
    advance(10000)
    expect(texts()).toEqual(['x'])
    store.setHeld({ focused: false })
    advance(4000)
    expect(texts()).toEqual([])
  })

  it.each([
    ['hovered' as const, 'focused' as const],
    ['focused' as const, 'hovered' as const],
  ])('keeps the %s hold through a change in what is %s', (held, other) => {
    store.show('x', { type: 'success' })
    store.setHeld({ [held]: true })
    store.setHeld({ [other]: false })
    advance(10000)
    expect(texts()).toEqual(['x'])
  })

  it('does not start the clock of a toast shown while held', () => {
    store.setHeld({ hovered: true })
    store.show('x', { type: 'success' })
    advance(10000)
    expect(texts()).toEqual(['x'])
    store.setHeld({ hovered: false })
    advance(4000)
    expect(texts()).toEqual([])
  })

  it('lets go when the last toast is removed from under the pointer', () => {
    const id = store.show('x', { type: 'error' })
    store.setHeld({ hovered: true, focused: true })
    store.dismiss(id)
    store.show('y', { type: 'success' })
    advance(4000)
    expect(texts()).toEqual([])
  })

  it('stays held while another toast remains', () => {
    const id = store.show('x', { type: 'error' })
    store.show('y', { type: 'success' })
    store.setHeld({ hovered: true })
    store.dismiss(id)
    store.show('z', { type: 'success' })
    advance(10000)
    expect(texts()).toEqual(['y', 'z'])
  })
})

describe('twins', () => {
  it('restarts the one showing, on a new list, and says so', () => {
    const first = store.show('Copied', { type: 'success' })
    const listBefore = store.list()
    advance(3000)
    changed.mockClear()
    expect(store.show('Copied', { type: 'success' })).toBe(first)
    expect(changed).toHaveBeenCalledTimes(1)
    expect(store.list()).not.toBe(listBefore)
    expect(texts()).toEqual(['Copied'])
    advance(3999)
    expect(texts()).toEqual(['Copied'])
    advance(1)
    expect(texts()).toEqual([])
  })

  it('takes the new duration and the new action, keeping an old action otherwise', () => {
    const retry = { label: 'Retry', onClick: jest.fn() }
    const open = { label: 'Open', onClick: jest.fn() }
    store.show('x', { type: 'success', action: retry })
    store.show('x', { type: 'success', duration: 'sticky' })
    expect(store.list()[0].action).toBe(retry)
    advance(100000)
    expect(texts()).toEqual(['x'])
    store.show('x', { type: 'success', duration: 1000, action: open })
    expect(store.list()[0].action).toBe(open)
    advance(1000)
    expect(texts()).toEqual([])
  })

  it('does not merge the same text across types', () => {
    store.show('Done', { type: 'success' })
    store.show('Done', { type: 'error' })
    expect(texts()).toEqual(['Done', 'Done'])
  })
})

describe('stable ids (#651)', () => {
  it('names an action and what it acted on', () => {
    expect(toastIdFor('wardrobe-preview', 'c1', null, undefined)).toBe('action:wardrobe-preview:c1:-:-')
  })

  it('replaces its own earlier toast, whatever the text or type, at the newest place', () => {
    const id = toastIdFor('upload', 'f1')
    store.show('Upload is slow', { type: 'warning', id })
    store.show('Another failed', { type: 'error' })
    expect(store.show('Upload failed', { type: 'error', id })).toBe(id)
    expect(texts()).toEqual(['Another failed', 'Upload failed'])
    advance(100000)
    expect(texts()).toEqual(['Another failed', 'Upload failed'])
    store.dismiss(id)
    expect(texts()).toEqual(['Another failed'])
  })

  it('folds in a plain twin of its own type only', () => {
    store.show('Upload failed', { type: 'error' })
    store.show('Upload failed', { type: 'info' })
    store.show('Upload failed', { type: 'error', id: 'a' })
    expect(store.list().map((t) => [t.type, t.id === 'a'])).toEqual([
      ['info', false],
      ['error', true],
    ])
  })

  it('leaves another action’s toast of the same words alone', () => {
    store.show('Failed', { type: 'error', id: 'a' })
    store.show('Failed', { type: 'error', id: 'b' })
    expect(store.list().map((t) => t.id)).toEqual(['a', 'b'])
  })

  it('does not let a replaced timed toast’s clock remove the new one', () => {
    store.show('one', { type: 'success', id: 'a' })
    advance(3000)
    store.show('two', { type: 'success', id: 'a' })
    advance(3999)
    expect(texts()).toEqual(['two'])
  })
})

describe('the cap', () => {
  it('drops the oldest timed toast first', () => {
    store.show('error one', { type: 'error' })
    store.show('success one', { type: 'success' })
    store.show('error two', { type: 'error' })
    store.show('success two', { type: 'success' })
    expect(texts()).toEqual(['error one', 'error two', 'success two'])
    store.show('error three', { type: 'error' })
    expect(texts()).toEqual(['error one', 'error two', 'error three'])
  })

  it('holds though the pointer rests on the stack: the oldest still leaves (#849)', () => {
    store.show('one', { type: 'success' })
    store.setHeld({ hovered: true })
    for (const text of ['two', 'three', 'four']) store.show(text, { type: 'success' })
    expect(texts()).toEqual(['two', 'three', 'four'])
  })

  it('drops the oldest when all are sticky', () => {
    for (const n of [1, 2, 3, 4]) store.show(`sticky ${n}`, { type: 'error' })
    expect(texts()).toEqual(['sticky 2', 'sticky 3', 'sticky 4'])
  })
})

describe('typedToastOptions', () => {
  it('reads a bare number as a duration', () => {
    expect(typedToastOptions('success', 6000)).toEqual({ type: 'success', duration: 6000 })
  })

  it('keeps the options, under the helper’s own type', () => {
    expect(typedToastOptions('error', { id: 'a', type: 'info' } as never)).toEqual({ id: 'a', type: 'error' })
    expect(typedToastOptions('info')).toEqual({ type: 'info' })
  })
})
