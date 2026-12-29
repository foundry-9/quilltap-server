/**
 * The registry of runs the lock must stop (`lib/process/stoppable-runs.ts`).
 */

import {
  allowRunsAfterUnlock,
  currentRunStopSignal,
  holdRunsForLock,
  isCurrentRunStopped,
  openStoppable,
  runDetached,
  runStoppable,
  RunStoppedError,
  stopRunsForLock,
  untilRunStopped,
} from '@/lib/process/stoppable-runs'
import { operationsOpenSince } from '@/lib/process/open-operations'

const never = () => new Promise<never>(() => undefined)

afterEach(() => allowRunsAfterUnlock())

describe('stopRunsForLock', () => {
  it('stops a run and waits for it to put away what it had', async () => {
    const order: string[] = []
    let finishSaving!: () => void
    const saving = new Promise<void>((resolve) => { finishSaving = resolve })
    const run = runStoppable('reply', async (signal) => {
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))
      await saving
      order.push('saved')
    }, { onStop: () => order.push('told') })

    const locking = stopRunsForLock().then(() => order.push('locked'))
    await new Promise((resolve) => setImmediate(resolve))
    expect(order).toEqual(['told'])

    finishSaving()
    await Promise.all([run, locking])
    expect(order).toEqual(['told', 'saved', 'locked'])
  })

  it('shuts the stream of a run that does not end in time, and no other', async () => {
    const stuck = jest.fn()
    const prompt = jest.fn()
    let unstick!: () => void
    const stuckRun = runStoppable('stuck', () => new Promise<void>((resolve) => { unstick = resolve }), { close: stuck })
    void runStoppable('prompt', () => untilRunStopped(never), { close: prompt }).catch(() => undefined)

    await stopRunsForLock(20)

    expect(stuck).toHaveBeenCalledTimes(1)
    expect(prompt).not.toHaveBeenCalled()
    unstick()
    await stuckRun
  })

  it('lets nothing begin until the unlock', async () => {
    await stopRunsForLock()
    const body = jest.fn(async () => 'ran')
    await expect(runStoppable('late', body)).rejects.toBeInstanceOf(RunStoppedError)
    expect(() => openStoppable('late')).toThrow(RunStoppedError)
    expect(body).not.toHaveBeenCalled()

    allowRunsAfterUnlock()
    await expect(runStoppable('after', body)).resolves.toBe('ran')
  })

  it('does not touch a run that has ended', async () => {
    const onStop = jest.fn()
    const relay = openStoppable('relay', { onStop })
    relay.end()
    relay.end()
    await expect(runStoppable('failed', async () => { throw new Error('no') }, { onStop })).rejects.toThrow('no')

    await stopRunsForLock()
    expect(onStop).not.toHaveBeenCalled()
  })
})

describe('untilRunStopped', () => {
  it('rejects at once when the lock stops its run, and makes no further call', async () => {
    const second = jest.fn(async () => 'answer')
    const run = runStoppable('wizard', async () => {
      await expect(untilRunStopped(never)).rejects.toBeInstanceOf(RunStoppedError)
      expect(isCurrentRunStopped()).toBe(true)
      await untilRunStopped(second)
    })
    const settled = expect(run).rejects.toBeInstanceOf(RunStoppedError)
    await stopRunsForLock()
    await settled
    expect(second).not.toHaveBeenCalled()
  })

  it('is a plain call outside a run', async () => {
    expect(currentRunStopSignal()).toBeUndefined()
    await stopRunsForLock()
    await expect(untilRunStopped(async () => 'answer')).resolves.toBe('answer')
  })
})

describe('a run that must finish', () => {
  it('refuses the hold, naming itself, and changes nothing', async () => {
    let finish!: () => void
    const backup = runStoppable('backup', () => new Promise<void>((resolve) => { finish = resolve }), { mustFinish: 'a backup is being made' })
    const hold = holdRunsForLock()
    expect(hold).toMatchObject({ ok: false, reason: 'a backup is being made' })
    await expect(runStoppable('other', async () => 'ran')).resolves.toBe('ran')

    finish()
    await backup
    if (!hold.ok) await hold.released
    expect(holdRunsForLock()).toEqual({ ok: true })
    await expect(runStoppable('late', async () => 'ran', { mustFinish: 'late' })).rejects.toBeInstanceOf(RunStoppedError)
  })

  it('may give that up', async () => {
    const run = openStoppable('export', { mustFinish: 'an export is being written' })
    const hold = holdRunsForLock()
    run.letGo()
    if (!hold.ok) await hold.released
    expect(holdRunsForLock()).toEqual({ ok: true })
    run.end()
  })
})

