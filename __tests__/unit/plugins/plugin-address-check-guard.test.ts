/**
 * @jest-environment node
 *
 * No bundled plugin resolves names or classifies addresses itself
 * (refactor-4-17-first-party-plugins.md §5.9, §7 Phase 7).
 *
 * A URL a plugin did not choose goes through the host's guarded fetch
 * (`hostFetch`, the `safeFetch` host service), which holds the one address
 * classifier (`lib/net/ip-classifier.ts`). A plugin that imports `dns` or
 * `net` is about to do that job a second time. This reads every plugin
 * source's imports with the TypeScript parser and fails on one.
 *
 * NanoGPT's and Z.AI's image downloads (`remote-image.ts`) still carry their
 * own copies until spec Phase 9 moves them onto `hostFetch` (`downloadImage`);
 * they are the only allowance, and it must shrink to nothing then.
 */

import ts from 'typescript'
import { readSourceFiles } from '../../helpers/source-tree'

const ADDRESS_MODULES = new Set(['dns', 'node:dns', 'dns/promises', 'node:dns/promises', 'net', 'node:net'])

/** Removed in spec Phase 9, when both image downloads move onto `hostFetch`. */
const UNTIL_PHASE_9: readonly string[] = [
  'plugins/dist/qtap-plugin-nanogpt/remote-image.ts',
  'plugins/dist/qtap-plugin-z-ai/remote-image.ts',
]

function addressImports(text: string): string[] {
  return ts
    .preProcessFile(text, true, true)
    .importedFiles.map((file) => file.fileName)
    .filter((name) => ADDRESS_MODULES.has(name))
}

describe('bundled plugins leave address checks to the host', () => {
  const files = readSourceFiles({ roots: ['plugins/dist'], extensions: ['.ts'] })

  it('reads the plugin sources', () => {
    expect(files.map((f) => f.rel)).toContain('plugins/dist/qtap-plugin-curl/curl-handler.ts')
  })

  it('no plugin source imports dns or net, beyond the two image downloads', () => {
    const found = files
      .filter((f) => !UNTIL_PHASE_9.includes(f.rel))
      .flatMap((f) => addressImports(f.text).map((name) => `${f.rel} imports ${name}`))
    expect(found).toEqual([])
  })

  it('the allowance names only files that still need it', () => {
    const stale = UNTIL_PHASE_9.filter((rel) => {
      const file = files.find((f) => f.rel === rel)
      return !file || addressImports(file.text).length === 0
    })
    expect(stale).toEqual([])
  })

  it('catches the import forms it is meant to', () => {
    expect(addressImports("import { promises } from 'node:dns'")).toEqual(['node:dns'])
    expect(addressImports("import type { LookupAddress } from 'dns'")).toEqual(['dns'])
    expect(addressImports("const net = require('net')")).toEqual(['net'])
    expect(addressImports("import http from 'node:http'")).toEqual([])
  })
})
