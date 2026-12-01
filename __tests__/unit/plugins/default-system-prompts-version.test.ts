/**
 * @jest-environment node
 *
 * Regression for #370: the Default System Prompts plugin hardcoded `1.1.25` in
 * its runtime metadata, so it reported a stale version long after the package
 * and manifest moved on. The version is now read from the package.json beside
 * the module, and must agree with both shipped version fields. Jest resolves
 * the import to the built `index.js` bundle, which is what the host loads.
 */

import fs from 'fs'
import path from 'path'
import { plugin } from '@/plugins/dist/qtap-plugin-default-system-prompts/index'

const PLUGIN_DIR = path.join(process.cwd(), 'plugins/dist/qtap-plugin-default-system-prompts')
const readJson = (file: string) =>
  JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, file), 'utf8')) as { version: string }

describe('default-system-prompts plugin version (#370)', () => {
  it('reports the version from its package.json', () => {
    expect(plugin.metadata.version).toBe(readJson('package.json').version)
  })

  it('agrees with the manifest version', () => {
    expect(plugin.metadata.version).toBe(readJson('manifest.json').version)
  })
})
