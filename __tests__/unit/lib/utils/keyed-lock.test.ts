/**
 * createKeyedLock: one at a time per key, parallel across keys, a failure
 * never jams a key, the map empties once the work is done, and the lock is
 * one per process however many times its module is evaluated.
 */

import { createKeyedLock } from '@/lib/utils/keyed-lock'
import { processSingleton } from '@/lib/utils/process-singleton'

function deferred(): { promise: Promise<void>; resolve: () => void; reject: (e: Error) => void } {
  let resolve!: () => void
  let reject!: (e: Error) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

function tailsOf(name: string): Map<string, Promise<unknown>> {
  return processSingleton(`keyed-lock.${name}`, () => new Map<string, Promise<unknown>>())
}

describe('createKeyedLock', () => {
  it('runs calls for one key one at a time, in order', async () => {
    const lock = createKeyedLock('test.serial')
    const order: string[] = []
    const gate = deferred()

    const first = lock('k', async () => {
      order.push('first:start')
      await gate.promise
      order.push('first:end')
      return 1
    })
    const second = lock('k', async () => {
      order.push('second:start')
      return 2
    })

    await settle()
    expect(order).toEqual(['first:start'])

    gate.resolve()
    await expect(first).resolves.toBe(1)
    await expect(second).resolves.toBe(2)
    expect(order).toEqual(['first:start', 'first:end', 'second:start'])
  })

  it('runs different keys in parallel', async () => {
    const lock = createKeyedLock('test.parallel')
    const gate = deferred()
    const started: string[] = []

    const a = lock('a', async () => {
      started.push('a')
      await gate.promise
    })
    const b = lock('b', async () => {
      started.push('b')
    })

    await b
    expect(started).toEqual(['a', 'b'])
    gate.resolve()
    await a
  })

  it('lets the next caller run after a failure, and gives each caller its own outcome', async () => {
    const lock = createKeyedLock('test.failure')
    const gate = deferred()

    const failing = lock('k', async () => {
      await gate.promise
      throw new Error('boom')
    })
    const following = lock('k', async () => 'after')

    gate.resolve()
    await expect(failing).rejects.toThrow('boom')
    await expect(following).resolves.toBe('after')
  })

  it('runs the next caller after a synchronous throw', async () => {
    const lock = createKeyedLock('test.sync-throw')
    const failing = lock('k', () => {
      throw new Error('sync')
    })
    await expect(failing).rejects.toThrow('sync')
    await expect(lock('k', async () => 'ok')).resolves.toBe('ok')
  })

  it('leaves no unhandled rejection behind when a call fails', async () => {
    const seen: unknown[] = [];
    const onUnhandled = (reason: unknown) => seen.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      const lock = createKeyedLock(`test.unhandled.${Math.random()}`);
      await expect(lock('k', async () => { throw new Error('write failed'); })).rejects.toThrow('write failed');
      // Let any derived promise settle and be reported.
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));
      expect(seen).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('empties its map once the work is done, failures included', async () => {
    const lock = createKeyedLock('test.empties')
    const tails = tailsOf('test.empties')
    const gate = deferred()

    const first = lock('k', () => gate.promise)
    const second = lock('k', async () => {
      throw new Error('second fails')
    })
    const other = lock('other', async () => 'x')

    expect(tails.size).toBe(2)
    gate.resolve()
    await first
    await expect(second).rejects.toThrow('second fails')
    await other
    await settle()
    expect(tails.size).toBe(0)
  })

  it('shares one lock between two locks of the same name and two copies of the module', async () => {
    let copy: typeof createKeyedLock | undefined
    jest.isolateModules(() => {
      copy = (require('@/lib/utils/keyed-lock') as { createKeyedLock: typeof createKeyedLock }).createKeyedLock
    })
    expect(copy).toBeDefined()
    expect(copy).not.toBe(createKeyedLock)

    const lockA = createKeyedLock('test.shared')
    const lockB = copy!('test.shared')
    const order: string[] = []
    const gate = deferred()

    const first = lockA('k', async () => {
      await gate.promise
      order.push('a')
    })
    const second = lockB('k', async () => {
      order.push('b')
    })

    await settle()
    expect(order).toEqual([])
    gate.resolve()
    await Promise.all([first, second])
    expect(order).toEqual(['a', 'b'])
  })

  it('keeps families with different names apart', async () => {
    const lockA = createKeyedLock('test.family-a')
    const lockB = createKeyedLock('test.family-b')
    const gate = deferred()
    const started: string[] = []

    const a = lockA('k', async () => {
      started.push('a')
      await gate.promise
    })
    await lockB('k', async () => {
      started.push('b')
    })
    expect(started).toEqual(['a', 'b'])
    gate.resolve()
    await a
  })
})
