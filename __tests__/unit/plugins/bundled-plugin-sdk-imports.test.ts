/**
 * @jest-environment node
 *
 * Bundled plugins moved onto the contract-1 plugin SDK
 * (refactor-4-17-first-party-plugins.md §6 Phase 6 on, §7).
 *
 * A moved plugin compiles against `@quilltap/plugin-sdk` and takes the SDK and
 * `zod` from the host at load, so:
 *
 * - its sources import no legacy name (the retired `plugin-types` and
 *   `plugin-utils` packages);
 * - its bundle requires no legacy name and inlines nothing the host lends (no
 *   SDK source, no `zod`, no copy of the runtime);
 * - its manifest carries the contract stamp of the SDK in the tree;
 * - the built-in embeddings plugin, which the host imports without the lending
 *   resolver, requires nothing of the SDK at run time.
 *
 * The list of moved plugins grows each batch; after Phase 10 it covers all
 * seventeen, which is the grep-test the plugin contract spec's Phase 9 needs.
 */

import ts from 'typescript'
import { CONTRACT_VERSION, SDK_VERSION } from '@quilltap/plugin-sdk'
import { SDK_RUNTIME_MARKER } from '@quilltap/plugin-sdk/runtime'
import { MOVED_BUNDLED_PLUGINS } from '../../helpers/moved-bundled-plugins'
import { readSourceFiles } from '../../helpers/source-tree'

const LEGACY_NAMES = /^@quilltap\/plugin-(?:types|utils)(?:\/|$)/

const pluginFiles = readSourceFiles({ roots: ['plugins/dist'], extensions: ['.ts', '.js', '.json'] })

/** The plugin directory a file under `plugins/dist/<dir>/` belongs to. */
const dirOf = (rel: string) => rel.split('/')[2]

function filesOf(dir: string, predicate: (rel: string) => boolean) {
  return pluginFiles.filter((f) => dirOf(f.rel) === dir && f.rel.split('/').length === 4 && predicate(f.rel))
}

function bundleOf(dir: string): string {
  const [bundle] = filesOf(dir, (rel) => rel.endsWith('/index.js'))
  if (!bundle) throw new Error(`${dir} has no built index.js`)
  return bundle.text
}

function manifestOf(dir: string): { contract?: unknown; sdkVersion?: unknown } {
  const [manifest] = filesOf(dir, (rel) => rel.endsWith('/manifest.json'))
  if (!manifest) throw new Error(`${dir} has no manifest.json`)
  return JSON.parse(manifest.text)
}

describe('bundled plugins on the contract-1 SDK', () => {
  it('lists exactly the bundled plugins whose manifests carry a contract stamp', () => {
    const stamped = [...new Set(pluginFiles.map((f) => dirOf(f.rel)))]
      .filter((dir) => dir?.startsWith('qtap-plugin-'))
      .filter((dir) => filesOf(dir, (rel) => rel.endsWith('/manifest.json')).length === 1)
      .filter((dir) => manifestOf(dir).contract !== undefined)
      .sort()
    expect(stamped).toEqual([...MOVED_BUNDLED_PLUGINS].sort())
  })

  describe.each(MOVED_BUNDLED_PLUGINS.map((dir) => [dir]))('%s', (dir) => {
    it('imports no legacy SDK name from its sources', () => {
      const legacy = filesOf(dir, (rel) => rel.endsWith('.ts')).flatMap(({ rel, text }) =>
        ts
          .preProcessFile(text, true, true)
          .importedFiles.map((file) => file.fileName)
          .filter((name) => LEGACY_NAMES.test(name))
          .map((name) => `${rel} imports ${name}`),
      )
      expect(legacy).toEqual([])
    })

    it('bundles nothing the host lends and requires no legacy name', () => {
      const bundle = bundleOf(dir)
      expect(bundle).not.toMatch(/require\("@quilltap\/plugin-(?:types|utils)/)
      // esbuild marks each inlined module with its path.
      expect(bundle).not.toMatch(/^\/\/ packages\//m)
      expect(bundle).not.toMatch(/^\/\/ node_modules\/zod\//m)
      expect(bundle).not.toContain(SDK_RUNTIME_MARKER)
    })

    it('carries the contract stamp of the SDK in the tree', () => {
      const manifest = manifestOf(dir)
      expect({ contract: manifest.contract, sdkVersion: manifest.sdkVersion }).toEqual({
        contract: CONTRACT_VERSION,
        sdkVersion: SDK_VERSION,
      })
    })
  })

  it('leaves the built-in embeddings bundle free of any run-time SDK require', () => {
    expect(bundleOf('qtap-plugin-builtin-embeddings')).not.toContain('require("@quilltap/plugin-sdk')
  })

  it('loads the SDK through the host for the plugins that call it at run time', () => {
    for (const dir of ['qtap-plugin-default-system-prompts', 'qtap-plugin-search-brave', 'qtap-plugin-search-serper']) {
      expect({ dir, requiresRuntime: bundleOf(dir).includes('require("@quilltap/plugin-sdk/runtime")') }).toEqual({
        dir,
        requiresRuntime: true,
      })
    }
  })
})
