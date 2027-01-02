/**
 * Fences for rules that have no other test holding them. Four are in
 * `docs/developer/rules/data-and-jobs.md`: an open database is copied to a file by
 * `snapshotDatabase`, periodic timers go through
 * `createIntervalScheduler`, only `lib/process-lifecycle.ts` answers a stop
 * signal, and a repository's find-then-create goes through `upsertByKey`.
 * One is in `tools-and-consoles.md`: a plugin is asked for its tools through the
 * tool registry, which limits the wait.
 */

import ts from 'typescript'

import { defineFence, hitAt, type FenceFile, type Hit } from '../../helpers/fence'

defineFence({
  name: 'a copy of an open database',
  door: 'snapshotDatabase (lib/database/backends/sqlite/snapshot.ts), which leaves no partial file and copies beside an open transaction',
  roots: ['lib', 'server', 'migrations'],
  extensions: ['.ts', '.tsx', '.mts'],
  sees: ['lib/database/backends/sqlite/snapshot.ts', 'migrations/scripts/cutover-characters-to-vault.ts'],
  find: /\bVACUUM\s+INTO\b/i,
  allowed: {
    'lib/database/backends/sqlite/snapshot.ts#copyInto': { reason: 'the door itself', matches: 1 },
    'lib/embedding/reapply-profile.ts#vacuumIntoBackup': {
      reason: 'the copy made before the vectors are shortened, from before the door; it can move to it',
      matches: 2,
    },
    'migrations/scripts/apply-embedding-profile-truncation.ts#vacuumIntoBackup': {
      reason: 'a released migration keeps its own copy, made on its own connection and found again by its name on a second attempt',
      matches: 1,
    },
  },
  catches: ["db.exec(`VACUUM INTO '${file}'`)"],
  passes: ["snapshotDatabase('main', file)", "db.exec('VACUUM')"],
})

