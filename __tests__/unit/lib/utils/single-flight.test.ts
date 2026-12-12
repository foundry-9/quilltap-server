/**
 * createSingleFlight: callers for one key share the call in flight, the flight
 * is forgotten once it settles (success or failure), `peek` sees it without
 * starting one, and the map is one per process.
 */

import { createSingleFlight } from '@/lib/utils/single-flight'
import { processSingleton } from '@/lib/utils/process-singleton'

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void; reject: (e: Error) => void } {
  let resolve!: (v: T) => void
  let reject!: (e: Error) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function flightsOf(name: string): Map<string, Promise<unknown>> {
  return processSingleton(`single-flight.${name}`, () => new Map<string, Promise<unknown>>())
}

describe('createSingleFlight', () => {
  it('shares one in-flight promise per key', async () => {
    const flight = createSingleFlight<number>('test.share')
    const gate = deferred<number>()
    const call = jest.fn(() => gate.promise)

    const first = flight.run('k', call)
    const second = flight.run('k', call)

    expect(second).toBe(first)
    expect(call).toHaveBeenCalledTimes(1)
    gate.resolve(7)
    await expect(first).resolves.toBe(7)
    await expect(second).resolves.toBe(7)
  })

  it('starts the call synchronously', () => {
    const flight = createSingleFlight<number>('test.sync')
    const call = jest.fn(() => new Promise<number>(() => {}))
    void flight.run('k', call)
    expect(call).toHaveBeenCalledTimes(1)
    flight.clear()
  })

  it('runs different keys separately', async () => {
    const flight = createSingleFlight<string>('test.keys')
    const a = flight.run('a', async () => 'a')
    const b = flight.run('b', async () => 'b')
    expect(b).not.toBe(a)
    await expect(a).resolves.toBe('a')
    await expect(b).resolves.toBe('b')
  })

  it('forgets a flight once it succeeds, so the next run calls again', async () => {
    const flight = createSingleFlight<number>('test.success')
    const call = jest.fn(async () => 1)

    await flight.run('k', call)
    expect(flight.peek('k')).toBeUndefined()
    expect(flightsOf('test.success').size).toBe(0)

    await flight.run('k', call)
    expect(call).toHaveBeenCalledTimes(2)
  })

  it('forgets a flight once it fails, and every caller sees the failure', async () => {
    const flight = createSingleFlight<number>('test.failure')
    const gate = deferred<number>()

    const first = flight.run('k', () => gate.promise)
    const second = flight.run('k', () => Promise.resolve(2))
    gate.reject(new Error('boom'))

    await expect(first).rejects.toThrow('boom')
    await expect(second).rejects.toThrow('boom')
    expect(flight.peek('k')).toBeUndefined()
    expect(flightsOf('test.failure').size).toBe(0)

    await expect(flight.run('k', async () => 3)).resolves.toBe(3)
  })

  it('turns a synchronous throw into a rejection and forgets it', async () => {
    const flight = createSingleFlight<number>('test.throw')
    const run = flight.run('k', () => {
      throw new Error('sync')
    })
    await expect(run).rejects.toThrow('sync')
    expect(flight.peek('k')).toBeUndefined()
  })

  it('is cleared before a caller awaiting the flight resumes', async () => {
    const flight = createSingleFlight<number>('test.order')
    await flight.run('k', async () => 1)
    expect(flight.peek('k')).toBeUndefined()
    await flight.run('k', async () => Promise.reject(new Error('x'))).catch(() => undefined)
    expect(flight.peek('k')).toBeUndefined()
  })

  it('does not raise an unhandled rejection for a flight nobody awaits', async () => {
    const seen: unknown[] = []
    const onUnhandled = (reason: unknown) => seen.push(reason)
    process.on('unhandledRejection', onUnhandled)
    try {
      const flight = createSingleFlight<number>('test.unawaited')
      const run = flight.run('k', async () => {
        throw new Error('ignored')
      })
      void run.catch(() => undefined)
      await new Promise((resolve) => setImmediate(resolve))
      expect(seen).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('peeks at the flight in flight without starting one', async () => {
    const flight = createSingleFlight<number>('test.peek')
    expect(flight.peek('k')).toBeUndefined()

    const gate = deferred<number>()
    const run = flight.run('k', () => gate.promise)
    expect(flight.peek('k')).toBe(run)

    gate.resolve(5)
    await run
    expect(flight.peek('k')).toBeUndefined()
  })

  it('clear() forgets flights, and a forgotten flight never removes its successor', async () => {
    const flight = createSingleFlight<number>('test.clear')
    const old = deferred<number>()
    const oldRun = flight.run('k', () => old.promise)

    flight.clear()
    expect(flight.peek('k')).toBeUndefined()

    const fresh = deferred<number>()
    const freshRun = flight.run('k', () => fresh.promise)
    old.resolve(1)
    await expect(oldRun).resolves.toBe(1)
    expect(flight.peek('k')).toBe(freshRun)

    fresh.resolve(2)
    await expect(freshRun).resolves.toBe(2)
    expect(flight.peek('k')).toBeUndefined()
  })

  it('shares flights between two single-flights of one name, not across names', () => {
    const one = createSingleFlight<number>('test.same')
    const two = createSingleFlight<number>('test.same')
    const other = createSingleFlight<number>('test.other')
    const run = one.run('k', () => new Promise<number>(() => {}))

    expect(two.peek('k')).toBe(run)
    expect(other.peek('k')).toBeUndefined()
    one.clear()
  })
})