describe('runDetached', () => {
  it('is stopped and waited for after the run that started it has ended', async () => {
    const order: string[] = []
    await runStoppable('turn', async () => {
      runDetached('fold', async () => {
        await untilRunStopped(never).catch(() => order.push('model abandoned'))
        await new Promise((resolve) => setImmediate(resolve))
        order.push('written')
      })
    })
    await stopRunsForLock()
    expect(order).toEqual(['model abandoned', 'written'])
  })

  it('left behind by a run the lock is ending, may write but asks no model', async () => {
    const model = jest.fn(async () => 'answer')
    const written = jest.fn()
    void runStoppable('turn', async (signal) => {
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))
      runDetached('after', async () => {
        await untilRunStopped(model).catch(() => undefined)
        written()
      })
    })
    await stopRunsForLock()
    expect(model).not.toHaveBeenCalled()
    expect(written).toHaveBeenCalledTimes(1)

    runDetached('once locked', async () => { written() })
    expect(written).toHaveBeenCalledTimes(1)
  })
})

it('is one registry however many copies of the module there are', async () => {
  let other!: typeof import('@/lib/process/stoppable-runs')
  jest.isolateModules(() => { other = require('@/lib/process/stoppable-runs') })
  const onStop = jest.fn()
  const relay = openStoppable('relay', { onStop: () => { onStop(); relay.end() } })
  await other.stopRunsForLock()
  expect(onStop).toHaveBeenCalledTimes(1)
  expect(() => openStoppable('late')).toThrow('locked')
})

describe('the name of a run in a report of a held event loop', () => {
  const open = () => operationsOpenSince(performance.now())

  it('is its label, while it runs, is pulled by a reader or goes on detached', async () => {
    let inside: string[] = []
    await expect(runStoppable('reply', async () => { inside = open(); throw new Error('no') })).rejects.toThrow('no')
    expect(inside).toEqual(['reply'])

    const run = openStoppable('export')
    expect(open()).toEqual(['export'])
    run.end()

    let finish!: () => void
    runDetached('after-turn', () => new Promise<void>((resolve) => { finish = resolve }))
    expect(open()).toEqual(['after-turn'])
    finish()
    await new Promise((resolve) => setImmediate(resolve))
    expect(open()).toEqual([])
  })

  it('is left out for a run that something else names, or that does no work', async () => {
    await runStoppable('request GET /some/path', async () => { expect(open()).toEqual([]) }, { operation: false })
    expect(open()).toEqual([])
  })

  it('is not left behind by a run the lock refused', async () => {
    await stopRunsForLock()
    expect(() => openStoppable('late')).toThrow('locked')
    expect(open()).toEqual([])
  })
})

describe('a run with a stop of its own', () => {
  const opened = (stop: AbortController, body: (signal: AbortSignal) => Promise<unknown>, onStop = jest.fn()) =>
    ({ onStop, ended: runStoppable('job', body, { stopOn: stop.signal, onStop }) })

  it('is stopped by it, and the lock does not tell it again', async () => {
    const stop = new AbortController()
    let finish!: () => void
    const { onStop, ended } = opened(stop, () => new Promise<void>((resolve) => { finish = resolve }))
    const other = runStoppable('reply', (signal) => new Promise((resolve) => signal.addEventListener('abort', resolve)))
    let otherStopped = false
    void other.then(() => { otherStopped = true })

    stop.abort()
    await new Promise((resolve) => setImmediate(resolve))
    expect(onStop).toHaveBeenCalledTimes(1)
    expect(otherStopped).toBe(false)

    const locking = stopRunsForLock()
    finish()
    await Promise.all([ended, other, locking])
    expect(onStop).toHaveBeenCalledTimes(1)
  })

  it('stops what was begun inside it, begins nothing more, and names the stop', async () => {
    const stop = new AbortController()
    const inner = jest.fn()
    const late = jest.fn(async () => undefined)
    const { ended } = opened(stop, async () => {
      await expect(runStoppable('reply', () => untilRunStopped(never), { onStop: inner })).rejects.toThrow('background job')
      await runStoppable('second reply', late)
    })
    await new Promise((resolve) => setImmediate(resolve))
    stop.abort()
    await expect(ended).rejects.toBeInstanceOf(RunStoppedError)
    expect(inner).toHaveBeenCalledTimes(1)
    expect(late).not.toHaveBeenCalled()
  })

  it('leaves detached work and a run that has ended alone', async () => {
    const stop = new AbortController()
    let detached: AbortSignal | undefined
    const { onStop, ended } = opened(stop, async () => {
      runDetached('fold', async () => { detached = currentRunStopSignal(); await new Promise((resolve) => setImmediate(resolve)) })
    })
    await ended
    stop.abort()
    expect(detached?.aborted).toBe(false)
    expect(onStop).not.toHaveBeenCalled()
  })
})
