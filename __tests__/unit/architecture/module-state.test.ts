/**
 * Process-wide state (docs/developer/features/complete/refactor-4-17-layering.md §5.4;
 * "Process-wide state" in docs/developer/rules/platform.md).
 *
 * The development server runs a changed module again (and everything that
 * imports it, on the next import), and the job child and tests load their own
 * copies, so one server module may be evaluated several times in a single
 * process. A module-level `let`, map or set is then one per copy, and a lock,
 * debounce or registry kept there is not shared; a top-level side effect (a
 * timer, a listener, a registration) happens once per evaluation. In server
 * code (every `lib/` file outside the ui layer and without `'use client'`,
 * and `server/`), module-level mutable state goes through
 * `processSingleton('<area>.<name>', …)` or a shared helper that keeps its
 * state there (`createKeyedLock`, `createSingleFlight`, `createCache`), or it
 * is listed in `architecture/module-state-allowlist.json` with a reason, and
 * so is a top-level effect. A process's entry file, evaluated once in it, is
 * listed whole (`entryFiles`); the two the server's process runs claim
 * themselves (`server/once.ts`).
 *
 * What counts as an item is `__tests__/helpers/module-state.ts`. A new item
 * fails here until it is converted or listed; an entry whose item is gone
 * fails too, so the list always equals the tree.
 */

import fs from 'node:fs'
import path from 'node:path'

import {
  findAllModuleState,
  findModuleState,
  findTopLevelEffects,
  type ModuleStateItem,
  serverSourceFiles,
} from '../../helpers/module-state'
import { REPO_ROOT } from '../../helpers/source-tree'

interface AllowlistEntry {
  file: string
  name: string
  reason: string
  note: string
}

interface EntryFile {
  file: string
  reason: string
  note: string
}

const ALLOWLIST_PATH = path.join(REPO_ROOT, 'architecture', 'module-state-allowlist.json')
const RULES = 'docs/developer/rules/platform.md, "Process-wide state"'
const REASONS = new Set(['constant-after-init', 'memo-cache', 'job-child-only', 'already-process-wide', 'per-copy-by-design'])
/** Why a whole file is left out: it is a process's entry, evaluated once in it. */
const ENTRY_REASONS = new Set(['once-per-process', 'process-entry', 'job-child-only'])
const OWNED_BY = /^owned-by:(refactor-[\w-]+\.md)$/

const key = (e: { file: string; name: string }) => `${e.file} ${e.name}`

let allowlist: AllowlistEntry[]
let entryFiles: EntryFile[]
let items: ModuleStateItem[]

beforeAll(() => {
  const parsed = JSON.parse(fs.readFileSync(ALLOWLIST_PATH, 'utf8')) as { items: AllowlistEntry[]; entryFiles: EntryFile[] }
  allowlist = parsed.items
  entryFiles = parsed.entryFiles
  const skipped = new Set(entryFiles.map((e) => e.file))
  items = findAllModuleState().filter((i) => !skipped.has(i.file))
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
      'lib/repositories/factory.ts provideRepositoryBuilder',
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

  it('leaves out only process entry files that exist, each with its reason', () => {
    const bad = entryFiles.filter(
      (e) => !ENTRY_REASONS.has(e.reason) || typeof e.note !== 'string' || e.note.trim() === '' || !fs.existsSync(path.join(REPO_ROOT, e.file)),
    )
    expect(bad.map((e) => e.file)).toEqual([])
    // A once-per-process file holds that by claiming itself, so a second
    // evaluation throws rather than opening a second listener.
    for (const entry of entryFiles.filter((e) => e.reason === 'once-per-process')) {
      const text = fs.readFileSync(path.join(REPO_ROOT, entry.file), 'utf8')
      expect({ file: entry.file, claims: new RegExp(`claimOncePerProcess\\('${entry.file}'\\)`).test(text) }).toEqual({
        file: entry.file,
        claims: true,
      })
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

  it('catches top-level effects and lets declarations and processSingleton through', () => {
    const effects = (text: string) =>
      findTopLevelEffects({ rel: 'lib/x/y.ts', abs: path.join(REPO_ROOT, 'lib/x/y.ts'), text }).map((i) => i.name)
    expect(
      effects(
        [
          "'use server'",
          "import { processSingleton } from '@/lib/utils/process-singleton'",
          'export const LIMIT = 3',
          'const log = logger.child({ module: "x" })',
          "const watchers = processSingleton('x.watchers', () => new Map())",
          "processSingleton('x.bridge', () => onWritten(() => {}))",
          'void _assertAllListed',
          'function f() { setInterval(() => {}, 10) }',
          'export class C {}',
          'type T = string',
        ].join('\n'),
      ),
    ).toEqual([])
    expect(
      effects(
        [
          'setInterval(sweep, 1000)',
          "process.on('exit', close)",
          "process.on('SIGTERM', close)",
          'registerThing(handler)',
          'if (ready) start()',
          'const timer = setTimeout(go, 10)',
          "const off = bus.on('x', go)",
          'const watcher = fs.watch(dir, go)',
          'void start()',
          'main().catch(fail)',
          'const unsubscribe = onWritten(refresh)',
          'const id = registerHandler(go)',
          'const sub = store.subscribeToChanges(go)',
          'const server = listenOn(port)',
          'const stop = watchFolder(dir)',
          'export default registerPlugin(go)',
        ].join('\n'),
      ),
    ).toEqual([
      'setInterval', 'process.on', 'process.on#2', 'registerThing', 'if', 'setTimeout', 'bus.on', 'fs.watch', 'start', 'main().catch',
      'onWritten', 'registerHandler', 'store.subscribeToChanges', 'listenOn', 'watchFolder', 'registerPlugin',
    ])
    // A declaration whose callee only looks like one of these is not an effect.
    expect(effects(['const onlyThree = take(3)', 'const registry = createRegistry()', 'export default makeConfig()'].join('\n'))).toEqual([])
  })

  it('covers lib/ outside the ui layer and without client files, and server/', () => {
    const rels = new Set(serverSourceFiles().map((f) => f.rel))
    expect(rels).toContain('lib/logger.ts')
    expect(rels).toContain('server/app.ts')
    expect(rels).toContain('server/routes/v1/system/unlock/route.ts')
    expect(rels).not.toContain('lib/realtime/client.ts') // 'use client'
    expect(rels).not.toContain('lib/hooks/use-atlas.ts') // ui layer
    expect([...rels].some((r) => /(^|\/)(__tests__|__mocks__)\//.test(r) || /\.test\.tsx?$/.test(r))).toBe(false)
  })
})
