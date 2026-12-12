/**
 * @jest-environment node
 *
 * Regression for #370: the Default System Prompts plugin hardcoded `1.1.25` in
 * its runtime metadata, so it reported a stale version long after the manifest
 * moved on. The version is read from the manifest beside the module, which the
 * plugin build stamps with the host's X.Y.Z (#528). Jest resolves the import to
 * the built `index.js` bundle, which is what the host loads.
 */

import fs from 'fs'
import path from 'path'
import { plugin } from '@/plugins/dist/qtap-plugin-default-system-prompts/index'

const PLUGIN_DIR = path.join(process.cwd(), 'plugins/dist/qtap-plugin-default-system-prompts')
const readJson = (file: string) =>
  JSON.parse(fs.readFileSync(file, 'utf8')) as { version: string }

describe('default-system-prompts plugin version (#370)', () => {
  it('reports the version from its manifest', () => {
    expect(plugin.metadata.version).toBe(readJson(path.join(PLUGIN_DIR, 'manifest.json')).version)
  })

  it('is the host version without its prerelease suffix', () => {
    const hostVersion = readJson(path.join(process.cwd(), 'package.json')).version
    expect(plugin.metadata.version).toBe(hostVersion.replace(/-.*$/, ''))
  })
})
