/**
 * The server's start order (`server/start.ts`): the port is proved free, the pages are prepared, start-up runs,
 * the upgrade paths are claimed, the listener opens, each after the one
 * before has finished. A start-up that must not serve (a rejection, or an exit
 * from inside its phase, which never resolves) leaves the listener closed; a
 * start that stops at the passphrase prompt resolves and listens.
 * (docs/developer/features/v5-0-server.md §5.6 and §9, V4.)
 */

import { startServer, type ServerStartSteps } from '@/server/start'
import { createStartupContext, runStartupPhases } from '@/lib/startup/phases/runner'
import type { StartupPhase } from '@/lib/startup/phases/types'

/** Steps that record their calls; `runStartup` is the caller's. */
function recordingSteps(runStartup: ServerStartSteps['runStartup']) {
  const calls: string[] = []
  const steps: ServerStartSteps = {
    provePortFree: jest.fn(async () => {
      calls.push('provePortFree')
    }),
    preparePages: jest.fn(async () => {
      calls.push('preparePages')
    }),
    runStartup: jest.fn(async () => {
      calls.push('runStartup:begin')
      const outcome = await runStartup()
      calls.push('runStartup:end')
      return outcome
    }),
    attachUpgrades: jest.fn(() => {
      calls.push('attachUpgrades')
    }),
    listen: jest.fn(async () => {
      calls.push('listen')
    }),
  }
  return { calls, steps }
}

/** Let every queued promise callback run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

describe('startServer', () => {
  it('prepares the pages, runs start-up to its end, then claims the upgrades and listens', async () => {
    let finishStartup: () => void = () => undefined
    const { calls, steps } = recordingSteps(
      () => new Promise<void>((resolve) => { finishStartup = resolve }),
    )

    const started = startServer(steps)
    await settle()
    // Start-up is still running: nothing may listen yet.
    expect(calls).toEqual(['provePortFree', 'preparePages', 'runStartup:begin'])
    expect(steps.listen).not.toHaveBeenCalled()

    finishStartup()
    await started
    expect(calls).toEqual(['provePortFree', 'preparePages', 'runStartup:begin', 'runStartup:end', 'attachUpgrades', 'listen'])
  })

  it('does not run start-up before the pages are prepared', async () => {
    let finishPrepare: () => void = () => undefined
    const { calls, steps } = recordingSteps(async () => 'completed')
    steps.preparePages = jest.fn(() => new Promise<void>((resolve) => { finishPrepare = resolve }))

    const started = startServer(steps)
    await settle()
    expect(calls).toEqual(['provePortFree'])

    finishPrepare()
    await started
    expect(calls).toEqual(['provePortFree', 'runStartup:begin', 'runStartup:end', 'attachUpgrades', 'listen'])
  })

  it('goes no further when the port is taken: nothing is started that would have to be stopped', async () => {
    const { calls, steps } = recordingSteps(async () => 'completed')
    steps.provePortFree = jest.fn(async () => {
      throw new Error('port taken')
    })

    await expect(startServer(steps)).rejects.toThrow('port taken')
    expect(calls).toEqual([])
  })

  it('passes on a listener that could not open after all', async () => {
    const { steps } = recordingSteps(async () => 'completed')
    steps.listen = jest.fn(async () => {
      throw new Error('port taken meanwhile')
    })

    await expect(startServer(steps)).rejects.toThrow('port taken meanwhile')
  })

  it('never listens when start-up rejects (a propagated phase error), and passes the error on', async () => {
    const { calls, steps } = recordingSteps(async () => {
      throw new Error('no database key')
    })

    await expect(startServer(steps)).rejects.toThrow('no database key')
    expect(calls).toEqual(['provePortFree', 'preparePages', 'runStartup:begin'])
    expect(steps.attachUpgrades).not.toHaveBeenCalled()
    expect(steps.listen).not.toHaveBeenCalled()
  })

  it('never listens while start-up has not returned (a failed migration exits from inside its phase)', async () => {
    const { steps } = recordingSteps(() => new Promise<never>(() => undefined))

    void startServer(steps)
    await settle()
    expect(steps.listen).not.toHaveBeenCalled()
    expect(steps.attachUpgrades).not.toHaveBeenCalled()
  })

  it('never runs start-up or listens when the pages cannot be prepared', async () => {
    const { steps } = recordingSteps(async () => 'completed')
    steps.preparePages = jest.fn(async () => {
      throw new Error('no build')
    })

    await expect(startServer(steps)).rejects.toThrow('no build')
    expect(steps.runStartup).not.toHaveBeenCalled()
    expect(steps.listen).not.toHaveBeenCalled()
  })

  it.each(['halted', 'failed'] as const)(
    'listens after a start-up that ends %s, which leaves the server up',
    async (outcome) => {
      const { calls, steps } = recordingSteps(async () => outcome)
      await startServer(steps)
      expect(calls).toEqual(['provePortFree', 'preparePages', 'runStartup:begin', 'runStartup:end', 'attachUpgrades', 'listen'])
    },
  )

  it('listens after a locked start: the phase table halts at the passphrase gate and resolves', async () => {
    const later = jest.fn(async () => undefined)
    const phases: StartupPhase[] = [
      { id: 'locked-mode-gate', roles: ['server'], onError: 'propagate', run: async () => 'halt' },
      { id: 'enforce-single-user', roles: ['server'], onError: 'propagate', run: later },
    ]
    const consoleDebug = jest.spyOn(console, 'debug').mockImplementation(() => undefined)
    try {
      let outcome: unknown
      const { steps } = recordingSteps(async () => {
        outcome = await runStartupPhases(phases, 'server', createStartupContext())
        return outcome
      })

      await startServer(steps)
      expect(outcome).toBe('halted')
      expect(later).not.toHaveBeenCalled()
      expect(steps.listen).toHaveBeenCalledTimes(1)
    } finally {
      consoleDebug.mockRestore()
    }
  })
})
