/**
 * @jest-environment node
 *
 * The in-tree build of the bundled plugins (refactor-4-17-first-party-plugins.md
 * §5.1–§5.3, #528): the import guard, the node_modules refusal, `--check`, the
 * manifest stamp, the host-imported plugin's SDK rule, `VENDOR_PACKAGES`
 * against the root dependencies, `plugins/tsconfig.json` against Jest's
 * mapping, and no per-plugin build files left behind.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  assertHostImportedBundles,
  buildBundledPlugins,
  checkPluginImport,
  CONTRACT_EXTERNALS,
  discoverBundledPlugins,
  hostPluginVersion,
  LEGACY_SDK_SOURCES,
  PluginBuildError,
  pluginSdkMode,
  REPO_ROOT,
  stampManifestText,
  VENDOR_PACKAGES,
} from '../../../scripts/lib/plugin-build'
import { CONTRACT_VERSION, HOST_PROVIDED_MODULES, SDK_VERSION } from '@quilltap/plugin-sdk'
import { MOVED_BUNDLED_PLUGINS } from '../../helpers/moved-bundled-plugins'

const silent = () => undefined

/** A scratch repository: a root package.json and the given plugins' files. */
function scratchTree(version: string, plugins: Record<string, Record<string, string>>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-plugin-build-'))
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'scratch', version }))
  for (const [dir, files] of Object.entries(plugins)) {
    const pluginDir = path.join(root, 'plugins', 'dist', dir)
    fs.mkdirSync(pluginDir, { recursive: true })
    for (const [name, text] of Object.entries(files)) {
      fs.writeFileSync(path.join(pluginDir, name), text)
    }
  }
  return root
}

function manifest(name: string, version = '1.0.0'): string {
  return `${JSON.stringify({ name, version, main: 'index.js' }, null, 2)}\n`
}

const roots: string[] = []
function tree(version: string, plugins: Record<string, Record<string, string>>): string {
  const root = scratchTree(version, plugins)
  roots.push(root)
  return root
}

afterAll(() => {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true })
})

describe('the import guard', () => {
  const pluginPath = path.join(REPO_ROOT, 'plugins/dist/qtap-plugin-openai')

  it('allows built-ins, lent modules, SDK names and the plugin’s own vendor packages', () => {
    for (const specifier of ['node:fs', 'fs', 'zod', 'zod/v4', 'react/jsx-runtime', '@quilltap/plugin-utils/tools', 'openai/resources']) {
      expect(checkPluginImport('qtap-plugin-openai', specifier, pluginPath, pluginPath)).toBeNull()
    }
  })

  it('refuses a package the plugin does not declare', () => {
    expect(checkPluginImport('qtap-plugin-openai', '@anthropic-ai/sdk', pluginPath, pluginPath)).toMatch(/VENDOR_PACKAGES/)
    expect(checkPluginImport('qtap-plugin-curl', 'openai', pluginPath, pluginPath)).toMatch(/VENDOR_PACKAGES/)
  })

  it('refuses a relative import that leaves the plugin’s directory', () => {
    expect(checkPluginImport('qtap-plugin-openai', '../../../lib/logger', pluginPath, pluginPath)).toMatch(/outside its own directory/)
    expect(checkPluginImport('qtap-plugin-openai', './provider', pluginPath, pluginPath)).toBeNull()
  })

  it('fails a build whose plugin imports an undeclared package', async () => {
    const root = tree('1.2.3', {
      'qtap-plugin-sample': {
        'manifest.json': manifest('qtap-plugin-sample'),
        'index.ts': "import leftPad from 'left-pad'\nexport const x = leftPad('a', 2)\n",
      },
    })
    await expect(buildBundledPlugins({ root, skipTypecheck: true, check: true, log: silent })).rejects.toThrow(
      /qtap-plugin-sample imports "left-pad"/,
    )
  })

  it('fails a build whose plugin reaches outside its directory', async () => {
    const root = tree('1.2.3', {
      'qtap-plugin-sample': {
        'manifest.json': manifest('qtap-plugin-sample'),
        'index.ts': "export { y } from '../qtap-plugin-other/thing'\n",
      },
      'qtap-plugin-other': {
        'manifest.json': manifest('qtap-plugin-other'),
        'index.ts': 'export const z = 1\n',
        'thing.ts': 'export const y = 2\n',
      },
    })
    await expect(buildBundledPlugins({ root, skipTypecheck: true, check: true, log: silent })).rejects.toThrow(
      /outside its own directory/,
    )
  })
})

