/**
 * @jest-environment node
 */

/**
 * The plugin SDK's entries and what each may import
 * (refactor-4-17-plugin-contract.md §5.1, §5.2, §7 Phase 5).
 *
 * - **One copy of the contract.** `/runtime`, `/openai-compatible` and
 *   `/testing` reach the contract only by the package name
 *   (`@quilltap/plugin-sdk`), never by a relative path, so the published
 *   build and the host's lent copy keep one contract each.
 * - **The contract is plain.** It imports `zod` and itself: no React, no Node
 *   built-ins, no other package.
 * - **One door for a third-party SDK.** Only `src/openai-compatible.ts`
 *   imports a third-party package (`openai`), and nothing in the package
 *   imports that file.
 * - **One lent list.** The modules the host's lending resolver answers are
 *   exactly the contract's `HOST_PROVIDED_MODULES`; React is not lent (S1.P8).
 */

import path from 'node:path'
import ts from 'typescript'
import { builtinModules } from 'node:module'
import { HOST_PROVIDED_MODULES, isHostProvidedModule } from '@quilltap/plugin-sdk'
import { HOST_LENT_MODULES, isHostLentModule } from '@/lib/cli-core/plugins/load-module'
import { readSourceFiles } from '../../helpers/source-tree'

const SDK_SRC = 'packages/plugin-sdk/src'
const CONTRACT_DIR = `${SDK_SRC}/contract`
const CONTRACT_ENTRY = `${SDK_SRC}/index.ts`
const OPENAI_COMPATIBLE = `${SDK_SRC}/openai-compatible.ts`

const files = readSourceFiles({ roots: [SDK_SRC] })

/** Each file's import specifiers, read by the compiler's own scanner (comments do not count). */
const imports = new Map(
  files.map(({ rel, text }) => [rel, ts.preProcessFile(text, true, true).importedFiles.map((f) => f.fileName)]),
)

const isNodeBuiltin = (specifier: string) =>
  specifier.startsWith('node:') || builtinModules.includes(specifier.split('/')[0])
const isRelative = (specifier: string) => specifier.startsWith('.')
const isSdkName = (specifier: string) => specifier === '@quilltap/plugin-sdk' || specifier.startsWith('@quilltap/plugin-sdk/')
const isContractFile = (rel: string) => rel === CONTRACT_ENTRY || rel.startsWith(`${CONTRACT_DIR}/`)

/** The file a relative specifier points at, repo-relative and without extension. */
function target(from: string, specifier: string): string {
  return path.posix.normalize(path.posix.join(path.posix.dirname(from), specifier))
}

describe('the plugin SDK entries', () => {
  it('finds the SDK sources', () => {
    expect(files.length).toBeGreaterThan(20)
    expect(imports.has(CONTRACT_ENTRY)).toBe(true)
    expect(imports.has(OPENAI_COMPATIBLE)).toBe(true)
  })

  it('the non-contract entries reach the contract only by the package name', () => {
    const offenders: string[] = []
    for (const [rel, specifiers] of imports) {
      if (isContractFile(rel)) continue
      for (const specifier of specifiers) {
        if (!isRelative(specifier)) continue
        const to = target(rel, specifier)
        if (to === `${SDK_SRC}/index` || to.startsWith(`${CONTRACT_DIR}/`) || to === CONTRACT_DIR) {
          offenders.push(`${rel} → ${specifier}`)
        }
      }
    }
    expect(offenders).toEqual([])
  })

  it('the contract imports only zod and its own files', () => {
    const offenders: string[] = []
    for (const [rel, specifiers] of imports) {
      if (!isContractFile(rel)) continue
      for (const specifier of specifiers) {
        if (specifier === 'zod') continue
        if (isRelative(specifier) && target(rel, specifier).startsWith(`${CONTRACT_DIR}/`)) continue
        offenders.push(`${rel} → ${specifier}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('only openai-compatible imports a third-party package, and nothing imports it', () => {
    const thirdParty: string[] = []
    const importsOpenAiCompatible: string[] = []
    for (const [rel, specifiers] of imports) {
      for (const specifier of specifiers) {
        if (specifier === '@quilltap/plugin-sdk/openai-compatible' && rel !== OPENAI_COMPATIBLE) {
          importsOpenAiCompatible.push(rel)
        }
        if (isRelative(specifier) && target(rel, specifier) === `${SDK_SRC}/openai-compatible`) {
          importsOpenAiCompatible.push(rel)
        }
        if (isRelative(specifier) || isNodeBuiltin(specifier) || isSdkName(specifier) || specifier === 'zod') continue
        thirdParty.push(`${rel} → ${specifier}`)
      }
    }
    expect(thirdParty).toEqual([`${OPENAI_COMPATIBLE} → openai`])
    expect(importsOpenAiCompatible).toEqual([])
  })
})

describe('the modules the host lends', () => {
  it('names the three run-time SDK entries and zod', () => {
    expect([...HOST_PROVIDED_MODULES]).toEqual([
      '@quilltap/plugin-sdk',
      '@quilltap/plugin-sdk/runtime',
      '@quilltap/plugin-sdk/openai-compatible',
      'zod',
    ])
    expect(isHostProvidedModule('zod/v4')).toBe(true)
    expect(isHostProvidedModule('@quilltap/plugin-sdk/testing')).toBe(false)
  })

  it("the host's lending resolver lends exactly those, and no React", () => {
    expect([...HOST_LENT_MODULES].sort()).toEqual([...HOST_PROVIDED_MODULES].sort())
    for (const request of [...HOST_PROVIDED_MODULES, 'zod/v4']) {
      expect({ request, lent: isHostLentModule(request) }).toEqual({ request, lent: true })
    }
    for (const request of ['react', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'react-dom']) {
      expect({ request, lent: isHostLentModule(request) }).toEqual({ request, lent: false })
    }
    expect(isHostLentModule('@quilltap/plugin-sdk/testing')).toBe(false)
    expect(isHostLentModule('@quilltap/plugin-types')).toBe(false)
  })
})
