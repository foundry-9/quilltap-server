/**
 * @jest-environment node
 *
 * The start-up trace writes one debug line per start-up block: through the
 * logger it is given, or, before `register()` has loaded the logger, to the
 * console under the logger's own `LOG_LEVEL` rule.
 */

import { STARTUP_TRACE_MESSAGE, startupTrace } from '@/lib/startup/startup-trace'

describe('startupTrace', () => {
  const originalLevel = process.env.LOG_LEVEL
  let consoleDebug: jest.SpyInstance

  beforeEach(() => {
    consoleDebug = jest.spyOn(console, 'debug').mockImplementation(() => undefined)
  })

  afterEach(() => {
    consoleDebug.mockRestore()
    if (originalLevel === undefined) {
      delete process.env.LOG_LEVEL
    } else {
      process.env.LOG_LEVEL = originalLevel
    }
  })

  it('writes through the logger it is given, at debug, naming the id', () => {
    const logger = { debug: jest.fn() }
    process.env.LOG_LEVEL = 'error'

    startupTrace('run-migrations', logger)

    expect(logger.debug).toHaveBeenCalledTimes(1)
    expect(logger.debug).toHaveBeenCalledWith(STARTUP_TRACE_MESSAGE, {
      context: 'startup.trace',
      id: 'run-migrations',
    })
    expect(consoleDebug).not.toHaveBeenCalled()
  })

  it.each(['debug', 'trace'])('writes to the console without a logger when LOG_LEVEL is %s', (level) => {
    process.env.LOG_LEVEL = level

    startupTrace('provision-db-key')

    expect(consoleDebug).toHaveBeenCalledTimes(1)
    expect(consoleDebug).toHaveBeenCalledWith(`[startup] ${STARTUP_TRACE_MESSAGE}: provision-db-key`)
  })

  it.each(['info', 'warn', 'error'])('writes nothing without a logger when LOG_LEVEL is %s', (level) => {
    process.env.LOG_LEVEL = level

    startupTrace('provision-db-key')

    expect(consoleDebug).not.toHaveBeenCalled()
  })

  it('writes nothing without a logger when LOG_LEVEL is unset (info)', () => {
    delete process.env.LOG_LEVEL

    startupTrace('materialize-cloud-files')

    expect(consoleDebug).not.toHaveBeenCalled()
  })

  it('reads LOG_LEVEL at the call, not at load', () => {
    process.env.LOG_LEVEL = 'info'
    startupTrace('boot-progress')
    process.env.LOG_LEVEL = 'debug'
    startupTrace('boot-progress')

    expect(consoleDebug).toHaveBeenCalledTimes(1)
  })
})
