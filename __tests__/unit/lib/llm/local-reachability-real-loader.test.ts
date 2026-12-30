/**
 * Repeated `refreshLocalReachability` calls inside `PLUGIN_CHOICES_RETRY_MS`
 * of a failed load do not trigger a second plugin scan through the real loader
 * (#1470).
 */

import fs from 'node:fs'
import fsPromises from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  })
  return { logger: makeLogger() }
})

jest.mock('@/lib/paths', () => ({
  ...jest.requireActual('@/lib/paths'),
  getNpmPluginsDir: jest.fn(),
  getDevPluginsDir: jest.fn(),
}))

jest.mock('@/lib/cli-core/plugins/load-module', () => {
  const actual = jest.requireActual('@/lib/cli-core/plugins/load-module')
  const nodeOs = require('node:os') as typeof import('node:os')
  const nodePath = require('node:path') as typeof import('node:path')
  return {
    ...actual,
    bundledPluginsDir: () => nodePath.join(nodeOs.tmpdir(), 'qt-local-reachability-real-no-bundled'),
  }
})

jest.mock('@/lib/file-storage/manager', () => ({
  fileStorageManager: { initialize: jest.fn(async () => undefined) },
}))

jest.mock('@/lib/themes/theme-registry', () => ({
  initializeThemeRegistry: jest.fn(async () => undefined),
  themeRegistry: { reset: jest.fn() },
}))

import { stampManifest } from '@quilltap/plugin-sdk'
import * as paths from '@/lib/paths'
import { clearLocalReachabilityCache, refreshLocalReachability } from '@/lib/llm/local-reachability'
import {
  initializePlugins,
  isPluginSystemInitialized,
  PLUGIN_CHOICES_RETRY_MS,
  resetPluginSystem,
} from '@/lib/plugins/loader'
import { setLocalProviders } from '@/lib/plugins/provider-locality'
import { useFakeRepositories } from '../../../helpers/fake-repositories'

let root: string
let npmDir: string
let devDir: string

beforeEach(() => {
  jest.clearAllMocks()
  clearLocalReachabilityCache()
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'qt-local-reachability-real-')))
  npmDir = path.join(root, 'p', 'npm')
  devDir = path.join(root, 'p', 'dev')
  fs.mkdirSync(npmDir, { recursive: true })
  fs.mkdirSync(devDir, { recursive: true })

  jest.mocked(paths.getNpmPluginsDir).mockReturnValue(npmDir)
  jest.mocked(paths.getDevPluginsDir).mockReturnValue(devDir)

  const fake = useFakeRepositories({
    promptTemplates: {
      seedSamplePrompts: async () => undefined,
    },
  })
  fake.failReads('pluginConfigs', 'findEnablementChoicesOrThrow')

  resetPluginSystem()
  // Simulate a local provider known from before the failed reload so
  // `refreshLocalReachability` enters the probe path.
  setLocalProviders(['OLLAMA'])
})

afterEach(() => {
  jest.restoreAllMocks()
  fs.rmSync(root, { recursive: true, force: true })
})

describe('refreshLocalReachability with the real loader (#1470)', () => {
  it('two calls inside PLUGIN_CHOICES_RETRY_MS of a failed load cause only one plugin scan', async () => {
    expect(isPluginSystemInitialized()).toBe(false)

    const realReaddir = fsPromises.readdir.bind(fsPromises)
    let npmScans = 0
    jest.spyOn(fsPromises, 'readdir').mockImplementation((async (target: fs.PathLike, options?: unknown) => {
      if (String(target) === npmDir) {
        npmScans++
      }
      return realReaddir(target, options as never)
    }) as typeof fsPromises.readdir)

    const profileA = { provider: 'OLLAMA', baseUrl: 'http://localhost:11434', apiKeyId: null }
    const profileB = { provider: 'OLLAMA', baseUrl: 'http://localhost:11435', apiKeyId: null }

    await refreshLocalReachability(profileA)
    expect(npmScans).toBe(1)

    await refreshLocalReachability(profileB)
    expect(npmScans).toBe(1)
  })

  it('after a first load that failed at the choices, refreshLocalReachability retries after PLUGIN_CHOICES_RETRY_MS and calls validateApiKey (#1471)', async () => {
    resetPluginSystem()

    const pluginDir = path.join(npmDir, 'qtap-plugin-reed')
    fs.mkdirSync(pluginDir, { recursive: true })
    const validateLog = path.join(pluginDir, 'validated.log')
    const manifest = stampManifest({
      name: 'qtap-plugin-reed',
      title: 'Reed Local Provider',
      description: 'Fixture local provider plugin',
      version: '1.0.0',
      author: { name: 'Test Author' },
      license: 'MIT',
      capabilities: ['LLM_PROVIDER'],
      category: 'PROVIDER',
      main: 'index.js',
      enabledByDefault: true,
      providerConfig: {
        providerName: 'REED',
        displayName: 'Reed',
        description: 'Fixture local model server',
        abbreviation: 'REE',
        requiresApiKey: false,
        requiresBaseUrl: true,
        runsLocally: true,
      },
    })
    fs.writeFileSync(path.join(pluginDir, 'manifest.json'), JSON.stringify(manifest))
    fs.writeFileSync(
      path.join(pluginDir, 'package.json'),
      JSON.stringify({ name: 'qtap-plugin-reed', version: '1.0.0', main: 'index.js' }),
    )
    fs.writeFileSync(
      path.join(pluginDir, 'index.js'),
      `const fs = require('node:fs');
module.exports = {
  plugin: {
    metadata: {
      providerName: 'REED',
      displayName: 'Reed',
      description: 'Fixture local model server',
      abbreviation: 'REE',
    },
    config: { requiresApiKey: false, requiresBaseUrl: true },
    validateApiKey: async (_key, baseUrl) => {
      fs.appendFileSync(${JSON.stringify(validateLog)}, String(baseUrl) + '\\n');
      return true;
    },
    text: {
      capabilities: { chat: true, streaming: false, tools: false, vision: false },
      createProvider: () => ({ sendMessage: async () => ({ content: '' }) }),
      getAvailableModels: async () => ['reed-1'],
    },
  },
};
`,
    )

    let nowMs = 3_000_000
    jest.spyOn(Date, 'now').mockImplementation(() => nowMs)

    const realReaddir = fsPromises.readdir.bind(fsPromises)
    let npmScans = 0
    jest.spyOn(fsPromises, 'readdir').mockImplementation((async (target: fs.PathLike, options?: unknown) => {
      if (String(target) === npmDir) {
        npmScans++
      }
      return realReaddir(target, options as never)
    }) as typeof fsPromises.readdir)

    const first = await initializePlugins()
    expect(first.kind).toBe('themesOnly')
    expect(npmScans).toBe(1)

    nowMs += PLUGIN_CHOICES_RETRY_MS + 1
    useFakeRepositories({
      pluginConfigs: {
        findEnablementChoicesOrThrow: async () => [],
      },
      promptTemplates: {
        seedSamplePrompts: async () => undefined,
      },
    })

    const reachable = await refreshLocalReachability({
      provider: 'REED',
      baseUrl: 'http://localhost:11434',
      apiKeyId: null,
    })

    expect(npmScans).toBe(2)
    expect(reachable).toBe(true)
    expect(fs.existsSync(validateLog)).toBe(true)
    expect(fs.readFileSync(validateLog, 'utf-8').trim()).toBe('http://localhost:11434')
  })
})
