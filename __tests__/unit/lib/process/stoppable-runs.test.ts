/**
 * The registry of runs the lock must stop (`lib/process/stoppable-runs.ts`).
 */

import {
  allowRunsAfterUnlock,
  currentRunStopSignal,
  isCurrentRunStopped,
  openStoppable,
  runStoppable,
  RunStoppedError,
  stopRunsForLock,
  untilRunStopped,
} from '@/lib/process/stoppable-runs'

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
    void runStoppable('stuck', never, { close: stuck })
    void runStoppable('prompt', () => untilRunStopped(never), { close: prompt }).catch(() => undefined)

    await stopRunsForLock(20)

    expect(stuck).toHaveBeenCalledTimes(1)
    expect(prompt).not.toHaveBeenCalled()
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

it('is one registry however many copies of the module there are', async () => {
  let other!: typeof import('@/lib/process/stoppable-runs')
  jest.isolateModules(() => { other = require('@/lib/process/stoppable-runs') })
  const onStop = jest.fn()
  const relay = openStoppable('relay', { onStop: () => { onStop(); relay.end() } })
  await other.stopRunsForLock()
  expect(onStop).toHaveBeenCalledTimes(1)
  expect(() => openStoppable('late')).toThrow('locked')
})