describe('the node_modules refusal', () => {
  it('refuses to build while a per-plugin node_modules exists, naming the fix', async () => {
    const root = tree('1.2.3', {
      'qtap-plugin-sample': { 'manifest.json': manifest('qtap-plugin-sample'), 'index.ts': 'export const x = 1\n' },
    })
    fs.mkdirSync(path.join(root, 'plugins/dist/qtap-plugin-sample/node_modules'))
    const build = buildBundledPlugins({ root, skipTypecheck: true, log: silent })
    await expect(build).rejects.toBeInstanceOf(PluginBuildError)
    await expect(buildBundledPlugins({ root, skipTypecheck: true, log: silent })).rejects.toThrow(
      /plugins\/dist\/qtap-plugin-sample\/node_modules[\s\S]*rm -rf plugins\/dist\/\*\/node_modules/,
    )
    expect(fs.existsSync(path.join(root, 'plugins/dist/qtap-plugin-sample/index.js'))).toBe(false)
  })
})

describe('the build and --check', () => {
  it('writes each bundle and stamps each manifest with the host X.Y.Z', async () => {
    const root = tree('7.8.9-dev.3', {
      'qtap-plugin-sample': {
        'manifest.json': manifest('qtap-plugin-sample', '1.0.41'),
        'index.ts': "import m from './manifest.json'\nexport const version = m.version\n",
      },
    })
    const result = await buildBundledPlugins({ root, skipTypecheck: true, log: silent })
    expect(result.changed).toEqual([
      'plugins/dist/qtap-plugin-sample/index.js',
      'plugins/dist/qtap-plugin-sample/manifest.json',
    ])
    const written = JSON.parse(fs.readFileSync(path.join(root, 'plugins/dist/qtap-plugin-sample/manifest.json'), 'utf-8'))
    expect(written.version).toBe('7.8.9')
    // A plugin that imports its manifest carries the stamped version.
    expect(fs.readFileSync(path.join(root, 'plugins/dist/qtap-plugin-sample/index.js'), 'utf-8')).toContain('"7.8.9"')
  })

  it('passes right after a build and names every stale file afterwards, writing nothing', async () => {
    const root = tree('2.0.0', {
      'qtap-plugin-a': { 'manifest.json': manifest('qtap-plugin-a'), 'index.ts': 'export const a = 1\n' },
      'qtap-plugin-b': { 'manifest.json': manifest('qtap-plugin-b'), 'index.ts': 'export const b = 2\n' },
    })
    await buildBundledPlugins({ root, skipTypecheck: true, log: silent })
    expect((await buildBundledPlugins({ root, skipTypecheck: true, check: true, log: silent })).changed).toEqual([])

    const bundle = path.join(root, 'plugins/dist/qtap-plugin-b/index.js')
    fs.appendFileSync(bundle, '// edited by hand\n')
    fs.writeFileSync(path.join(root, 'plugins/dist/qtap-plugin-a/manifest.json'), manifest('qtap-plugin-a', '0.0.1'))
    const before = fs.readFileSync(bundle, 'utf-8')

    const check = await buildBundledPlugins({ root, skipTypecheck: true, check: true, log: silent })
    expect(check.changed).toEqual([
      'plugins/dist/qtap-plugin-a/manifest.json',
      'plugins/dist/qtap-plugin-b/index.js',
    ])
    expect(fs.readFileSync(bundle, 'utf-8')).toBe(before)
  })

  it('builds only the named plugins with --only, and refuses an unknown one', async () => {
    const root = tree('2.0.0', {
      'qtap-plugin-a': { 'manifest.json': manifest('qtap-plugin-a'), 'index.ts': 'export const a = 1\n' },
      'qtap-plugin-b': { 'manifest.json': manifest('qtap-plugin-b'), 'index.ts': 'export const b = 2\n' },
    })
    const result = await buildBundledPlugins({ root, skipTypecheck: true, only: ['qtap-plugin-b'], log: silent })
    expect(result.plugins).toEqual(['qtap-plugin-b'])
    expect(fs.existsSync(path.join(root, 'plugins/dist/qtap-plugin-a/index.js'))).toBe(false)
    await expect(
      buildBundledPlugins({ root, skipTypecheck: true, only: ['qtap-plugin-c'], log: silent }),
    ).rejects.toThrow(/No bundled plugin named: qtap-plugin-c/)
  })

  it('stamps without changing the manifest’s format', () => {
    const text = manifest('qtap-plugin-x', '1.0.0')
    expect(stampManifestText(text, '4.17.0')).toBe(text.replace('"1.0.0"', '"4.17.0"'))
  })

  it('takes the host version without its prerelease suffix', () => {
    const root = tree('4.17.0-dev.42', {})
    expect(hostPluginVersion(root)).toBe('4.17.0')
  })
})

