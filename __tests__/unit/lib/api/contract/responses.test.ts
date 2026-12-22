/**
 * Every shared response type the registry names is exported from
 * `lib/api/contract/responses/`, and declared nowhere else.
 *
 * An operation's `response` (`lib/api/contract/define.ts`) names the type its
 * handler builds and its clients read (refactor-4-17-api-contract.md §5.9).
 * `tsc` already holds each name to a key of `ResponseTypes`; this holds what
 * the types cannot: the key is a type exported under that same name by a
 * file in the folder, `ResponseTypes` lists nothing the folder does not
 * export, and no file outside the folder declares a type (interface or type
 * alias) of that name, so a client cannot keep a second description of the
 * body beside the contract's. The Angular app (`web/`, 5.0 port, spec 2 §5.8)
 * is walked with the rest.
 */

import { readSourceFiles, stripComments } from '../../../../helpers/source-tree'
import { API, type ApiPath } from '@/lib/api/contract'
import type { OperationSpec, RouteSpec, VerbSpec } from '@/lib/api/contract/define'

const RESPONSES_DIR = 'lib/api/contract/responses'

function namedResponses(): Map<string, string[]> {
  const out = new Map<string, string[]>()
  const add = (label: string, op: OperationSpec) => {
    if (!op.response) return
    out.set(op.response, [...(out.get(op.response) ?? []), label])
  }
  for (const path of Object.keys(API) as ApiPath[]) {
    for (const [verb, spec] of Object.entries(API[path] as RouteSpec) as Array<[string, VerbSpec]>) {
      if (spec.default) add(`${verb} ${path}`, spec.default)
      for (const [action, op] of Object.entries(spec.actions ?? {})) add(`${verb} ${path}?action=${action}`, op)
    }
  }
  return out
}

const DECLARATION = /(?:^|[\s;])(?:export\s+)?(?:declare\s+)?(?:interface|type)\s+([A-Za-z_$][\w$]*)\b/gm

function declaredNames(text: string): string[] {
  return [...stripComments(text).matchAll(DECLARATION)].map((m) => m[1])
}

function exportedTypeNames(text: string): string[] {
  const clean = stripComments(text)
  return [...clean.matchAll(/^export\s+(?:interface|type)\s+([A-Za-z_$][\w$]*)\b/gm)].map((m) => m[1])
}

const responseFiles = readSourceFiles({ roots: [RESPONSES_DIR] })
const resourceFiles = responseFiles.filter((f) => !f.rel.endsWith('/index.ts'))
const indexFile = responseFiles.find((f) => f.rel === `${RESPONSES_DIR}/index.ts`)

describe('shared response types', () => {
  const named = namedResponses()

  it('the registry names at least one response', () => {
    expect(named.size).toBeGreaterThan(0)
  })

  it('every name the registry gives is a type exported from lib/api/contract/responses/', () => {
    const exported = new Set(resourceFiles.flatMap((f) => exportedTypeNames(f.text)))
    const missing = [...named.entries()]
      .filter(([name]) => !exported.has(name))
      .map(([name, ops]) => `${name} (named by ${ops.join(', ')})`)
    expect(missing).toEqual([])
  })

  it('ResponseTypes keys each type under its own name, and only types the folder exports', () => {
    expect(indexFile).toBeDefined()
    const body = stripComments(indexFile!.text)
    const block = /export\s+interface\s+ResponseTypes\s*\{([\s\S]*?)\n\}/.exec(body)
    expect(block).not.toBeNull()
    const entries = [...block![1].matchAll(/^\s*([A-Za-z_$][\w$]*)\s*:\s*[A-Za-z_$][\w$]*\.([A-Za-z_$][\w$]*)\s*;/gm)]
    expect(entries.length).toBeGreaterThan(0)
    const exported = new Set(resourceFiles.flatMap((f) => exportedTypeNames(f.text)))
    const wrong = entries.filter(([, key, target]) => key !== target || !exported.has(target)).map(([line]) => line.trim())
    expect(wrong).toEqual([])
  })

  it('no file outside lib/api/contract/responses/ declares a type with a response name', () => {
    const names = new Set(named.keys())
    const outside = readSourceFiles({
      roots: ['app', 'server', 'components', 'hooks', 'lib', 'packages', 'plugins', 'scripts', 'types', 'web'],
      exclude: [RESPONSES_DIR],
    })
    const clashes: string[] = []
    for (const file of outside) {
      for (const name of declaredNames(file.text)) {
        if (names.has(name)) clashes.push(`${file.rel}: ${name}`)
      }
    }
    expect(clashes).toEqual([])
  })

  it('walks the Angular app', () => {
    const web = readSourceFiles({ roots: ['web'] }).map((f) => f.rel)
    expect(web).toContain('web/src/app/app.ts')
  })

  it('catches a planted second declaration', () => {
    const planted = `// a client's own copy\ninterface CharacterResponse {\n  character: unknown\n}\nexport type ChatListResponse = { chats: [] }\n`
    expect(declaredNames(planted)).toEqual(['CharacterResponse', 'ChatListResponse'])
  })
})
