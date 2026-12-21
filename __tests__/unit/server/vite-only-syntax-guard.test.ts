/**
 * No Vite-only syntax in `lib/` or `server/` (docs/developer/features/v5-0-server.md §5.2).
 *
 * Jest, tsx and the CLI's generated bundles read the same source as Vite, and
 * none of them understands `import.meta.glob`, `import.meta.env`,
 * `import.meta.hot` or a `?raw` / `?url` import suffix. (`import.meta.url` is
 * Node's own, not Vite's.) The route table is a generated file of plain `import()` calls for
 * this reason.
 */

import { readSourceFiles, stripComments } from '../../helpers/source-tree'

const PATTERNS: Record<string, RegExp> = {
  'import.meta.glob': /\bimport\.meta\.glob(?:Eager)?\b/g,
  'import.meta.env / import.meta.hot': /\bimport\.meta\.(?:env|hot)\b/g,
  '?raw / ?url import': /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"`][^'"`\n]*\?(?:raw|url)(?:&[^'"`\n]*)?['"`]/g,
}

function lineOf(text: string, index: number): number {
  return text.slice(0, index).split('\n').length
}

function offenders(text: string, rel: string): string[] {
  const code = stripComments(text)
  const found: string[] = []
  for (const [name, re] of Object.entries(PATTERNS)) {
    const pattern = new RegExp(re.source, re.flags)
    let m: RegExpExecArray | null
    while ((m = pattern.exec(code)) !== null) found.push(`${rel}:${lineOf(code, m.index)} ${name}`)
  }
  return found
}

describe('no Vite-only syntax in lib/ or server/', () => {
  const files = readSourceFiles({ roots: ['lib', 'server'], extensions: ['.ts', '.tsx', '.js', '.mjs', '.cjs'] })

  it('scans both trees', () => {
    const rels = files.map((f) => f.rel)
    expect(rels.length).toBeGreaterThan(1500)
    expect(rels).toEqual(expect.arrayContaining(['lib/logger.ts', 'server/app.ts', 'server/http/route-table.generated.ts']))
  })

  it('finds none', () => {
    expect(files.flatMap((f) => offenders(f.text, f.rel))).toEqual([])
  })

  it('catches each form', () => {
    expect(offenders("const routes = import.meta.glob('./routes/**/route.ts')", 'x.ts')).toHaveLength(1)
    expect(offenders("const all = import.meta.globEager('./a/*.ts')", 'x.ts')).toHaveLength(1)
    expect(offenders("import css from './theme.css?raw'", 'x.ts')).toHaveLength(1)
    expect(offenders("import worker from 'pdfjs-dist/build/pdf.worker.mjs?url'", 'x.ts')).toHaveLength(1)
    expect(offenders("const url = new URL('./a.svg', import.meta.url)", 'x.ts')).toHaveLength(0)
    expect(offenders('const nodeRequire = createRequire(import.meta.url)', 'x.ts')).toHaveLength(0)
    expect(offenders('if (import.meta.env.DEV) log()', 'x.ts')).toHaveLength(1)
    expect(offenders('import.meta.hot?.accept()', 'x.ts')).toHaveLength(1)
    expect(offenders("const m = await import('./diagram.svg?raw')", 'x.ts')).toHaveLength(1)
    expect(offenders("fetch('/api/v1/files/x?raw=1')", 'x.ts')).toHaveLength(0)
    expect(offenders("const link = '/help/page?url'", 'x.ts')).toHaveLength(0)
  })
})