defineFence({
  name: 'periodic timers',
  door: 'createIntervalScheduler (lib/background-jobs/interval-scheduler.ts), which stops at a lock and drains at shutdown',
  roots: ['lib', 'server'],
  extensions: ['.ts', '.tsx', '.mts'],
  exclude: ['lib/ui'],
  sees: ['lib/background-jobs/interval-scheduler.ts', 'server/listener.ts', 'server/dev.mts'],
  find: /\bsetInterval\s*\(/,
  allowed: {
    'lib/background-jobs/interval-scheduler.ts#begin': {
      reason: 'the door itself',
      matches: 1,
    },
    'lib/background-jobs/host/job-dispatcher.ts#startDispatcher': {
      reason: 'the claim loop and the stuck-job sweep live and die with the job child: `stopDispatcher` clears both whenever the processor stops',
      matches: 2,
    },
    'lib/backup/temporary-storage.ts#ensureSweepRunning': {
      reason: 'runs only while an archive waits on disk, touches no database, and stops when the last one is gone, as at a lock',
      matches: 1,
    },
    'lib/database/backends/sqlite/database-protection.ts#startPeriodicCheckpoints': {
      reason: 'belongs to one open connection, which stops it before it closes',
      matches: 1,
    },
    'lib/database/backends/sqlite/instance-lock.ts#startLockHeartbeat': {
      reason: "the instance lock's own heartbeat, which must go on while the instance is locked",
      matches: 1,
    },
    'lib/pascal/intervention/registry.ts#hold': {
      reason: "keeps one waiting reply's stream open, and ends with the wait",
      matches: 1,
    },
    'lib/pascal/llm-research.ts#researchConsult': {
      reason: "keeps one reply's stream open, and ends with the consult",
      matches: 1,
    },
    'lib/process/event-loop-delay.ts#watchEventLoopDelay': {
      reason: 'samples the event loop between a start and a stop, and touches no database',
      matches: 1,
    },
    'lib/process/event-loop-delay.ts#startHeldLoopReports': {
      reason: 'measures the event loop for the whole life of the process, and touches no database',
      matches: 1,
    },
    'lib/progress/operation-progress-sse.ts#start': {
      reason: 'keeps one progress stream open, and ends with it',
      matches: 1,
    },
    'lib/realtime/client.ts#markAccepted': {
      reason: 'runs in the browser, for one socket',
      matches: 1,
    },
    'lib/services/chat-message/pre-compute.service.ts#runPreContextPreCompute': {
      reason: "keeps one reply's stream open until its context is built",
      matches: 1,
    },
    'server/listener.ts#drainListener': {
      reason: 'part of the shutdown itself: closes idle connections until the server has closed',
      matches: 1,
    },
    'server/routes/v1/chats/[id]/actions/memories.ts#start': {
      reason: 'the heartbeat of one streamed response, cleared when it ends',
      matches: 1,
    },
  },
  catches: [
    'const timer = setInterval(() => void sweep(), 60_000)',
    'state.timer = setInterval(sweep, EVERY_MS)',
  ],
  passes: [
    'let timer: ReturnType<typeof setInterval> | null = null',
    'clearInterval(timer)',
    "const scheduler = createIntervalScheduler({ key: 'jobs.example', run: sweep })",
  ],
})

const LISTENER_METHODS: ReadonlySet<string> = new Set([
  'on',
  'once',
  'addListener',
  'prependListener',
  'prependOnceListener',
])

const STOP_SIGNALS: ReadonlySet<string> = new Set(['SIGTERM', 'SIGINT', 'SIGHUP'])

function stopSignalListeners(file: FenceFile): Hit[] {
  const hits: Hit[] = []
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === 'process' &&
      LISTENER_METHODS.has(node.expression.name.text) &&
      node.arguments.length > 0
    ) {
      const first = node.arguments[0]
      if (!ts.isStringLiteralLike(first) || STOP_SIGNALS.has(first.text)) {
        hits.push(hitAt(file, node.getStart(), node.getWidth()))
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file.ast())
  return hits
}

defineFence({
  name: 'stop signals',
  door: 'registerShutdownDrain (lib/process-lifecycle.ts) for work that must finish before the process stops',
  roots: ['lib', 'server'],
  extensions: ['.ts', '.tsx', '.mts'],
  sees: ['lib/process-lifecycle.ts', 'server/main.ts', 'server/dev.mts'],
  find: stopSignalListeners,
  allowed: {
    'lib/process-lifecycle.ts': {
      reason: 'the door itself',
      matches: 3,
    },
    'lib/background-jobs/child/child-entry.ts': {
      reason: 'another process: the job child ignores the three signals and leaves its end to the parent',
      matches: 1,
    },
    'server/dev-supervisor.ts': {
      reason: 'another process: the development supervisor passes the signals on to the server',
      matches: 3,
    },
  },
  catches: [
    "process.on('SIGTERM', () => stop())",
    "process.once('SIGINT', stop)",
    'process.on(TERMINAL_CLOSED, stop)',
    "for (const signal of ['SIGINT', 'SIGHUP'] as const) process.on(signal, stop)",
  ],
  passes: [
    "process.on('disconnect', () => process.exit(0))",
    "child.kill('SIGTERM')",
    "registerShutdownDrain('http', () => drain())",
  ],
})

const FIND_METHOD = /^find[A-Z]/
const CREATE_METHOD = /^_?create(Sync)?$/

function findThenCreate(file: FenceFile): Hit[] {
  const hits: Hit[] = []
  const visitTop = (node: ts.Node): void => {
    if (ts.isMethodDeclaration(node) && node.body) {
      const within = node.name.getText()
      let searched = false
      const visitBody = (child: ts.Node): void => {
        if (
          ts.isCallExpression(child) &&
          ts.isPropertyAccessExpression(child.expression) &&
          child.expression.expression.kind === ts.SyntaxKind.ThisKeyword
        ) {
          const name = child.expression.name.text
          if (FIND_METHOD.test(name)) searched = true
          else if (searched && CREATE_METHOD.test(name)) {
            hits.push({ ...hitAt(file, child.getStart(), child.getWidth()), within })
          }
        }
        ts.forEachChild(child, visitBody)
      }
      visitBody(node.body)
      return
    }
    ts.forEachChild(node, visitTop)
  }
  visitTop(file.ast())
  return hits
}

// Sees only calls on `this` (`this.find…` then `this.create`); raw collection find-and-insert (e.g. built-in template seeders) is not seen.
defineFence({
  name: 'find then create',
  door: 'upsertByKey (lib/database/repositories/base.repository.ts), with a unique index behind the key',
  roots: ['lib/database/repositories'],
  sees: ['lib/database/repositories/base.repository.ts', 'lib/database/repositories/tags.repository.ts'],
  find: findThenCreate,
  allowed: {
    'lib/database/repositories/base.repository.ts#upsertByKey': {
      reason: 'the door itself',
      matches: 1,
    },
    'lib/database/repositories/doc-mount-points.repository.ts#create': {
      reason: 'reads every store to refuse a name that is taken, and never answers an existing row',
      matches: 1,
    },
  },
  // These three predate the fence; each goes when its method moves to `upsertByKey`, and the list only shrinks.
  baseline: {
    // Method `upsert`
    'lib/database/repositories/conversation-chunks.repository.ts': 1,
    // Method `upsertStatus`
    'lib/database/repositories/embedding-status.repository.ts': 1,
    // Method `findOrCreateByName`
    'lib/database/repositories/tags.repository.ts': 1,
  },
  catches: [
    'class R { async ensure(k: string) { const row = await this.findByName(k); if (row) return row; return this.create({ k }) } }',
    "class R { async ensure(k: string) { return this.safeWrite(async () => { const row = await this.findOneByFilter({ k }); return row ?? this._create({ k }) }, 'Error') } }",
    'class R { ensureSync(tx: UnitOfWork, k: string) { return this.findByKeySync(tx, k) ?? this.createSync(tx, { k }) } }',
  ],
  passes: [
    'class R { async ensure(k: string) { return this.upsertByKey({ key: { k }, create: () => ({ k }) }) } }',
    'class R { async read(k: string) { return this.findByName(k) } async add(k: string) { return this.create({ k }) } }',
  ],
})

defineFence({
  name: "a plugin's listing of its tools",
  door: 'toolRegistry.listPluginTools (lib/plugins/tool-registry.ts), which waits 30 seconds, ends at a Stop and shares the listing in flight',
  roots: ['lib', 'server'],
  extensions: ['.ts', '.tsx', '.mts'],
  // The plugin kit (`quilltap plugins validate`) runs in the CLI's own process, where no reply waits.
  exclude: ['lib/cli-core'],
  sees: ['lib/plugins/tool-registry.ts', 'server/routes/v1/tools/route.ts'],
  find: /\.(?:getToolDefinitions|getToolEffects|getToolHierarchy)!?(?:\?\.)?\s*\(/,
  allowed: {
    'lib/plugins/tool-registry.ts#readListing': { reason: 'the door itself', matches: 1 },
    'lib/plugins/tool-registry.ts#readHierarchy': { reason: 'part of the door', matches: 1 },
    'lib/plugins/tool-registry.ts#readEffects': { reason: 'part of the door', matches: 1 },
  },
  catches: ['const tools = await plugin.getToolDefinitions(config)', 'await plugin.getToolHierarchy?.(config)', 'await plugin.getToolEffects!(config)'],
  passes: ["typeof plugin.getToolHierarchy !== 'function'", 'await toolRegistry.listPluginTools(configs, { stopSignal })'],
})
