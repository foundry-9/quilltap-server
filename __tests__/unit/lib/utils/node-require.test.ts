/**
 * `nodeRequire` (lib/utils/node-require.ts): Node's own `require`, rooted at
 * the working directory (the app root wherever Quilltap runs), the same in
 * every loader of lib/: Vite's runner, the Rolldown bundle, tsx, Jest and the
 * CLI's esbuild bundles (docs/developer/features/v5-0-server.md §5.8, §9 V5).
 */

import fs from 'fs'
import path from 'path'

import { nodeRequire } from '@/lib/utils/node-require'
import { stripComments } from '../../../helpers/source-tree'

describe('nodeRequire', () => {
  it("reads an external package's own file from the app's node_modules, from disk", () => {
    const onDisk = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'node_modules', 'better-sqlite3', 'package.json'), 'utf8'))
    expect((nodeRequire('better-sqlite3/package.json') as { version: string }).version).toBe(onDisk.version)
  })

  it('resolves from the working directory', () => {
    expect(nodeRequire.resolve('zod')).toBe(path.join(process.cwd(), 'node_modules', 'zod', 'index.cjs'))
  })

  it('loads an absolute path, which the plugin loader uses', () => {
    const file = path.join(process.cwd(), 'plugins', 'dist', 'qtap-plugin-openai', 'manifest.json')
    expect((nodeRequire(file) as { name: string }).name).toBe('qtap-plugin-openai')
  })

  it('is rooted at the working directory, not at import.meta.url, which two loaders of lib/ get wrong', () => {
    const source = fs.readFileSync(path.join(process.cwd(), 'lib/utils/node-require.ts'), 'utf8')
    expect(source).toMatch(/createRequire\(join\(process\.cwd\(\), 'package\.json'\)\)/)
    expect(stripComments(source)).not.toMatch(/import\.meta/)
  })
})