describe('the host-imported plugin', () => {
  it('fails when the built-in embeddings bundle requires the SDK at run time', () => {
    const bundle = 'plugins/dist/qtap-plugin-builtin-embeddings/index.js'
    expect(() => assertHostImportedBundles(new Map([[bundle, 'var x = require("@quilltap/plugin-sdk/runtime");']]))).toThrow(
      /qtap-plugin-builtin-embeddings/,
    )
    expect(() => assertHostImportedBundles(new Map([[bundle, 'var x = 1;']]))).not.toThrow()
  })

  it('holds for the committed bundle', () => {
    const bundle = 'plugins/dist/qtap-plugin-builtin-embeddings/index.js'
    const text = fs.readFileSync(path.join(REPO_ROOT, bundle), 'utf-8')
    expect(() => assertHostImportedBundles(new Map([[bundle, text]]))).not.toThrow()
  })
})

describe('the tree', () => {
  const rootPackage = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf-8')) as {
    dependencies?: Record<string, string>
    devDependencies?: Record<string, string>
  }

  it('lists only root dependencies in VENDOR_PACKAGES, for plugins that exist', () => {
    const rootDeps = new Set([...Object.keys(rootPackage.dependencies ?? {}), ...Object.keys(rootPackage.devDependencies ?? {})])
    const plugins = new Set(discoverBundledPlugins().map((plugin) => plugin.dir))
    for (const [dir, packages] of Object.entries(VENDOR_PACKAGES)) {
      expect(plugins.has(dir)).toBe(true)
      for (const name of packages) {
        expect({ dir, name, isRootDependency: rootDeps.has(name) }).toEqual({ dir, name, isRootDependency: true })
      }
    }
  })

  it('maps the SDK names in plugins/tsconfig.json exactly as jest.config.ts does', () => {
    const tsconfig = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'plugins/tsconfig.json'), 'utf-8')) as {
      compilerOptions: { paths: Record<string, string[]> }
    }
    const fromTsconfig = Object.entries(tsconfig.compilerOptions.paths)
      .map(([name, [target]]) => [name, path.relative(REPO_ROOT, path.resolve(REPO_ROOT, 'plugins', target))])
      .sort()

    const jestConfig = fs.readFileSync(path.join(REPO_ROOT, 'jest.config.ts'), 'utf-8')
    const fromJest = [...jestConfig.matchAll(/'\^(@quilltap\/plugin-(?:types|utils|sdk))(\/\(\.\*\)|\/[a-z-]+)?\$': '<rootDir>\/([^']+)'/g)]
      .map(([, name, subpath, target]) => [
        subpath === '/(.*)' ? `${name}/*` : `${name}${subpath ?? ''}`,
        target.replace('$1', '*'),
      ])
      // `/testing` is for a plugin's own tests and never lent, so a plugin's
      // source does not compile against it.
      .filter(([name]) => name !== '@quilltap/plugin-sdk/testing')
      .sort()

    // The legacy names (with subpaths) and the SDK's three lent entries.
    expect(fromJest).toHaveLength(7)
    expect(fromTsconfig).toEqual(fromJest)
    // esbuild's alias points the same names at the same sources.
    for (const [name, source] of Object.entries(LEGACY_SDK_SOURCES)) {
      expect(fromJest).toContainEqual([`${name}/*`, `${source}/*`])
    }
  })

  it('leaves no per-plugin package.json, esbuild.config.mjs or tsconfig.json in plugins/dist', () => {
    const leftovers = discoverBundledPlugins().flatMap((plugin) =>
      ['package.json', 'esbuild.config.mjs', 'tsconfig.json']
        .filter((file) => fs.existsSync(path.join(plugin.path, file)))
        .map((file) => `${plugin.dir}/${file}`),
    )
    expect(leftovers).toEqual([])
  })
})

