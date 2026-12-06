/**
 * The item-folder write chain is process-wide.
 *
 * Next.js evaluates a module once per bundle, so a lock held in a
 * module-level `Map` is one lock per copy: a Wardrobe or Inventory write made
 * through one bundle's copy of `item-folder-ops` would not wait for a write to
 * the same folder made through another's. The chain must live in a process
 * singleton (`createKeyedWriteChain`, bug 235), which every copy shares.
 */

type RunSerialized = <T>(key: string, fn: () => Promise<T>) => Promise<T>

function loadCopy(): RunSerialized {
  let run: RunSerialized | undefined
  jest.isolateModules(() => {
    run = require('@/lib/mount-index/item-folder-ops').runSerialized
  })
  if (!run) throw new Error('item-folder-ops did not load')
  return run
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

describe('item-folder-ops runSerialized', () => {
  it('serializes one key across two evaluations of the module', async () => {
    const runA = loadCopy()
    const runB = loadCopy()
    expect(runA).not.toBe(runB)

    const order: string[] = []
    let releaseA: () => void = () => {}
    const first = runA('Wardrobe:mount-1', () => new Promise<void>((resolve) => {
      releaseA = () => {
        order.push('a')
        resolve()
      }
    }))
    const second = runB('Wardrobe:mount-1', async () => {
      order.push('b')
    })

    await settle()
    expect(order).toEqual([])

    releaseA()
    await Promise.all([first, second])
    expect(order).toEqual(['a', 'b'])
  })

  it('does not hold up a different key', async () => {
    const runA = loadCopy()
    const runB = loadCopy()

    const order: string[] = []
    let releaseA: () => void = () => {}
    const first = runA('Wardrobe:mount-2', () => new Promise<void>((resolve) => {
      releaseA = () => {
        order.push('a')
        resolve()
      }
    }))
    const second = runB('Inventory:mount-2', async () => {
      order.push('b')
    })

    await second
    expect(order).toEqual(['b'])
    releaseA()
    await first
  })
})
