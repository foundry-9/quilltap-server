/**
 * `warnIfLentModulesDiffer` (lib/plugins/loader.ts): before the first plugin
 * load, an ES-module host checks that plugins are lent its very own copy of
 * each package it holds (`checkLentModuleIdentity`, proved against real Node
 * processes in `__tests__/integration/lib/plugins/lent-zod-boundary.integration.test.ts`).
 * A different copy is one warning, naming the module, both files and the
 * Node version, once per module per process; it never throws.
 */

jest.mock('@/lib/logger', () => {
  const log = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() }
  log.child.mockReturnValue(log)
  return { logger: log }
})

jest.mock('@/lib/cli-core/plugins/load-module', () => ({
  ...jest.requireActual('@/lib/cli-core/plugins/load-module'),
  checkLentModuleIdentity: jest.fn(),
}))

import { checkLentModuleIdentity } from '@/lib/cli-core/plugins/load-module'
import { logger } from '@/lib/logger'
import { warnIfLentModulesDiffer } from '@/lib/plugins/loader'

const esmHost = () => ({ [Symbol.toStringTag]: 'Module', z: {} })

describe('warnIfLentModulesDiffer', () => {
  beforeEach(() => jest.clearAllMocks())

  it('warns once per module, with both files and the Node version, when plugins would get another copy', () => {
    jest.mocked(checkLentModuleIdentity).mockReturnValue({
      request: 'pkg-a',
      lentPath: '/app/node_modules/pkg-a/index.cjs',
      hostPath: '/app/node_modules/pkg-a/index.js',
      identical: false,
    })

    warnIfLentModulesDiffer([['pkg-a', esmHost()]])
    warnIfLentModulesDiffer([['pkg-a', esmHost()]])

    expect(checkLentModuleIdentity).toHaveBeenCalledTimes(1)
    expect(checkLentModuleIdentity).toHaveBeenCalledWith('pkg-a', expect.anything(), { hostFormat: 'esm' })
    expect(logger.warn).toHaveBeenCalledTimes(1)
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('different copy'),
      expect.objectContaining({
        module: 'pkg-a',
        lentPath: '/app/node_modules/pkg-a/index.cjs',
        hostPath: '/app/node_modules/pkg-a/index.js',
        nodeVersion: process.version,
      }),
    )
  })

  it('stays quiet when plugins get the host\'s own copy', () => {
    jest.mocked(checkLentModuleIdentity).mockReturnValue({
      request: 'pkg-b',
      lentPath: '/app/node_modules/pkg-b/index.js',
      hostPath: '/app/node_modules/pkg-b/index.js',
      identical: true,
    })

    warnIfLentModulesDiffer([['pkg-b', esmHost()]])

    expect(logger.warn).not.toHaveBeenCalled()
  })

  it('checks nothing for a CommonJS host, which lends by ordinary resolution', () => {
    warnIfLentModulesDiffer([['pkg-c', { z: {} }]])
    expect(checkLentModuleIdentity).not.toHaveBeenCalled()
  })

  it('never throws: a failed check is a warning', () => {
    jest.mocked(checkLentModuleIdentity).mockImplementation(() => {
      throw new Error('no copy')
    })

    expect(() => warnIfLentModulesDiffer([['pkg-d', esmHost()]])).not.toThrow()
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Could not check'),
      expect.objectContaining({ module: 'pkg-d', error: 'no copy' }),
    )
  })
})
