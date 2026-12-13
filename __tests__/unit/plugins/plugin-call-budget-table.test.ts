/**
 * @jest-environment node
 *
 * The call-budget table in `@quilltap/plugin-sdk/runtime`
 * (refactor-4-17-first-party-plugins.md §5.5, #484): one budget per kind of
 * non-chat provider call, a fetch signal that fires at it, and SDK options
 * that never retry a budgeted call.
 */

import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import {
  CALL_BUDGETS_MS,
  callBudgetMs,
  callSignal,
  sdkCallOptions,
  type CallKind,
} from '@quilltap/plugin-sdk/runtime'

describe('the call-budget table', () => {
  it('holds the budgets the owner settled', () => {
    expect(CALL_BUDGETS_MS).toEqual({
      keyCheck: 15_000,
      modelList: 15_000,
      embedding: 120_000,
      image: 300_000,
      search: 30_000,
      imageDownload: 60_000,
      // From SDK 1.2.0 (S1.P17): moderation, owner's decision 2026-12-12.
      moderation: 15_000,
    })
    expect(Object.isFrozen(CALL_BUDGETS_MS)).toBe(true)
  })

  it('gives each kind its budget', () => {
    for (const [kind, ms] of Object.entries(CALL_BUDGETS_MS)) {
      expect(callBudgetMs(kind as CallKind)).toBe(ms)
    }
  })

  it('takes a shorter override, never a longer one', () => {
    expect(callBudgetMs('modelList', 10_000)).toBe(10_000)
    expect(callBudgetMs('modelList', 60_000)).toBe(15_000)
    for (const ignored of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(callBudgetMs('search', ignored)).toBe(30_000)
    }
  })

  it('refuses a kind it does not know', () => {
    expect(() => callBudgetMs('chat' as CallKind)).toThrow(/Unknown call kind: chat/)
  })

  it('gives SDK options with the budget and no retries', () => {
    expect(sdkCallOptions('keyCheck')).toEqual({ timeout: 15_000, maxRetries: 0 })
    expect(sdkCallOptions('image')).toEqual({ timeout: 300_000, maxRetries: 0 })
  })
})

describe('callSignal', () => {
  let requested: number[]

  beforeEach(() => {
    jest.useFakeTimers()
    requested = []
    jest.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
      requested.push(ms)
      const controller = new AbortController()
      setTimeout(() => controller.abort(new DOMException('The operation timed out.', 'TimeoutError')), ms)
      return controller.signal
    })
  })

  afterEach(() => {
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  it.each(Object.entries(CALL_BUDGETS_MS))('fires at the %s budget, not a millisecond before', async (kind, ms) => {
    const signal = callSignal(kind as CallKind)
    expect(requested).toEqual([ms])
    await jest.advanceTimersByTimeAsync(ms - 1)
    expect(signal.aborted).toBe(false)
    await jest.advanceTimersByTimeAsync(1)
    expect(signal.aborted).toBe(true)
    expect((signal.reason as DOMException).name).toBe('TimeoutError')
  })

  it('fires when the caller’s own signal does, before the budget', async () => {
    const outer = new AbortController()
    const signal = callSignal('search', outer.signal)
    await jest.advanceTimersByTimeAsync(1_000)
    expect(signal.aborted).toBe(false)
    outer.abort(new Error('the user went away'))
    expect(signal.aborted).toBe(true)
    expect((signal.reason as Error).message).toBe('the user went away')
  })

  it('still fires at the budget when the caller’s signal never does', async () => {
    const signal = callSignal('search', new AbortController().signal)
    await jest.advanceTimersByTimeAsync(30_000)
    expect(signal.aborted).toBe(true)
  })
})
