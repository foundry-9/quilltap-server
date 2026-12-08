/**
 * @jest-environment node
 *
 * The CLI's core stays pure (refactor-4-17-instance-core.md §5.2).
 *
 * Two entries re-export server modules into bundles the CLI runs outside the
 * server: `lib/cli-core/index.ts` (the instance core,
 * `packages/quilltap/lib/cli-core.generated.js`) and
 * `lib/cli-core/plugins/index.ts` (the plugin kit,
 * `packages/quilltap/lib/plugin-kit.generated.js`,
 * refactor-4-17-plugin-contract.md §5.10). Walking the static imports from an
 * entry, every file reached may import only a Node built-in, a type, or
 * another reached file, and none may name the logger, the repositories,
 * instance settings, Next.js, React or zod. The reached set must equal the
 * `inputs.json` beside the entry exactly; the build script checks the same
 * lists against esbuild's own inputs at lint time.
 *
 * Lazy imports (`require` inside a function, `import()`) count as imports
 * here: esbuild bundles them all the same.
 */

import fs from 'node:fs'
import { builtinModules } from 'node:module'
import path from 'node:path'

import { parseImports } from '../../helpers/import-graph'
import { REPO_ROOT } from '../../helpers/source-tree'

const ENTRIES = [
  { entry: 'lib/cli-core/index.ts', inputs: 'lib/cli-core/inputs.json' },
  { entry: 'lib/cli-core/plugins/index.ts', inputs: 'lib/cli-core/plugins/inputs.json' },
]

const FORBIDDEN = [
  /^@\/lib\/logger(\/|$)/,
  /^@\/lib\/repositories(\/|$)/,
  /^@\/lib\/instance-settings(\/|$)/,
  /^next(\/|$)/,
  /^react(\/|$)/,
  /^zod(\/|$)/,
]

const BUILTINS = new Set(builtinModules)
const isBuiltin = (spec: string) => spec.startsWith('node:') || BUILTINS.has(spec.split('/')[0])

const EXTENSIONS = ['.ts', '.tsx', '.js', '.mjs', '.cjs', '.json']

/** A project specifier as a repo-relative file, or null when it names a package. */
function resolveProjectFile(spec: string, fromRel: string): string | null {
  let base: string
  if (spec.startsWith('@/')) base = spec.slice(2)
  else if (spec.startsWith('./') || spec.startsWith('../')) base = path.posix.join(path.posix.dirname(fromRel), spec)
  else return null
  base = path.posix.normalize(base)
  const candidates = [base, ...EXTENSIONS.map((e) => base + e), ...EXTENSIONS.map((e) => `${base}/index${e}`)]
  for (const candidate of candidates) {
    const abs = path.join(REPO_ROOT, candidate)
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) return candidate
  }
  throw new Error(`${fromRel}: cannot resolve '${spec}'`)
}

interface Walk {
  reached: string[]
  problems: string[]
}

function walkCore(ENTRY: string): Walk {
  const reached = new Set<string>([ENTRY])
  const problems: string[] = []
  const queue = [ENTRY]
  while (queue.length > 0) {
    const rel = queue.shift()!
    const text = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8')
    for (const site of parseImports(rel, text)) {
      if (site.kind === 'type') continue
      const where = `${rel}:${site.line}`
      if (FORBIDDEN.some((re) => re.test(site.spec))) {
        problems.push(`${where} imports '${site.spec}', which the CLI's core may not reach`)
        continue
      }
      if (isBuiltin(site.spec)) continue
      const target = resolveProjectFile(site.spec, rel)
      if (target === null) {
        problems.push(`${where} imports the package '${site.spec}'; the core takes Node built-ins only`)
        continue
      }
      if (target === 'lib/logger.ts' || target.startsWith('lib/logger/') || target.startsWith('lib/repositories/') || target.startsWith('lib/instance-settings')) {
        problems.push(`${where} reaches ${target}, which the CLI's core may not reach`)
        continue
      }
      if (!reached.has(target)) {
        reached.add(target)
        queue.push(target)
      }
    }
  }
  return { reached: [...reached].sort(), problems }
}

describe.each(ENTRIES)('the CLI core entry $entry', ({ entry: ENTRY, inputs: INPUTS }) => {
  const walk = walkCore(ENTRY)

  it('reaches only Node built-ins, types and other core files', () => {
    expect(walk.problems).toEqual([])
  })

  it('reaches exactly the files its inputs.json lists', () => {
    const listed = (JSON.parse(fs.readFileSync(path.join(REPO_ROOT, INPUTS), 'utf8')) as string[]).slice().sort()
    expect(walk.reached).toEqual(listed)
  })

  it('the entry holds only re-exports', () => {
    const text = fs.readFileSync(path.join(REPO_ROOT, ENTRY), 'utf8')
    const code = text
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '')
      .replace(/export\s+(type\s+)?\{[^}]*\}\s*from\s*'[^']+';/g, '')
      .replace(/export\s+\*\s*(as\s+\w+\s*)?from\s*'[^']+';/g, '')
      .trim()
    expect(code).toBe('')
  })
})

describe('the purity walk', () => {
  it('the walker sees a forbidden import', () => {
    // A guard on the guard: parseImports must report the forms the walk relies on.
    const sites = parseImports(
      'lib/example.ts',
      "import { logger } from '@/lib/logger'\nexport { x } from './x'\nfunction f() { return require('zod') }\nimport type { T } from 'next'\n",
    )
    expect(sites.map((s) => [s.spec, s.kind])).toEqual([
      ['@/lib/logger', 'static'],
      ['./x', 'static'],
      ['zod', 'lazy'],
      ['next', 'type'],
    ])
  })
})
