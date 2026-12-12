/**
 * Toasts (S13.P4): every toast used to vanish after three seconds, errors
 * included, with no close button and no way to act on it. Each type now has
 * its own lifetime (errors stay until dismissed), an explicit duration still
 * wins, the timer holds while the pointer or focus is in the region, a repeat
 * merges into the one showing, at most five show, and a toast may carry one
 * action that runs and then dismisses it.
 */

import { act } from 'react'
import { fireEvent } from '@testing-library/react'
import {
  DEFAULT_TOAST_DURATIONS,
  MAX_VISIBLE_TOASTS,
  dismissToast,
  showErrorToast,
  showInfoToast,
  showSuccessToast,
  showToast,
  showWarningToast,
  toastIdFor,
} from '@/lib/toast'

const shown: string[] = []

/** Show a toast and let the region render it. */
async function show(fn: () => string): Promise<string> {
  let id = ''
  await act(async () => {
    id = fn()
    // The region's very first toast renders after a 100 ms beat (WCAG 4.1.3).
    jest.advanceTimersByTime(0)
  })
  shown.push(id)
  return id
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    jest.advanceTimersByTime(ms)
  })
}

function region(): HTMLDivElement {
  const el = document.querySelector<HTMLDivElement>('[data-toast-container]')
  if (!el) throw new Error('no toast region')
  return el
}

function toastEls(): HTMLElement[] {
  return Array.from(region().querySelectorAll<HTMLElement>('[data-toast-id]'))
}

function texts(): string[] {
  return toastEls().map((el) => el.firstElementChild?.textContent ?? '')
}

function toastEl(id: string): HTMLElement {
  const el = region().querySelector<HTMLElement>(`[data-toast-id="${id}"]`)
  if (!el) throw new Error(`toast ${id} is not showing`)
  return el
}

