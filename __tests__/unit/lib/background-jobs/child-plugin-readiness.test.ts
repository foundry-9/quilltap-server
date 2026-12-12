/**
 * Bug 243: the job child must not run a job before its plugin registry has
 * loaded, or a BUILTIN embed fails with "Provider 'BUILTIN' not found in
 * registry".
 */

jest.mock('@/lib/logger', () => ({
  logger: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn().mockReturnThis(),
  },
}))

import {
  reloadPluginsBehindGate,
  resetPluginReadinessForTests,
  startPluginInitialization,
  whenPluginsReady,
} from '@/lib/background-jobs/child/plugin-readiness'
import { isParentToChildMessage } from '@/lib/background-jobs/ipc-types'

describe('child plugin readiness', () => {
  beforeEach(() => resetPluginReadinessForTests())

  it('resolves at once when no load was started', async () => {
    await expect(whenPluginsReady(10)).resolves.toBeUndefined()
  })

  it('holds a job until the plugin load settles', async () => {
    let finish!: () => void
    const registry: string[] = []
    startPluginInitialization(
      () =>
        new Promise<void>((resolve) => {
          finish = () => {
            registry.push('BUILTIN')
            resolve()
          }
        }),
    )

    let ran = false
    const job = whenPluginsReady(5_000).then(() => {
      ran = true
      return registry.includes('BUILTIN')
    })
    await new Promise((r) => setTimeout(r, 20))
    expect(ran).toBe(false)

    finish()
    await expect(job).resolves.toBe(true)
  })

  it('releases jobs when the load fails', async () => {
    startPluginInitialization(() => Promise.reject(new Error('scan failed')))
    await expect(whenPluginsReady(5_000)).resolves.toBeUndefined()
  })

  it('runs the job anyway after the timeout when the load hangs', async () => {
    startPluginInitialization(() => new Promise(() => {}))
    const started = Date.now()
    await whenPluginsReady(30)
    expect(Date.now() - started).toBeGreaterThanOrEqual(25)
  })

  it('latches the timeout: after one job waited it out, later jobs do not wait', async () => {
    startPluginInitialization(() => new Promise(() => {}))
    await whenPluginsReady(30)
    const started = Date.now()
    await whenPluginsReady(5_000)
    expect(Date.now() - started).toBeLessThan(100)
  })

  it('starts the load only once', async () => {
    const init = jest.fn().mockResolvedValue(undefined)
    await startPluginInitialization(init)
    await startPluginInitialization(init)
    expect(init).toHaveBeenCalledTimes(1)
  })

  describe('the parent\'s plugins-changed reload (#476)', () => {
    it('is a parent-to-child message', () => {
      expect(isParentToChildMessage({ type: 'plugins-changed' })).toBe(true)
    })

    it('runs after the load in progress and holds jobs until it settles', async () => {
      const order: string[] = []
      let finishLoad!: () => void
      let finishReload!: () => void
      startPluginInitialization(
        () =>
          new Promise<void>((resolve) => {
            finishLoad = () => {
              order.push('load')
              resolve()
            }
          }),
      )
      const reload = jest.fn(
        () =>
          new Promise<void>((resolve) => {
            finishReload = () => {
              order.push('reload')
              resolve()
            }
          }),
      )
      reloadPluginsBehindGate(reload)

      let ran = false
      const job = whenPluginsReady(5_000).then(() => {
        ran = true
      })
      await new Promise((r) => setTimeout(r, 20))
      expect(reload).not.toHaveBeenCalled()

      finishLoad()
      await new Promise((r) => setTimeout(r, 20))
      expect(reload).toHaveBeenCalledTimes(1)
      expect(ran).toBe(false)

      // A job arriving between the load's end and the reload's still waits.
      let lateRan = false
      const lateJob = whenPluginsReady(5_000).then(() => {
        lateRan = true
      })
      await new Promise((r) => setTimeout(r, 20))
      expect(lateRan).toBe(false)

      finishReload()
      await Promise.all([job, lateJob])
      expect(lateRan).toBe(true)
      expect(order).toEqual(['load', 'reload'])
    })

    it('a job arriving during a reload after the first load waits for it', async () => {
      await startPluginInitialization(() => Promise.resolve())
      let finishReload!: () => void
      reloadPluginsBehindGate(() => new Promise<void>((resolve) => (finishReload = resolve)))

      let ran = false
      const job = whenPluginsReady(5_000).then(() => {
        ran = true
      })
      await new Promise((r) => setTimeout(r, 20))
      expect(ran).toBe(false)

      finishReload()
      await job
      expect(ran).toBe(true)
    })

    it('releases jobs when the reload fails', async () => {
      await startPluginInitialization(() => Promise.resolve())
      await expect(reloadPluginsBehindGate(() => Promise.reject(new Error('scan failed')))).resolves.toBeUndefined()
      await expect(whenPluginsReady(5_000)).resolves.toBeUndefined()
    })

    it('after the timeout latch, the reload runs at once and no job waits for it', async () => {
      startPluginInitialization(() => new Promise(() => {}))
      await whenPluginsReady(30)
      const reload = jest.fn(() => new Promise<void>(() => {}))
      reloadPluginsBehindGate(reload)
      await new Promise((r) => setTimeout(r, 0))
      expect(reload).toHaveBeenCalledTimes(1)
      const started = Date.now()
      await whenPluginsReady(5_000)
      expect(Date.now() - started).toBeLessThan(100)
    })
  })
})
