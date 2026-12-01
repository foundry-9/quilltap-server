/**
 * @jest-environment node
 */

/**
 * One door for third-party SDKs in `@quilltap/plugin-utils`.
 *
 * Every plugin bundles its own copy of plugin-utils, and a bundler keeps any
 * import whose package does not declare itself side-effect free. So one
 * `import OpenAI from 'openai'` reachable from the package root put the whole
 * OpenAI SDK — about a megabyte — into fourteen of the fifteen bundled
 * plugins, eight of which never call it, the moment each imported so much as
 * the logger.
 *
 * `src/openai-compatible.ts` is therefore the only file allowed to import a
 * third-party package, it is published as its own entry point
 * (`@quilltap/plugin-utils/openai-compatible`), and nothing else in the
 * package may import it — a re-export from the root or from `/providers`
 * would undo the whole arrangement without any test of behaviour noticing.
 */

import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

const PACKAGE_ROOT = path.resolve(__dirname, '../../../packages/plugin-utils')
const SRC = path.join(PACKAGE_ROOT, 'src')
const DOOR = 'openai-compatible.ts'

/** Packages every entry may import: the type contract, and Node itself. */
function isAllowedEverywhere(specifier: string): boolean {
  return (
    specifier.startsWith('.') ||
    specifier.startsWith('node:') ||
    specifier === '@quilltap/plugin-types' ||
    specifier.startsWith('@quilltap/plugin-types/')
  )
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (/\.ts$/.test(entry.name)) out.push(full)
  }
  return out
}

/**
 * Module specifiers a file really imports or re-exports. The compiler's own
 * scanner, so an `import` inside a doc-comment example is not mistaken for one.
 */
function importsOf(file: string): string[] {
  const { importedFiles } = ts.preProcessFile(fs.readFileSync(file, 'utf8'), true, true)
  return importedFiles.map((imported) => imported.fileName)
}

const sourceFiles = walk(SRC)

describe('plugin-utils keeps third-party SDKs behind one entry point', () => {
  it('finds the package source', () => {
    expect(sourceFiles.length).toBeGreaterThan(10)
    expect(sourceFiles.map((file) => path.relative(SRC, file))).toContain(DOOR)
  })

  it('no file but src/openai-compatible.ts imports a third-party package', () => {
    const offenders: string[] = []
    for (const file of sourceFiles) {
      const rel = path.relative(SRC, file)
      if (rel === DOOR) continue
      for (const specifier of importsOf(file)) {
        if (!isAllowedEverywhere(specifier)) offenders.push(`${rel} imports '${specifier}'`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('no other file in the package imports or re-exports src/openai-compatible.ts', () => {
    const doorPath = path.join(SRC, DOOR).replace(/\.ts$/, '')
    const offenders: string[] = []
    for (const file of sourceFiles) {
      const rel = path.relative(SRC, file)
      if (rel === DOOR) continue
      for (const specifier of importsOf(file)) {
        const resolved = specifier.startsWith('.')
          ? path.resolve(path.dirname(file), specifier).replace(/\.(ts|js|mjs)$/, '')
          : specifier
        if (resolved === doorPath || /^@quilltap\/plugin-utils\/openai-compatible$/.test(specifier)) {
          offenders.push(`${rel} imports '${specifier}'`)
        }
      }
    }
    expect(offenders).toEqual([])
  })

  it('the door itself is still the SDK-backed module, published as its own entry', () => {
    expect(importsOf(path.join(SRC, DOOR))).toContain('openai')

    const pkg = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8'))
    expect(Object.keys(pkg.exports)).toContain('./openai-compatible')

    const tsup = fs.readFileSync(path.join(PACKAGE_ROOT, 'tsup.config.ts'), 'utf8')
    expect(tsup).toMatch(/'openai-compatible':\s*'src\/openai-compatible\.ts'/)
  })
})