describe('contract-1 mode (spec 2 Phase 6)', () => {
  const pluginPath = path.join(REPO_ROOT, 'plugins/dist/qtap-plugin-search-brave')

  it('reads a plugin’s mode from its imports, type-only ones included', () => {
    const root = tree('1.0.0', {
      'qtap-plugin-new': {
        'manifest.json': manifest('qtap-plugin-new'),
        'index.ts': "import type { SearchResult } from '@quilltap/plugin-sdk'\nexport const r: SearchResult[] = []\n",
      },
      'qtap-plugin-old': {
        'manifest.json': manifest('qtap-plugin-old'),
        'index.ts': "import { createConsoleLogger } from '@quilltap/plugin-utils'\nexport const l = createConsoleLogger\n",
      },
      'qtap-plugin-none': { 'manifest.json': manifest('qtap-plugin-none'), 'index.ts': 'export const n = 1\n' },
    })
    const modes = Object.fromEntries(discoverBundledPlugins(root).map((plugin) => [plugin.dir, pluginSdkMode(plugin)]))
    expect(modes).toEqual({ 'qtap-plugin-new': 'contract', 'qtap-plugin-none': 'legacy', 'qtap-plugin-old': 'legacy' })
  })

  it('refuses a plugin that imports both the SDK and a legacy package', async () => {
    const root = tree('1.0.0', {
      'qtap-plugin-mixed': {
        'manifest.json': manifest('qtap-plugin-mixed'),
        'index.ts': "import { callSignal } from '@quilltap/plugin-sdk/runtime'\nexport const s = callSignal\n",
        'other.ts': "import type { SearchResult } from '@quilltap/plugin-types'\nexport type R = SearchResult\n",
      },
    })
    await expect(buildBundledPlugins({ root, skipTypecheck: true, check: true, log: silent })).rejects.toThrow(
      /qtap-plugin-mixed mixes the plugin SDK and the legacy packages/,
    )
  })

  it('leaves the host-provided modules external and stamps the contract', async () => {
    const root = tree('3.4.5-dev.1', {
      'qtap-plugin-lent': {
        'manifest.json': manifest('qtap-plugin-lent', '0.0.1'),
        'index.ts': [
          "import { callBudgetMs } from '@quilltap/plugin-sdk/runtime'",
          "import { z } from 'zod'",
          "export const budget = callBudgetMs('search')",
          'export const schema = z.string()',
          '',
        ].join('\n'),
      },
    })
    await buildBundledPlugins({ root, skipTypecheck: true, log: silent })
    const bundle = fs.readFileSync(path.join(root, 'plugins/dist/qtap-plugin-lent/index.js'), 'utf-8')
    expect(bundle).toContain('require("@quilltap/plugin-sdk/runtime")')
    expect(bundle).toContain('require("zod")')
    expect(bundle).not.toMatch(/^\/\/ packages\//m)

    const written = JSON.parse(fs.readFileSync(path.join(root, 'plugins/dist/qtap-plugin-lent/manifest.json'), 'utf-8'))
    expect(written).toEqual(expect.objectContaining({ version: '3.4.5', contract: CONTRACT_VERSION, sdkVersion: SDK_VERSION }))
    expect((await buildBundledPlugins({ root, skipTypecheck: true, check: true, log: silent })).changed).toEqual([])
  })

  it('takes the contract’s host-provided modules as its externals', () => {
    expect([...CONTRACT_EXTERNALS]).toEqual([...HOST_PROVIDED_MODULES])
  })

  it('allows only host-provided modules, built-ins and vendor packages from a contract-1 plugin', () => {
    const allowed = (specifier: string) =>
      checkPluginImport('qtap-plugin-search-brave', specifier, pluginPath, pluginPath, 'contract')
    for (const specifier of ['node:fs', '@quilltap/plugin-sdk', '@quilltap/plugin-sdk/runtime', '@quilltap/plugin-sdk/openai-compatible', 'zod', 'zod/v4']) {
      expect(allowed(specifier)).toBeNull()
    }
    for (const specifier of ['@quilltap/plugin-sdk/testing', '@quilltap/plugin-utils', '@quilltap/plugin-types', 'react', 'openai']) {
      expect(allowed(specifier)).toMatch(/HOST_PROVIDED_MODULES/)
    }
    expect(checkPluginImport('qtap-plugin-openai', 'openai', pluginPath, pluginPath, 'contract')).toBeNull()
  })

  it('stamps a contract-1 manifest with the contract and SDK version, keeping the format', () => {
    const text = manifest('qtap-plugin-x', '1.0.0')
    expect(stampManifestText(text, '4.17.0', 'contract')).toBe(
      `${JSON.stringify({ name: 'qtap-plugin-x', version: '4.17.0', main: 'index.js', contract: CONTRACT_VERSION, sdkVersion: SDK_VERSION }, null, 2)}\n`,
    )
  })

  it('builds exactly the moved bundled plugins in contract-1 mode', () => {
    const contract = discoverBundledPlugins()
      .filter((plugin) => pluginSdkMode(plugin) === 'contract')
      .map((plugin) => plugin.dir)
    expect(contract).toEqual([...MOVED_BUNDLED_PLUGINS].sort())
  })
})
