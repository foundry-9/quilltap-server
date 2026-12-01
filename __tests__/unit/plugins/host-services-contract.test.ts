/**
 * @jest-environment node
 */

/**
 * One definition of what the host provides to plugins.
 *
 * A plugin is bundled with its own copy of the plugin SDK, so the host cannot
 * hand it anything through a module variable: the two never share a module
 * instance. The host's services — a logger into Quilltap's own log, and the
 * application version — travel on `globalThis` instead.
 *
 * That contract used to exist only as two key names, written out separately in
 * `@quilltap/plugin-utils` (the reader) and in the host (the writer), each with
 * its own copy of the logger type. It is now defined once, in
 * `@quilltap/plugin-types` (`common/host-services.ts`), and this suite holds
 * three things about it:
 *
 *   - **the wire format** — the key names are pinned here as literals, because
 *     every plugin already built reads them through the copy of plugin-utils
 *     it was bundled with, and an older host writes them. Changing one cuts
 *     those plugins off from the log and the version without any error.
 *   - **the round trip** — what the host provides is what plugin-utils reads.
 *   - **one door** — the names appear in one source file, the host provides
 *     its services from one module, and the host does not import plugin-utils
 *     (a plugin-side helper library) to do it.
 */

import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import {
  provideHostServices,
  readHostServices,
  withdrawHostServices,
} from '@quilltap/plugin-types'
import {
  __clearCoreLoggerFactory,
  __clearQuilltapVersion,
  __injectCoreLoggerFactory,
  __injectQuilltapVersion,
  createPluginLogger,
  getQuilltapUserAgent,
  getQuilltapVersion,
  hasCoreLogger,
} from '@quilltap/plugin-utils'
import {
  provideHostServicesToPlugins,
  withdrawHostServicesFromPlugins,
} from '@/lib/plugins/host-services'
import { logger } from '@/lib/logger'
import packageJson from '@/package.json'

// The wire format. Literals on purpose: see the note at the top.
const LOGGER_KEY = '__quilltap_logger_factory'
const VERSION_KEY = '__quilltap_app_version'

const globals = globalThis as unknown as Record<string, unknown>

const hostLog = {
  debug: jest.spyOn(logger, 'debug').mockImplementation(() => {}),
  info: jest.spyOn(logger, 'info').mockImplementation(() => {}),
}

afterEach(() => {
  withdrawHostServices()
  jest.clearAllMocks()
})

afterAll(() => {
  jest.restoreAllMocks()
})

describe('host services: wire format', () => {
  it('the host writes the two keys every built plugin reads', () => {
    provideHostServicesToPlugins()

    expect(typeof globals[LOGGER_KEY]).toBe('function')
    expect(globals[VERSION_KEY]).toBe(packageJson.version)
  })

  it('withdrawing leaves both keys undefined', () => {
    provideHostServicesToPlugins()
    withdrawHostServicesFromPlugins()

    expect(globals[LOGGER_KEY]).toBeUndefined()
    expect(globals[VERSION_KEY]).toBeUndefined()
  })

  it('a plugin reads what an older host wrote by hand', () => {
    const factory = jest.fn()
    globals[LOGGER_KEY] = factory
    globals[VERSION_KEY] = '4.0.0'

    expect(readHostServices()).toEqual({ createLogger: factory, appVersion: '4.0.0' })
    expect(hasCoreLogger()).toBe(true)
    expect(getQuilltapVersion()).toBe('4.0.0')
  })

  it('a malformed value is treated as a missing service', () => {
    globals[LOGGER_KEY] = 'not a function'
    globals[VERSION_KEY] = 42

    expect(readHostServices()).toEqual({})
    expect(hasCoreLogger()).toBe(false)
    expect(getQuilltapVersion()).toBe('unknown')
  })
})

