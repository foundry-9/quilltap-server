/**
 * @jest-environment node
 *
 * A burst of requests for one store-wide pass costs two passes, not one per
 * request: one running and one queued behind it (#442).
 */

import { createKeyedCoalescer } from '@/lib/utils/coalesce-by-key'

let seq = 0
const fresh = () => createKeyedCoalescer(`test.${++seq}`)

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

describe('createKeyedCoalescer', () => {
  it('runs a lone request at once', async () => {
    const coalesce = fresh()
    const run = jest.fn(async () => 7)
    await expect(coalesce('a', run)).resolves.toBe(7)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('folds a burst into the running pass and one queued pass', async () => {
    const coalesce = fresh()
    const gates = [deferred<number>(), deferred<number>()]
    let calls = 0
    const run = jest.fn(() => gates[calls++].promise)

    const first = coalesce('a', run)
    const rest = Array.from({ length: 50 }, () => coalesce('a', run))
    expect(run).toHaveBeenCalledTimes(1)

    gates[0].resolve(1)
    await expect(first).resolves.toBe(1)
    await new Promise((r) => setImmediate(r))
    expect(run).toHaveBeenCalledTimes(2)

    gates[1].resolve(2)
    await expect(Promise.all(rest)).resolves.toEqual(Array(50).fill(2))
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('keeps keys apart', async () => {
    const coalesce = fresh()
    const run = jest.fn(async () => undefined)
    await Promise.all([coalesce('a', run), coalesce('b', run)])
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('still runs the queued pass when the running one fails', async () => {
    const coalesce = fresh()
    const gate = deferred<number>()
    const run = jest.fn().mockReturnValueOnce(gate.promise).mockResolvedValueOnce(3)

    const first = coalesce('a', run)
    const second = coalesce('a', run)
    gate.reject(new Error('boom'))

    await expect(first).rejects.toThrow('boom')
    await expect(second).resolves.toBe(3)
  })

  it('starts afresh once everything has settled', async () => {
    const coalesce = fresh()
    const run = jest.fn(async () => undefined)
    await coalesce('a', run)
    await coalesce('a', run)
    expect(run).toHaveBeenCalledTimes(2)
  })
})
