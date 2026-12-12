/**
 * @jest-environment node
 */

/**
 * What the host gives a plugin, through the plugin SDK
 * (refactor-4-17-plugin-contract.md §5.1, §7 Phase 5; the rules of
 * host-services-contract.test.ts, for `@quilltap/plugin-sdk`).
 *
 * - **The wire format.** The SDK's contract travels under the same two
 *   `globalThis` keys as the retired contract-0 packages', pinned here as
 *   literals: the host writes them once and every built plugin reads them. A
 *   third key, the reserved tool-name check (Phase 6, §5.8), is the SDK's
 *   alone.
 * - **The round trip.** What the host provides (`lib/plugins/host-services.ts`)
 *   is what the SDK's runtime reads: the plugin logger writes into the host
 *   log, and the plugin sees the application version.
 * - **The test host.** `createTestHost()` from `/testing` stands in for the
 *   host the same way, and withdraws cleanly.
 * - **One door in the SDK.** The key names are written in one SDK file.
 */

import fs from 'node:fs'
import path from 'node:path'
import { provideHostServices, readHostServices, withdrawHostServices } from '@quilltap/plugin-sdk'
import {
  createPluginLogger,
  getQuilltapUserAgent,
  getQuilltapVersion,
  hasCoreLogger,
  isReservedToolName,
} from '@quilltap/plugin-sdk/runtime'
import { createTestHost } from '@quilltap/plugin-sdk/testing'
import { provideHostServicesToPlugins } from '@/lib/plugins/host-services'
import { logger } from '@/lib/logger'
import packageJson from '@/package.json'
import { listSourceFiles, REPO_ROOT } from '../../helpers/source-tree'

const LOGGER_KEY = '__quilltap_logger_factory'
const VERSION_KEY = '__quilltap_app_version'
const RESERVED_KEY = '__quilltap_is_reserved_tool_name'
const SAFE_FETCH_KEY = '__quilltap_safe_fetch'

const globals = globalThis as unknown as Record<string, unknown>

const hostInfo = jest.spyOn(logger, 'info').mockImplementation(() => {})
jest.spyOn(logger, 'debug').mockImplementation(() => {})

afterEach(() => {
  withdrawHostServices()
  jest.clearAllMocks()
})

afterAll(() => {
  jest.restoreAllMocks()
})

describe('SDK host services: wire format', () => {
  it('the host writes the keys the SDK reads', () => {
    provideHostServicesToPlugins()

    expect(typeof globals[LOGGER_KEY]).toBe('function')
    expect(globals[VERSION_KEY]).toBe(packageJson.version)
    expect(typeof globals[RESERVED_KEY]).toBe('function')
    expect(typeof globals[SAFE_FETCH_KEY]).toBe('function')
    expect(readHostServices()).toEqual({
      createLogger: globals[LOGGER_KEY],
      appVersion: packageJson.version,
      isReservedToolName: globals[RESERVED_KEY],
      safeFetch: globals[SAFE_FETCH_KEY],
    })
  })

  it('the SDK reads what any host wrote by hand under those keys', () => {
    const factory = jest.fn()
    globals[LOGGER_KEY] = factory
    globals[VERSION_KEY] = '4.0.0'

    expect(readHostServices()).toEqual({ createLogger: factory, appVersion: '4.0.0' })
    expect(hasCoreLogger()).toBe(true)
    expect(getQuilltapVersion()).toBe('4.0.0')
  })

  it('a malformed value is a missing service', () => {
    globals[LOGGER_KEY] = 'not a function'
    globals[VERSION_KEY] = 42

    expect(readHostServices()).toEqual({})
    expect(getQuilltapVersion()).toBe('unknown')
  })

  it('provideHostServices touches only the services it is given', () => {
    const factory = jest.fn()
    provideHostServices({ createLogger: factory, appVersion: '1.0.0' })
    provideHostServices({ appVersion: '2.0.0' })
    expect(readHostServices()).toEqual({ createLogger: factory, appVersion: '2.0.0' })
  })
})

describe('SDK host services: round trip', () => {
  it('a plugin logger writes into the host log, tagged with the plugin name', () => {
    provideHostServicesToPlugins()
    jest.clearAllMocks()

    createPluginLogger('qtap-plugin-example').info('provider ready', { model: 'm-1' })

    expect(hostInfo).toHaveBeenCalledWith(
      'provider ready',
      expect.objectContaining({ plugin: 'qtap-plugin-example', module: 'plugin', model: 'm-1' }),
    )
  })

  it('a plugin sees the application version', () => {
    provideHostServicesToPlugins()

    expect(getQuilltapVersion()).toBe(packageJson.version)
    expect(getQuilltapUserAgent()).toBe(`Quilltap/${packageJson.version}`)
  })
})

describe('SDK host services: reserved tool names (§5.8)', () => {
  it('a plugin asks the host, which answers from its own list', () => {
    provideHostServicesToPlugins()

    expect(isReservedToolName('search')).toBe(true)
    expect(isReservedToolName('attach_image')).toBe(true)
    expect(isReservedToolName('curl')).toBe(false)
  })

  it('reads a check any host wrote by hand under its key', () => {
    globals[RESERVED_KEY] = (name: string) => name === 'held'
    expect(isReservedToolName('held')).toBe(true)
    expect(isReservedToolName('free')).toBe(false)
  })

  it('outside Quilltap, or under an older host, nothing is reserved', () => {
    expect(readHostServices().isReservedToolName).toBeUndefined()
    expect(isReservedToolName('search')).toBe(false)

    globals[RESERVED_KEY] = ['search']
    expect(readHostServices()).toEqual({})
    expect(isReservedToolName('search')).toBe(false)
  })
})

describe('the test host', () => {
  it('answers isReservedToolName from the list it is given', () => {
    const host = createTestHost({ reservedToolNames: ['search'] })
    expect(isReservedToolName('search')).toBe(true)
    expect(isReservedToolName('mcp_search')).toBe(false)
    host.withdraw()
    expect(isReservedToolName('search')).toBe(false)
  })

  it('records what a plugin logs and reports its version, then withdraws', () => {
    const host = createTestHost({ appVersion: '9.9.9' })

    createPluginLogger('qtap-plugin-example').child({ call: 'x' }).warn('slow answer', { ms: 900 })

    expect(getQuilltapVersion()).toBe('9.9.9')
    expect(host.log).toEqual([
      {
        plugin: 'qtap-plugin-example',
        level: 'warn',
        message: 'slow answer',
        context: { plugin: 'qtap-plugin-example', module: 'plugin', call: 'x', ms: 900 },
      },
    ])

    host.withdraw()
    expect(readHostServices()).toEqual({})
  })
})

describe('SDK host services: one door', () => {
  it('the key names are written in exactly one SDK source file', () => {
    const holders = listSourceFiles({ roots: ['packages/plugin-sdk/src'] }).filter((rel) => {
      const text = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8')
      return (
        text.includes(LOGGER_KEY) ||
        text.includes(VERSION_KEY) ||
        text.includes(RESERVED_KEY) ||
        text.includes(SAFE_FETCH_KEY)
      )
    })
    expect(holders).toEqual(['packages/plugin-sdk/src/contract/host-services.ts'])
  })
})