describe('host services: round trip', () => {
  it('a plugin logger writes into the host log, tagged with the plugin name', () => {
    provideHostServicesToPlugins()
    jest.clearAllMocks()

    createPluginLogger('qtap-plugin-example').info('provider ready', { model: 'm-1' })

    expect(hostLog.info).toHaveBeenCalledTimes(1)
    expect(hostLog.info).toHaveBeenCalledWith(
      'provider ready',
      expect.objectContaining({ plugin: 'qtap-plugin-example', module: 'plugin', model: 'm-1' })
    )
  })

  it('a plugin sees the application version', () => {
    provideHostServicesToPlugins()

    expect(getQuilltapVersion()).toBe(packageJson.version)
    expect(getQuilltapUserAgent()).toBe(`Quilltap/${packageJson.version}`)
  })

  it('outside the host a plugin falls back: console logger, unknown version', () => {
    expect(readHostServices()).toEqual({})
    expect(hasCoreLogger()).toBe(false)
    expect(getQuilltapVersion()).toBe('unknown')

    const fallback = createPluginLogger('qtap-plugin-example', 'error')
    fallback.info('goes nowhere at this level')
    expect(hostLog.info).not.toHaveBeenCalled()
  })

  it('provideHostServices touches only the services it is given', () => {
    const factory = jest.fn()
    provideHostServices({ createLogger: factory, appVersion: '1.0.0' })

    provideHostServices({ appVersion: '2.0.0' })
    expect(readHostServices()).toEqual({ createLogger: factory, appVersion: '2.0.0' })

    provideHostServices({ createLogger: undefined })
    expect(readHostServices()).toEqual({ appVersion: '2.0.0' })
  })

  it('the deprecated plugin-utils injectors still go through the same contract', () => {
    const factory = jest.fn()

    __injectCoreLoggerFactory(factory)
    __injectQuilltapVersion('9.9.9')
    expect(readHostServices()).toEqual({ createLogger: factory, appVersion: '9.9.9' })
    expect(globals[LOGGER_KEY]).toBe(factory)
    expect(globals[VERSION_KEY]).toBe('9.9.9')

    __clearCoreLoggerFactory()
    __clearQuilltapVersion()
    expect(readHostServices()).toEqual({})
  })
})

// ---------------------------------------------------------------------------
// One door
// ---------------------------------------------------------------------------

const ROOT = path.resolve(__dirname, '../../..')
const DEFINITION = path.join('packages', 'plugin-types', 'src', 'common', 'host-services.ts')
const HOST_DOOR = path.join('lib', 'plugins', 'host-services.ts')
const HOST_DIRS = ['app', 'components', 'hooks', 'lib']

function walk(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
      walk(full, out)
    } else if (/\.tsx?$/.test(entry.name)) {
      out.push(full)
    }
  }
  return out
}

const hostFiles = HOST_DIRS.flatMap((dir) => walk(path.join(ROOT, dir)))
const sdkFiles = [
  ...walk(path.join(ROOT, 'packages', 'plugin-types', 'src')),
  ...walk(path.join(ROOT, 'packages', 'plugin-utils', 'src')),
]
// Plugin sources only; the built `index.js` bundles carry an inlined copy of
// the SDK and are not `.ts`.
const pluginFiles = walk(path.join(ROOT, 'plugins', 'dist'))

function relative(file: string): string {
  return path.relative(ROOT, file)
}

describe('host services: one door', () => {
  it('finds the sources it is meant to scan', () => {
    expect(hostFiles.length).toBeGreaterThan(500)
    expect(sdkFiles.map(relative)).toContain(DEFINITION)
    expect(hostFiles.map(relative)).toContain(HOST_DOOR)
    expect(pluginFiles.length).toBeGreaterThan(30)
  })

  it('the key names are written in exactly one source file', () => {
    const holders = [...hostFiles, ...sdkFiles, ...pluginFiles]
      .filter((file) => {
        const source = fs.readFileSync(file, 'utf8')
        return source.includes(LOGGER_KEY) || source.includes(VERSION_KEY)
      })
      .map(relative)

    expect(holders).toEqual([DEFINITION])
  })

  it('only lib/plugins/host-services.ts provides or withdraws host services', () => {
    const CALL = /\b(provideHostServices|withdrawHostServices)\s*\(/
    const callers = hostFiles
      .filter((file) => CALL.test(fs.readFileSync(file, 'utf8')))
      .map(relative)

    expect(callers).toEqual([HOST_DOOR])
  })

  it('the host does not import @quilltap/plugin-utils', () => {
    const importers = hostFiles
      .filter((file) => {
        const source = fs.readFileSync(file, 'utf8')
        if (!source.includes('@quilltap/plugin-utils')) return false
        // The compiler's own scanner, so a mention in a comment does not count.
        return ts
          .preProcessFile(source, true, true)
          .importedFiles.some(({ fileName }) => /^@quilltap\/plugin-utils(\/|$)/.test(fileName))
      })
      .map(relative)

    expect(importers).toEqual([])
  })
})
