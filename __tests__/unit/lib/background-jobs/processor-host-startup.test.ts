/**
 * `ensureProcessorRunning()` does not fork the background-job child while
 * this process's start-up has not run its database migrations. The child
 * loads the plugins for itself, reading the saved on/off choices from the
 * database, so it waits for the point the server's own plugin load waits for.
 * Start-up starts the processor once it reaches its schedulers.
 */

import { EventEmitter } from 'events'
import { startupState } from '@/lib/startup/startup-state'

jest.mock('@/lib/background-jobs/host/job-dispatcher', () => ({
  startDispatcher: jest.fn(),
  stopDispatcher: jest.fn(),
  dispatcherWake: jest.fn(),
  getDispatcherSnapshot: jest.fn(() => ({})),
  handleChildJobResult: jest.fn(),
  abandonInFlightJobs: jest.fn(async () => undefined),
  getInFlightJobIds: jest.fn(() => []),
  settlePostCommitWork: jest.fn(async () => undefined),
}))

jest.mock('@/lib/background-jobs/host/host-rpc-dispatcher', () => ({
  dispatchHostRpc: jest.fn(),
}))

jest.mock('@/lib/process-lifecycle', () => ({
  registerShutdownDrain: jest.fn(),
}))

jest.mock('@/lib/logger', () => {
  const logger: Record<string, jest.Mock> = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }
  logger.child = jest.fn(() => logger)
  return { logger }
})

class FakeChild extends EventEmitter {
  killed = false
  connected = true
  pid = 4242
  send = jest.fn(() => true)
  kill = jest.fn(() => true)
}

// The host calls `fork` on `child_process`, which Jest hands out as Node's own
// module, so the stand-in goes on that module before the host is required.
const childProcess = require('child_process') as typeof import('child_process')
const forkSpy = jest.spyOn(childProcess, 'fork').mockImplementation((() => new FakeChild()) as never)
const host = require('@/lib/background-jobs/host/processor-host') as typeof import('@/lib/background-jobs/host/processor-host')
const { startDispatcher } = require('@/lib/background-jobs/host/job-dispatcher') as typeof import('@/lib/background-jobs/host/job-dispatcher')

const { logger } = require('@/lib/logger') as typeof import('@/lib/logger')

const migrationsPending = jest.mocked(startupState.areStartupMigrationsPending)

describe('ensureProcessorRunning during start-up', () => {
  const savedPepper = process.env.ENCRYPTION_MASTER_PEPPER
  const savedChildFlag = process.env.QUILLTAP_JOB_CHILD

  beforeEach(() => {
    forkSpy.mockClear()
    jest.mocked(startDispatcher).mockClear()
    migrationsPending.mockReset()
    process.env.ENCRYPTION_MASTER_PEPPER = 'test-pepper'
    delete process.env.QUILLTAP_JOB_CHILD
    // The host keeps its state on the process; start each case with no child.
    delete (globalThis as { __quilltapJobHost?: unknown }).__quilltapJobHost
  })

  afterAll(() => {
    if (savedPepper === undefined) delete process.env.ENCRYPTION_MASTER_PEPPER
    else process.env.ENCRYPTION_MASTER_PEPPER = savedPepper
    if (savedChildFlag === undefined) delete process.env.QUILLTAP_JOB_CHILD
    else process.env.QUILLTAP_JOB_CHILD = savedChildFlag
    forkSpy.mockRestore()
  })

  it('does not fork the child while start-up has not run its migrations', () => {
    migrationsPending.mockReturnValue(true)

    host.ensureProcessorRunning()

    expect(forkSpy).not.toHaveBeenCalled()
    expect(startDispatcher).not.toHaveBeenCalled()
  })

  it('forks the child at the next start once the migrations have run', () => {
    migrationsPending.mockReturnValue(true)
    host.ensureProcessorRunning()
    expect(forkSpy).not.toHaveBeenCalled()

    migrationsPending.mockReturnValue(false)
    host.ensureProcessorRunning()

    expect(forkSpy).toHaveBeenCalledTimes(1)
    expect(startDispatcher).toHaveBeenCalledTimes(1)
  })

  it('logs the shape of a malformed child message, never its values', () => {
    migrationsPending.mockReturnValue(false)
    host.ensureProcessorRunning()
    const child = forkSpy.mock.results[0].value as FakeChild

    child.emit('message', { type: 'no-such-type', body: 'a lighthouse with a green door' })

    expect(logger.warn).toHaveBeenCalledWith('Child sent malformed IPC message', {
      messageType: 'no-such-type',
      keys: ['type', 'body'],
    })
    expect(JSON.stringify(jest.mocked(logger.warn).mock.calls)).not.toContain('lighthouse')
  })

  it('forks the child straight away in a process whose start-up is past its migrations', () => {
    migrationsPending.mockReturnValue(false)

    host.ensureProcessorRunning()

    expect(forkSpy).toHaveBeenCalledTimes(1)
  })
})
