/**
 * The plugin contract's version is the SDK's major version
 * (refactor-4-17-plugin-contract.md §5.1, §5.4, §8).
 *
 * The runtime is lent by the host, so any break in what a plugin can import
 * is a plugin break: a new major of `@quilltap/plugin-sdk` and a new
 * `CONTRACT_VERSION` go together. `SDK_VERSION` is generated from the
 * package's `package.json` and must follow it.
 */

import fs from 'node:fs'
import path from 'node:path'
import { CONTRACT_VERSION, SDK_VERSION } from '@quilltap/plugin-sdk'

const PACKAGE_DIR = path.resolve(__dirname, '../../../packages/plugin-sdk')
const pkg = JSON.parse(fs.readFileSync(path.join(PACKAGE_DIR, 'package.json'), 'utf8')) as { name: string; version: string }

describe('the SDK version and the contract version', () => {
  it('the package is @quilltap/plugin-sdk', () => {
    expect(pkg.name).toBe('@quilltap/plugin-sdk')
  })

  it('CONTRACT_VERSION equals the package major', () => {
    expect(Number(pkg.version.split('.')[0])).toBe(CONTRACT_VERSION)
  })

  it('SDK_VERSION is the package version (src/contract/version.generated.ts is current)', () => {
    expect(SDK_VERSION).toBe(pkg.version)
  })
})