describe('toast options', () => {
  beforeAll(async () => {
    jest.useFakeTimers()
    // Make the region and get past its first-render beat once.
    const id = showInfoToast('warming up', { duration: 'sticky' })
    await advance(100)
    await act(async () => dismissToast(id))
  })

  beforeEach(() => {
    jest.useFakeTimers()
  })

  afterEach(async () => {
    await act(async () => {
      for (const id of shown.splice(0)) dismissToast(id)
      // Let go of the region whatever a test left it holding.
      fireEvent.mouseOver(document.body)
      fireEvent.focusIn(document.body)
    })
    jest.useRealTimers()
  })

  it('gives each type its own lifetime', async () => {
    expect(DEFAULT_TOAST_DURATIONS).toEqual({ success: 4000, info: 5000, warning: 8000, error: 'sticky' })

    await show(() => showSuccessToast('Saved'))
    await show(() => showInfoToast('For your information'))
    await show(() => showWarningToast('Mind the gap'))
    await show(() => showErrorToast('It broke'))
    expect(texts()).toEqual(['Saved', 'For your information', 'Mind the gap', 'It broke'])

    await advance(3999)
    expect(texts()).toContain('Saved')
    await advance(1)
    expect(texts()).not.toContain('Saved')

    await advance(1000)
    expect(texts()).not.toContain('For your information')

    await advance(3000)
    expect(texts()).toEqual(['It broke'])

    // An error stays until it is dismissed.
    await advance(10 * 60 * 1000)
    expect(texts()).toEqual(['It broke'])
  })

  it('lets an explicit duration win, as a number or in options', async () => {
    await show(() => showErrorToast('Brief error', 2000))
    await show(() => showSuccessToast('Lingering success', { duration: 'sticky' }))
    await show(() => showInfoToast('Long notice', { duration: 12000 }))

    await advance(2000)
    expect(texts()).toEqual(['Lingering success', 'Long notice'])
    await advance(10000)
    expect(texts()).toEqual(['Lingering success'])
  })

  it('dismisses on the close button', async () => {
    const id = await show(() => showErrorToast('Close me'))

    const close = toastEl(id).querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]')
    expect(close).not.toBeNull()
    expect(close!.className).toContain('qt-toast-close')
    await act(async () => close!.click())

    expect(texts()).not.toContain('Close me')
  })

  it('holds the timer while the pointer is over the region, and resumes with the time left', async () => {
    const id = await show(() => showSuccessToast('Hover me'))
    await advance(3000)

    await act(async () => {
      fireEvent.mouseOver(toastEl(id))
    })
    await advance(10000)
    expect(texts()).toContain('Hover me')

    await act(async () => {
      fireEvent.mouseOver(document.body)
    })
    await advance(999)
    expect(texts()).toContain('Hover me')
    await advance(1)
    expect(texts()).not.toContain('Hover me')
  })

  it('holds the timer while focus is inside the region', async () => {
    const id = await show(() => showInfoToast('Focus me'))
    const close = toastEl(id).querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]')!

    await act(async () => {
      close.focus()
      fireEvent.focusIn(close)
    })
    await advance(20000)
    expect(texts()).toContain('Focus me')

    await act(async () => {
      fireEvent.focusOut(close, { relatedTarget: null })
    })
    await advance(5000)
    expect(texts()).not.toContain('Focus me')
  })

  it('merges a repeat into the toast already showing and restarts its timer', async () => {
    const first = await show(() => showSuccessToast('Copied'))
    await advance(3000)
    const second = await show(() => showSuccessToast('Copied'))

    expect(second).toBe(first)
    expect(texts().filter((t) => t === 'Copied')).toHaveLength(1)

    await advance(3999)
    expect(texts()).toContain('Copied')
    await advance(1)
    expect(texts()).not.toContain('Copied')
  })

  it('does not merge the same text across types', async () => {
    await show(() => showSuccessToast('Done'))
    await show(() => showErrorToast('Done'))
    expect(texts().filter((t) => t === 'Done')).toHaveLength(2)
  })

  it('shows at most five, dropping the oldest timed toast first', async () => {
    expect(MAX_VISIBLE_TOASTS).toBe(5)
    await show(() => showErrorToast('error one'))
    await show(() => showSuccessToast('success one'))
    await show(() => showErrorToast('error two'))
    await show(() => showSuccessToast('success two'))
    await show(() => showErrorToast('error three'))
    await show(() => showErrorToast('error four'))

    expect(texts()).toEqual(['error one', 'error two', 'success two', 'error three', 'error four'])
  })

  it('drops the oldest when every toast showing is sticky', async () => {
    for (const n of [1, 2, 3, 4, 5, 6]) await show(() => showErrorToast(`sticky ${n}`))

    expect(texts()).toEqual(['sticky 2', 'sticky 3', 'sticky 4', 'sticky 5', 'sticky 6'])
  })

  it('runs an action, then dismisses the toast', async () => {
    const onClick = jest.fn()
    const id = await show(() => showToast('The queue would not have them.', {
      type: 'error',
      action: { label: 'Retry', onClick },
    }))

    const action = Array.from(toastEl(id).querySelectorAll('button')).find((b) => b.textContent === 'Retry')
    expect(action).toBeDefined()
    expect(action!.className).toContain('qt-toast-action')
    await act(async () => action!.click())

    expect(onClick).toHaveBeenCalledTimes(1)
    expect(texts()).not.toContain('The queue would not have them.')
  })

  it('gives an action\'s toast a stable id: a repeat replaces it, a success dismisses it (#651)', async () => {
    const id = toastIdFor('wardrobe-preview-avatar', 'c1', null)
    expect(id).toBe('action:wardrobe-preview-avatar:c1:-')

    await show(() => showErrorToast('No appearance data', { id }))
    await show(() => showErrorToast('Another action failed'))
    const again = await show(() => showErrorToast('The provider refused', { id }))

    expect(again).toBe(id)
    expect(toastEl(id).textContent).toContain('The provider refused')
    // Replaced, not stacked; the newest takes the newest place.
    expect(texts()).toEqual(['Another action failed', 'The provider refused'])

    await act(async () => dismissToast(id))
    expect(texts()).toEqual(['Another action failed'])
    // Dismissing an id with nothing showing is a no-op.
    await act(async () => dismissToast(id))
    expect(texts()).toEqual(['Another action failed'])
  })

  it('replaces across types under one id, and folds a plain twin of its text into it', async () => {
    const id = toastIdFor('upload', 'f1')
    await show(() => showWarningToast('Upload is slow', { id }))
    await show(() => showErrorToast('Upload failed'))
    await show(() => showErrorToast('Upload failed', { id }))

    expect(texts()).toEqual(['Upload failed'])
    expect(toastEl(id).getAttribute('role')).toBe('alert')
  })

  it('keeps the roles: a polite region, errors as alerts', async () => {
    const err = await show(() => showErrorToast('Alarm'))
    const ok = await show(() => showSuccessToast('Calm'))

    expect(region().getAttribute('aria-live')).toBe('polite')
    expect(toastEl(err).getAttribute('role')).toBe('alert')
    expect(toastEl(ok).getAttribute('role')).toBeNull()
  })
})
