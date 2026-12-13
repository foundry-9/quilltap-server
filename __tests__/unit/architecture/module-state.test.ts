/**
 * @jest-environment node
 *
 * Process-wide state (docs/developer/features/complete/refactor-4-17-layering.md §5.4;
 * "Process-wide state" in docs/developer/rules/platform.md).
 *
 * Next may evaluate one server module several times in a single process (the
 * instrumentation bundle and each route bundle), so a module-level `let`, map
 * or set is one per copy, and a lock, debounce or registry kept there is not
 * shared. In server code (every `lib/` file outside the ui layer and without
 * `'use client'`), module-level mutable state goes through
 * `processSingleton('<area>.<name>', …)` or a shared helper that keeps its
 * state there (`createKeyedLock`, `createSingleFlight`, `createCache`), or it
 * is listed in `architecture/module-state-allowlist.json` with a reason.
 *
 * What counts as an item is `__tests__/helpers/module-state.ts`. A new item
 * fails here until it is converted or listed; an entry whose item is gone
 * fails too, so the list always equals the tree.
 */

import fs from 'node:fs'
import path from 'node:path'

import { findAllModuleState, findModuleState, type ModuleStateItem, serverSourceFiles } from '../../helpers/module-state'
import { REPO_ROOT } from '../../helpers/source-tree'

interface AllowlistEntry {
  file: string
  name: string
  reason: string
  note: string
}

const ALLOWLIST_PATH = path.join(REPO_ROOT, 'architecture', 'module-state-allowlist.json')
const RULES = 'docs/developer/rules/platform.md, "Process-wide state"'
const REASONS = new Set(['constant-after-init', 'memo-cache', 'job-child-only', 'already-process-wide', 'per-copy-by-design'])
const OWNED_BY = /^owned-by:(refactor-[\w-]+\.md)$/

const key = (e: { file: string; name: string }) => `${e.file} ${e.name}`

let allowlist: AllowlistEntry[]
let items: ModuleStateItem[]

beforeAll(() => {
  allowlist = (JSON.parse(fs.readFileSync(ALLOWLIST_PATH, 'utf8')) as { items: AllowlistEntry[] }).items
  items = findAllModuleState()
})

describe('module-level state in server code', () => {
  it('finds the state it is meant to find', () => {
    // A few items whose form each detection rule covers: a `let`, a project
    // class instance, a mutated collection, a mutated object literal.
    const found = new Set(items.map(key))
    for (const expected of [
      'lib/llm/pricing-fetcher.ts pricingCache',
      'lib/plugins/provider-registry.ts providerRegistry',
      'lib/background-jobs/child/host-rpc-client.ts pending',
      'lib/background-jobs/child/child-entry.ts state',
    ]) {
      expect(found).toContain(expected)
    }
  })

  it('is held through processSingleton or listed with a reason', () => {
    const listed = new Set(allowlist.map(key))
    const unlisted = items.filter((i) => !listed.has(key(i)))
    if (unlisted.length > 0) {
      throw new Error(
        `[module-state] Module-level mutable state in server code is one per bundle copy. Hold it through ` +
          `processSingleton('<area>.<name>', () => …) (lib/utils/process-singleton.ts), or a shared helper ` +
          `(createKeyedLock, createSingleFlight, createCache); or, if one per copy is correct, list it in ` +
          `architecture/module-state-allowlist.json with its reason.\n` +
          unlisted.map((i) => `  ${i.file}:${i.line} ${i.name} (${i.kind}${i.ctor ? ` ${i.ctor}` : ''})`).join('\n') +
          `\n\nSee ${RULES}.`,
      )
    }
  })

  it('has no stale allowlist entry', () => {
    const found = new Set(items.map(key))
    const stale = allowlist.filter((e) => !found.has(key(e)))
    if (stale.length > 0) {
      throw new Error(
        `[module-state] These allowlist entries name state that is gone or converted; remove them from ` +
          `architecture/module-state-allowlist.json:\n${stale.map((e) => `  ${key(e)}`).join('\n')}`,
      )
    }
  })

  it('gives every entry one known reason and a note, once', () => {
    const bad = allowlist.filter((e) => {
      const owned = OWNED_BY.exec(e.reason)
      const reasonOk = REASONS.has(e.reason) || (owned !== null && fs.existsSync(path.join(REPO_ROOT, 'docs', 'developer', 'features', owned[1])))
      return !reasonOk || typeof e.note !== 'string' || e.note.trim() === ''
    })
    expect(bad.map(key)).toEqual([])
    const keys = allowlist.map(key)
    expect(keys.filter((k, i) => keys.indexOf(k) !== i)).toEqual([])
  })
})

describe('the detector', () => {
  const scan = (text: string, rel = 'lib/x/y.ts') =>
    findModuleState({ rel, abs: path.join(REPO_ROOT, rel), text }).map((i) => `${i.kind} ${i.name}`)

  it('catches each form of module state', () => {
    const text = [
      "import { Registry } from '@/lib/x/registry'",
      'class Local {}',
      'let counter = 0',
      'export let a: string | null = null, b = 1',
      'const seen = new Set<string>()',
      'const byId = new Map<string, number>()',
      'const queue: string[] = []',
      'const state = { running: false }',
      'const bus = new EventEmitter()',
      'const registry = new Registry()',
      'const local = new Local()',
      'export function touch(k: string) {',
      '  seen.add(k); byId.set(k, 1); queue.push(k); state.running = true; bus.on("x", () => {})',
      '}',
    ].join('\n')
    expect(scan(text)).toEqual([
      'let counter',
      'let a',
      'let b',
      'collection seen',
      'collection byId',
      'array queue',
      'object state',
      'collection bus',
      'instance registry',
      'instance local',
    ])
  })

  it('passes constants, unmutated collections, helpers and processSingleton', () => {
    const text = [
      "import { processSingleton } from '@/lib/utils/process-singleton'",
      "import { createKeyedLock } from '@/lib/utils/keyed-lock'",
      "import Ajv from 'ajv'",
      'const KINDS = new Set(["a", "b"])',
      'const LIST = ["x"]',
      'const CONFIG = { retries: 3 }',
      'const RE = new RegExp("x")',
      'const ajv = new Ajv()',
      "const lock = createKeyedLock('x.writes')",
      "const watchers = processSingleton('x.watchers', () => new Map<string, number>())",
      'export function check(k: string) { watchers.set(k, 1); return KINDS.has(k) && LIST.includes(k) && CONFIG.retries > 0 }',
      'declare let ambient: string',
    ].join('\n')
    expect(scan(text)).toEqual([])
  })

  it('covers lib/ outside the ui layer and without client files', () => {
    const rels = new Set(serverSourceFiles().map((f) => f.rel))
    expect(rels).toContain('lib/logger.ts')
    expect(rels).not.toContain('lib/realtime/client.ts') // 'use client'
    expect(rels).not.toContain('lib/hooks/use-atlas.ts') // ui layer
    expect([...rels].some((r) => /(^|\/)(__tests__|__mocks__)\//.test(r) || /\.test\.tsx?$/.test(r))).toBe(false)
  })
})
