/**
 * The start-up phase table and its runner (refactor-4-17-layering.md §5.7;
 * docs/developer/rules/platform.md, "Start-up phases").
 *
 *  - The table: ids unique, the server's order frozen (the 41 blocks
 *    `register()` ran on 2026-12-11, S10.P10's trace), every `needs` id
 *    earlier, roles exact, the table modules loading nothing that could load
 *    the logger before the database key.
 *  - The orders that used to be read from `instrumentation.ts` as text:
 *    seeding after file storage and the structural-table check; the
 *    start-up migrations gate set before the locked-mode halt and cleared
 *    after the migrations, before the plugin phases; the retired database
 *    path variables refused before anything opens a database. Each is a
 *    phase's place in the table and the call inside its `run`.
 *  - The runner, with mocked bodies: `'halt'` stops; each `onError` behaves as
 *    specified; fire-and-forget phases do not block; a skipped role logs at
 *    debug; the phase lines go to the console before there is a logger and
 *    through it after.
 */

import fs from 'fs'
import path from 'path'
import ts from 'typescript'

import { SERVER_STARTUP_PHASES } from '@/lib/startup/phases/server'
import { createChildStartupPhases } from '@/lib/startup/phases/child'
import {
  createStartupContext,
  runStartupPhases,
  STARTUP_PHASE_FINISHED,
  STARTUP_PHASE_SKIPPED,
  STARTUP_PHASE_STARTED,
} from '@/lib/startup/phases/runner'
import type { StartupContext, StartupPhase } from '@/lib/startup/phases/types'
import { operationsOpenSince } from '@/lib/process/open-operations'

const ROOT = path.join(__dirname, '../../../..')
const SERVER_TABLE = path.join(ROOT, 'lib/startup/phases/server.ts')

/** The server's start-up as `register()` ran it on 2026-12-11 (S10.P10's trace). */
const FROZEN_SERVER_ORDER = [
  'materialize-cloud-files',
  'provision-db-key',
  'boot-progress',
  'locked-mode-gate',
  'enforce-single-user',
  'refuse-retired-db-paths',
  'ensure-data-directories',
  'claim-instance-lock',
  'notice-legacy-data',
  'encrypt-databases',
  'version-guard',
  'mount-index-gate',
  'daily-db-optimize',
  'run-migrations',
  'repair-text-embeddings',
  'mark-migrations-settled',
  'plugin-updates',
  'initialize-plugins',
  'file-storage',
  'verify-structural-tables',
  'settle-interrupted-store-work',
  'ensure-built-in-stores',
  'seed-initial-data',
  'character-vault-backfill',
  'mount-point-scan',
  'reap-orphaned-store-children',
  'project-store-backfill',
  'rekey-project-roleplay-templates',
  'project-scenarios',
  'group-store-backfill',
  'group-scenarios',
  'general-scenarios-folder',
  'general-state-file',
  'settle-legacy-file-references',
  'schedulers-and-watchers',
  'reconcile-conversation-rendering',
  'reconcile-chat-message-fts',
  'reconcile-help-docs',
  'reconcile-embedding-dimensions',
  'requeue-unembedded-chunks',
  'prune-embedding-status',
  'builtin-refit-check',
  'rewrite-commonplace-mirrors',
  'settle-owed-removals',
  'repair-woken-memories',
  'mark-ready',
  'track-background-settling',
]

const childPhases = createChildStartupPhases({
  initDatabase: async () => undefined,
  initPlugins: async () => undefined,
})

const ids = SERVER_STARTUP_PHASES.map((p) => p.id)
const at = (id: string): number => {
  const index = ids.indexOf(id)
  expect(index).toBeGreaterThan(-1)
  return index
}
const phase = (id: string): StartupPhase => SERVER_STARTUP_PHASES[at(id)]

/** The source of one server phase: from its `id:` line to the next phase's. */
const tableSource = fs.readFileSync(SERVER_TABLE, 'utf8')
function phaseSource(id: string): string {
  const start = tableSource.indexOf(`id: '${id}'`)
  expect(start).toBeGreaterThan(-1)
  const next = tableSource.indexOf("id: '", start + 1)
  return tableSource.slice(start, next === -1 ? undefined : next)
}
/** The ids of the server phases whose source holds `needle`. */
function phasesCalling(needle: string): string[] {
  return ids.filter((id) => phaseSource(id).includes(needle))
}

describe('the phase tables', () => {
  it('has unique ids in each table', () => {
    expect(new Set(ids).size).toBe(ids.length)
    const childIds = childPhases.map((p) => p.id)
    expect(new Set(childIds).size).toBe(childIds.length)
  })

  it("runs the server's phases in the frozen order", () => {
    expect(ids).toEqual(FROZEN_SERVER_ORDER)
  })

  it("runs the child's two phases in order", () => {
    expect(childPhases.map((p) => p.id)).toEqual(['connect-databases', 'load-plugins'])
  })

  it.each([
    ['server', SERVER_STARTUP_PHASES],
    ['job-child', childPhases],
  ] as const)('puts every %s phase need earlier in its table', (_role, phases) => {
    const problems: string[] = []
    phases.forEach((p, index) => {
      for (const need of p.needs ?? []) {
        const needAt = phases.findIndex((q) => q.id === need)
        if (needAt === -1) problems.push(`${p.id} needs ${need}, which is not in the table`)
        else if (needAt >= index) problems.push(`${p.id} needs ${need}, which runs later`)
      }
    })
    expect(problems).toEqual([])
  })

  it('gives every server phase the server role and every child phase the job-child role, and nothing else', () => {
    for (const p of SERVER_STARTUP_PHASES) expect({ id: p.id, roles: p.roles }).toEqual({ id: p.id, roles: ['server'] })
    for (const p of childPhases) expect({ id: p.id, roles: p.roles }).toEqual({ id: p.id, roles: ['job-child'] })
  })

  it('declares the error handling each block had', () => {
    const propagate = SERVER_STARTUP_PHASES.filter((p) => p.onError === 'propagate').map((p) => p.id)
    expect(propagate).toEqual([
      'materialize-cloud-files',
      'provision-db-key',
      'boot-progress',
      'locked-mode-gate',
      'enforce-single-user',
    ])
    expect(phase('daily-db-optimize').onError).toEqual({
      level: 'error',
      message: 'Daily database optimize failed — continuing startup',
    })
    expect(phase('reconcile-chat-message-fts').onError).toEqual({
      level: 'warn',
      message: 'Chat message FTS reconciliation failed',
    })
    expect(phase('settle-legacy-file-references').onError).toBe('fail-startup')
    expect(phase('track-background-settling').needs).toEqual([
      'character-vault-backfill',
      'mount-point-scan',
      'settle-legacy-file-references',
    ])
  })

  it('declares progress only where a block opened with its state phase and label', () => {
    const declared = SERVER_STARTUP_PHASES.filter((p) => p.progress).map((p) => [p.id, p.progress])
    expect(declared).toEqual([
      ['run-migrations', { rawLabel: 'subsystem:migrations:start', statePhase: 'migrations' }],
      [
        'plugin-updates',
        {
          rawLabel: 'subsystem:plugin-updates:start',
          prettyLabel: 'Polishing the plugin brass',
          statePhase: 'plugin-updates',
        },
      ],
      ['seed-initial-data', { rawLabel: 'subsystem:seeding', statePhase: 'seeding' }],
    ])
    expect(phasesCalling('markStartupMigrationsPending()')).toEqual(['boot-progress'])
    expect(phaseSource('boot-progress').indexOf('markStartupMigrationsPending()')).toBeLessThan(
      phaseSource('boot-progress').indexOf("setCurrent('subsystem:booting')"),
    )
  })

  it('loads nothing before the database key that could load the logger', () => {
    const imports = (file: string) => {
      const source = ts.createSourceFile(file, fs.readFileSync(path.join(ROOT, file), 'utf8'), ts.ScriptTarget.Latest, true)
      return source.statements
        .filter(ts.isImportDeclaration)
        .filter((d) => !d.importClause?.isTypeOnly)
        .map((d) => (d.moduleSpecifier as ts.StringLiteral).text)
    }
    expect(imports('lib/startup/phases/server.ts')).toEqual(['@/lib/error-utils', '@/lib/process/open-operations'])
    expect(imports('lib/startup/phases/child.ts')).toEqual([])
    expect(imports('lib/startup/phases/types.ts')).toEqual([])
    expect(imports('lib/startup/phases/runner.ts')).toEqual(['@/lib/error-utils', '@/lib/startup/failure-text', '@/lib/logging/level', '@/lib/process/open-operations'])
    expect(imports('lib/process/open-operations.ts')).toEqual(['@/lib/utils/process-singleton'])
    expect(imports('lib/startup/failure-text.ts')).toEqual(['@/lib/public-error-text'])
    expect(imports('lib/public-error-text.ts')).toEqual(['@/lib/error-utils', '@/lib/database/repository-errors', '@/lib/utils/process-singleton'])
    expect(imports('lib/database/repository-errors.ts')).toEqual([])
    expect(imports('lib/utils/process-singleton.ts')).toEqual([])
    expect(imports('lib/error-utils.ts')).toEqual([])
    expect(imports('lib/logging/level.ts')).toEqual([])
  })
})

describe('the start-up orders the table holds', () => {
  it('seeds initial data after file storage and the structural-table check', () => {
    // The sample characters' vaults need the mount-index tables, which the
    // structural-table check creates, and file storage must be initialised.
    expect(phasesCalling('fileStorageManager.initialize()')).toEqual(['file-storage'])
    expect(phasesCalling('await verifyStructuralTables()')).toEqual(['verify-structural-tables'])
    expect(phasesCalling('await seedInitialData()')).toEqual(['seed-initial-data'])
    expect(at('seed-initial-data')).toBeGreaterThan(at('file-storage'))
    expect(at('seed-initial-data')).toBeGreaterThan(at('verify-structural-tables'))
  })

  it('makes the built-in stores before the seeding and before the steps that write into General', () => {
    expect(phasesCalling('await ensureBuiltInStores()')).toEqual(['ensure-built-in-stores'])
    const made = at('ensure-built-in-stores')
    expect(made).toBeGreaterThan(at('verify-structural-tables'))
    expect(made).toBeGreaterThan(at('settle-interrupted-store-work'))
    for (const id of ['seed-initial-data', 'character-vault-backfill', 'general-scenarios-folder', 'general-state-file']) {
      expect({ id, after: at(id) > made }).toEqual({ id, after: true })
    }
  })

  it('asks for the vectors of document chunks behind every scan and the dimension reconcile', () => {
    expect(phasesCalling('requeueUnembeddedChunks({ act: true })')).toEqual(['requeue-unembedded-chunks'])
    expect(phase('requeue-unembedded-chunks').needs).toEqual(['mount-point-scan', 'reconcile-embedding-dimensions'])
    const source = phaseSource('requeue-unembedded-chunks')
    const waits = /Promise\.allSettled\(\[([^\]]+)\]\)/.exec(source)?.[1].split(',').map((wait) => wait.trim())
    expect(waits).toEqual(['ctx.mountScanSettled', 'ctx.folderScanSettled', 'ctx.embeddingDimensionsSettled'])
    // Each of them is set by the phase that starts the work, before this one.
    for (const [wait, id] of [
      ['ctx.mountScanSettled = ', 'mount-point-scan'],
      ['ctx.folderScanSettled = ', 'mount-point-scan'],
      ['ctx.embeddingDimensionsSettled = ', 'reconcile-embedding-dimensions'],
    ]) expect(phasesCalling(wait)).toEqual([id])
  })

  it('sets the start-up migrations gate once, before the locked-mode halt', () => {
    expect(tableSource.split('markStartupMigrationsPending(').length - 1).toBe(1)
    expect(phasesCalling('markStartupMigrationsPending()')).toEqual(['boot-progress'])
    const gate = phaseSource('locked-mode-gate')
    expect(gate).toContain('if (startupState.isLockedMode()) {')
    expect(gate.indexOf("return 'halt';")).toBeGreaterThan(gate.indexOf('if (startupState.isLockedMode()) {'))
    expect(at('boot-progress')).toBeLessThan(at('locked-mode-gate'))
  })

  it('clears the gate once, after the migrations and before the plugin phases', () => {
    expect(tableSource.split('markStartupMigrationsSettled(').length - 1).toBe(1)
    expect(phasesCalling('markStartupMigrationsSettled()')).toEqual(['mark-migrations-settled'])
    expect(phasesCalling('await migrationRunner.runMigrations(')).toEqual(['run-migrations'])
    expect(phase('plugin-updates').progress?.statePhase).toBe('plugin-updates')
    expect(phasesCalling("startupState.setPhase('plugins')")).toEqual(['initialize-plugins'])

    const settled = at('mark-migrations-settled')
    expect(settled).toBeGreaterThan(at('run-migrations'))
    expect(settled).toBeLessThan(at('plugin-updates'))
    expect(settled).toBeLessThan(at('initialize-plugins'))
    for (const id of phasesCalling('initializePlugins')) expect(at(id)).toBeGreaterThan(settled)
  })

  it('refuses the retired database path variables before it claims the lock, converts, guards, optimizes or migrates', () => {
    expect(phasesCalling('assertNoRetiredDatabasePathOverrides();')).toEqual(['refuse-retired-db-paths'])
    const check = at('refuse-retired-db-paths')
    for (const [needle, id] of [
      ['claimInstanceLockForStartup()', 'claim-instance-lock'],
      ['convertDatabaseToEncrypted(mainDbPath', 'encrypt-databases'],
      ['checkVersionGuard()', 'version-guard'],
      ['runDailyDbOptimize()', 'daily-db-optimize'],
      ['migrationRunner.runMigrations(', 'run-migrations'],
    ]) {
      expect(phasesCalling(needle)).toEqual([id])
      expect(check).toBeLessThan(at(id))
    }
  })

  it('looks for the mount index file before anything could make, optimize or back up a new one', () => {
    expect(phasesCalling('await findMountIndexProblem()')).toEqual(['mount-index-gate'])
    expect(phaseSource('mount-index-gate')).toContain("return 'halt';")
    expect(at('mount-index-gate')).toBe(at('version-guard') + 1)
    for (const id of ['daily-db-optimize', 'run-migrations', 'verify-structural-tables']) {
      expect({ id, after: at(id) > at('mount-index-gate') }).toEqual({ id, after: true })
    }
  })

  it('reports a held event loop from before the first scheduler until the server shuts down', () => {
    const source = phaseSource('schedulers-and-watchers')
    // Each call is matched as a statement on its own line, so one that is commented out does not count.
    const started = /^ *const (\w+) = startHeldLoopReports\(\);$/m.exec(source)
    expect(started).not.toBeNull()
    const firstScheduler = /^ *scheduleCleanup\(\);$/m.exec(source)
    expect(firstScheduler).not.toBeNull()
    expect(started!.index).toBeLessThan(firstScheduler!.index)
    // The stop it returned, and no other, is what the shutdown calls.
    const drained = /^ *registerShutdownDrain\('held event loop reports', async \(\) => (\w+)\(\)\);$/m.exec(source)
    expect(drained?.[1]).toBe(started![1])
  })
})

// ─── The runner ──────────────────────────────────────────────────────────────

function mockedContext() {
  const calls: string[] = []
  const logger = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn((message: string) => calls.push(`log.error ${message}`)),
  }
  const startupState = {
    setError: jest.fn((m: string) => calls.push(`setError ${m}`)),
    setPhase: jest.fn((p: string) => calls.push(`setPhase ${p}`)),
  }
  const startupProgress = {
    setCurrent: jest.fn((label: string) => calls.push(`setCurrent ${label}`)),
    publish: jest.fn((e: { rawLabel: string }) => calls.push(`publish ${e.rawLabel}`)),
  }
  const ctx = createStartupContext({
    logger: logger as unknown as StartupContext['logger'],
    startupState: startupState as unknown as StartupContext['startupState'],
    startupProgress: startupProgress as unknown as StartupContext['startupProgress'],
    errorLogContext: 'instrumentation.register',
  })
  return { ctx, logger, startupState, startupProgress, calls }
}

function serverPhase(id: string, onError: StartupPhase['onError'], run: StartupPhase['run'], extra: Partial<StartupPhase> = {}): StartupPhase {
  return { id, roles: ['server'], onError, run, ...extra }
}

describe('runStartupPhases', () => {
  const originalLevel = process.env.LOG_LEVEL
  let consoleDebug: jest.SpyInstance

  beforeEach(() => {
    consoleDebug = jest.spyOn(console, 'debug').mockImplementation(() => undefined)
  })

  afterEach(() => {
    consoleDebug.mockRestore()
    if (originalLevel === undefined) delete process.env.LOG_LEVEL
    else process.env.LOG_LEVEL = originalLevel
  })

  it('runs the phases in order and completes', async () => {
    const order: string[] = []
    const { ctx } = mockedContext()
    const outcome = await runStartupPhases(
      [
        serverPhase('a', 'fail-startup', async () => { order.push('a') }),
        serverPhase('b', 'fail-startup', async () => { order.push('b') }),
      ],
      'server',
      ctx,
    )
    expect(order).toEqual(['a', 'b'])
    expect(outcome).toBe('completed')
  })

  it('marks each phase open under its id while it runs, one that throws included', async () => {
    const seen: string[][] = []
    const look = () => { seen.push(operationsOpenSince(performance.now())) }
    const { ctx } = mockedContext()
    await runStartupPhases(
      [
        serverPhase('a', { level: 'warn', message: 'x' }, async () => { look(); throw new Error('deliberate') }),
        serverPhase('b', 'fail-startup', async () => { look() }),
      ],
      'server',
      ctx,
    )
    look()
    expect(seen).toEqual([['start-up: a'], ['start-up: b'], []])
  })

  it('marks the plugin update check open while it asks, and not while it waits for the plugin load (S13.P29)', async () => {
    const open = () => operationsOpenSince(performance.now())
    const LABEL = 'start-up, in the background: plugin-updates'
    const turn = () => new Promise<void>((resolve) => { setImmediate(resolve) })
    let loaded: () => void = () => undefined
    let answered: () => void = () => undefined
    const checkForUpdates = jest.fn(() => new Promise<unknown[]>((_, reject) => { answered = () => reject(new Error('offline')) }))
    const initializePlugins = jest.fn(() => new Promise<void>((resolve) => { loaded = resolve }))
    jest.doMock('@/lib/startup/plugin-initialization', () => ({ initializePlugins }))
    jest.doMock('@/lib/plugins/installer', () => ({ getInstalledPlugins: async () => [{ name: 'qtap-plugin-lamp' }] }))
    jest.doMock('@/lib/plugins/version-checker', () => ({ checkForUpdates, summarizeUpdateCheck: jest.fn() }))
    try {
      const clearPluginUpdateCheckPending = jest.fn()
      const { ctx, logger } = mockedContext()
      Object.assign(ctx.startupState!, { markPluginUpdateCheckStarted: jest.fn(), clearPluginUpdateCheckPending })
      await phase('plugin-updates').run(ctx)
      while (initializePlugins.mock.calls.length === 0) await turn()
      expect(open()).toEqual([])

      loaded()
      while (checkForUpdates.mock.calls.length === 0) await turn()
      expect(open()).toEqual([LABEL])

      answered()
      await turn()
      expect(open()).toEqual([])
      expect(clearPluginUpdateCheckPending).toHaveBeenCalledTimes(1)
      expect(logger.warn).toHaveBeenCalledWith('Plugin update check failed; nothing was changed', expect.objectContaining({ error: 'offline' }))
    } finally {
      for (const id of ['@/lib/startup/plugin-initialization', '@/lib/plugins/installer', '@/lib/plugins/version-checker']) jest.dontMock(id)
    }
  })

  // Every fire-and-forget step the table starts: the phase, and the functions
  // it calls in the background, with how often.
  it.each([
    ['character-vault-backfill', '@/lib/startup/backfill-character-vaults', 'backfillCharacterVaults', 1],
    ['mount-point-scan', '@/lib/repositories/factory', 'settleChunkCounts', 1],
    ['mount-point-scan', '@/lib/mount-index/scan-runner', 'scanAllMountPoints', 2],
    ['mount-point-scan', '@/lib/mount-index/backfill-upload-blob-text', 'backfillUploadBlobText', 1],
    ['settle-legacy-file-references', '@/lib/startup/settle-legacy-file-references', 'settleLegacyFileReferences', 1],
    ['reconcile-conversation-rendering', '@/lib/startup/reconcile-conversation-rendering', 'reconcileConversationRendering', 1],
    ['reconcile-embedding-dimensions', '@/lib/startup/reconcile-embedding-dimensions', 'reconcileEmbeddingDimensions', 1],
    ['prune-embedding-status', '@/lib/embedding/prune-embedding-status', 'pruneEmbeddingStatus', 1],
    ['builtin-refit-check', '@/lib/embedding/builtin-refit-policy', 'checkBuiltinRefit', 1],
    ['rewrite-commonplace-mirrors', '@/lib/startup/rewrite-commonplace-mirrors', 'rewriteCommonplaceMirrorsOnce', 1],
    ['settle-owed-removals', '@/lib/file-storage/settle-removals', 'settleOwedRemovals', 1],
    ['repair-woken-memories', '@/lib/startup/repair-woken-memories', 'repairWokenMemoriesOnce', 1],
  ])('marks the background work of %s open from its first line: %s %s', async (id, module, name, times) => {
    const seen: string[][] = []
    const look = () => { seen.push(operationsOpenSince(performance.now())) }
    const settleChunkCounts = async () => { if (name === 'settleChunkCounts') look(); return 0 }
    const mocks: Record<string, Record<string, unknown>> = {
      '@/lib/repositories/factory': { getRepositories: () => ({ docMountFileLinks: { settleChunkCounts } }) },
      '@/lib/mount-index/scan-runner': { scanAllMountPoints: async () => [] },
      '@/lib/mount-index/backfill-upload-blob-text': { backfillUploadBlobText: async () => undefined },
    }
    // The vault backfill leads a chain of real steps, so it fails, which ends the chain.
    const fails = id === 'character-vault-backfill'
    if (name !== 'settleChunkCounts') mocks[module] = { [name]: async () => { look(); if (fails) throw new Error('no vaults today') } }
    for (const [path, exports] of Object.entries(mocks)) jest.doMock(path, () => exports)
    try {
      const { ctx, logger } = mockedContext()
      await phase(id).run(ctx)
      for (let i = 0; i < 10; i++) await new Promise<void>((resolve) => { setImmediate(resolve) })
      expect(seen).toEqual(Array(times).fill([`start-up, in the background: ${id}`]))
      expect(operationsOpenSince(performance.now())).toEqual([])
      expect(logger.warn.mock.calls).toEqual(fails
        ? [['Error during character vault backfill or physical-file migration', expect.objectContaining({ error: 'no vaults today' })]]
        : [])
    } finally {
      for (const path of Object.keys(mocks)) jest.dontMock(path)
      jest.resetModules()
    }
  })

  it('logs a vault backfill that throws before its first wait, and still settles', async () => {
    jest.doMock('@/lib/startup/backfill-character-vaults', () => ({
      backfillCharacterVaults: () => { throw new Error('no vaults today') },
    }))
    try {
      const { ctx, logger } = mockedContext()
      await phase('character-vault-backfill').run(ctx)
      await expect(ctx.vaultBackfillSettled).resolves.toBeUndefined()
      expect(logger.warn).toHaveBeenCalledWith(
        'Error during character vault backfill or physical-file migration',
        expect.objectContaining({ error: 'no vaults today' }),
      )
    } finally {
      jest.dontMock('@/lib/startup/backfill-character-vaults')
      jest.resetModules()
    }
  })

  it("stops at 'halt' and resolves", async () => {
    const later = jest.fn(async () => undefined)
    const { ctx, startupState } = mockedContext()
    const outcome = await runStartupPhases(
      [serverPhase('gate', 'propagate', async () => 'halt'), serverPhase('later', 'fail-startup', later)],
      'server',
      ctx,
    )
    expect(outcome).toBe('halted')
    expect(later).not.toHaveBeenCalled()
    expect(startupState.setPhase).not.toHaveBeenCalled()
  })

  it("rethrows from a 'propagate' phase and runs nothing after it", async () => {
    const later = jest.fn(async () => undefined)
    const { ctx, logger } = mockedContext()
    await expect(
      runStartupPhases(
        [serverPhase('key', 'propagate', async () => { throw new Error('no key') }), serverPhase('later', 'fail-startup', later)],
        'server',
        ctx,
      ),
    ).rejects.toThrow('no key')
    expect(later).not.toHaveBeenCalled()
    expect(logger.error).not.toHaveBeenCalled()
  })

  it("does the bottom catch's work for a 'fail-startup' phase, in its order, and stops", async () => {
    const later = jest.fn(async () => undefined)
    const { ctx, logger, startupProgress, calls } = mockedContext()
    const outcome = await runStartupPhases(
      [serverPhase('dirs', 'fail-startup', async () => { throw new Error('boom') }), serverPhase('later', 'fail-startup', later)],
      'server',
      ctx,
    )
    expect(outcome).toBe('failed')
    expect(later).not.toHaveBeenCalled()
    expect(logger.error).toHaveBeenCalledWith('Fatal error initializing services', {
      context: 'instrumentation.register',
      phase: 'dirs',
      error: 'boom',
      stack: expect.stringContaining('boom'),
    })
    const told = 'boom. Start-up stopped at the step "dirs". The server\'s log has the full account.'
    expect(startupProgress.publish).toHaveBeenCalledWith({ rawLabel: 'subsystem:errored', level: 'error', detail: told })
    expect(calls).toEqual([
      'log.error Fatal error initializing services',
      `setError ${told}`,
      'setPhase failed',
      'publish subsystem:errored',
    ])
  })

  it("rethrows a 'fail-startup' error raised before there is state to record it in", async () => {
    await expect(
      runStartupPhases([serverPhase('early', 'fail-startup', async () => { throw new Error('too early') })], 'server'),
    ).rejects.toThrow('too early')
  })

  it.each(['warn', 'error'] as const)('logs a phase with its own catch at %s and goes on', async (level) => {
    const later = jest.fn(async () => undefined)
    const { ctx, logger } = mockedContext()
    const outcome = await runStartupPhases(
      [
        serverPhase('optional', { level, message: 'Optional thing failed' }, async () => { throw new Error('deliberate optional failure') }),
        serverPhase('later', 'fail-startup', later),
      ],
      'server',
      ctx,
    )
    expect(outcome).toBe('completed')
    expect(later).toHaveBeenCalledTimes(1)
    expect(logger[level]).toHaveBeenCalledWith('Optional thing failed', {
      context: 'instrumentation.register',
      error: 'deliberate optional failure',
    })
  })

  it('does not wait for the work a fire-and-forget phase starts', async () => {
    let started = false
    const later = jest.fn(async () => undefined)
    const { ctx } = mockedContext()
    const outcome = await runStartupPhases(
      [
        serverPhase('background', { level: 'warn', message: 'x' }, async (c) => {
          started = true
          c.vaultBackfillSettled = new Promise(() => undefined)
        }),
        serverPhase('later', 'fail-startup', later),
      ],
      'server',
      ctx,
    )
    expect(started).toBe(true)
    expect(later).toHaveBeenCalledTimes(1)
    expect(outcome).toBe('completed')
  })

  it('sets a declared state phase, then the label, before the run', async () => {
    const { ctx, calls } = mockedContext()
    await runStartupPhases(
      [
        serverPhase('migrations', 'fail-startup', async () => { calls.push('run') }, {
          progress: { rawLabel: 'subsystem:plugin-updates:start', prettyLabel: 'Polishing the plugin brass', statePhase: 'plugin-updates' },
        }),
      ],
      'server',
      ctx,
    )
    expect(calls).toEqual(['setPhase plugin-updates', 'setCurrent subsystem:plugin-updates:start', 'run'])
    expect(ctx.startupProgress!.setCurrent).toHaveBeenCalledWith('subsystem:plugin-updates:start', {
      prettyLabel: 'Polishing the plugin brass',
    })
  })

  it('fails the start-up when setting a declared label throws, whatever the phase catches itself', async () => {
    const run = jest.fn(async () => undefined)
    const { ctx, startupProgress, logger } = mockedContext()
    startupProgress.setCurrent.mockImplementationOnce(() => { throw new Error('no label') })
    const outcome = await runStartupPhases(
      [serverPhase('seed', { level: 'warn', message: 'seed failed' }, run, { progress: { rawLabel: 'subsystem:seeding', statePhase: 'seeding' } })],
      'server',
      ctx,
    )
    expect(outcome).toBe('failed')
    expect(run).not.toHaveBeenCalled()
    expect(logger.warn).not.toHaveBeenCalled()
    expect(logger.error).toHaveBeenCalledWith('Fatal error initializing services', expect.objectContaining({ error: 'no label' }))
  })

  it('skips a phase for another role and logs that at debug', async () => {
    const run = jest.fn(async () => undefined)
    const { ctx, logger } = mockedContext()
    await runStartupPhases([serverPhase('server-only', 'fail-startup', run)], 'job-child', ctx)
    expect(run).not.toHaveBeenCalled()
    expect(logger.debug).toHaveBeenCalledWith(STARTUP_PHASE_SKIPPED, {
      context: 'startup.trace',
      id: 'server-only',
      role: 'job-child',
    })
  })

  it("runs none of the server's phases in the job child", async () => {
    const { ctx, logger } = mockedContext()
    await expect(runStartupPhases(SERVER_STARTUP_PHASES, 'job-child', ctx)).resolves.toBe('completed')
    expect(logger.debug).toHaveBeenCalledTimes(SERVER_STARTUP_PHASES.length)
    for (const [message] of logger.debug.mock.calls) expect(message).toBe(STARTUP_PHASE_SKIPPED)
  })

  it('logs each phase through the logger once there is one: started, then finished with its duration', async () => {
    const { ctx, logger } = mockedContext()
    await runStartupPhases([serverPhase('run-migrations', 'fail-startup', async () => undefined)], 'server', ctx)
    expect(logger.debug).toHaveBeenNthCalledWith(1, STARTUP_PHASE_STARTED, { context: 'startup.trace', id: 'run-migrations' })
    expect(logger.debug).toHaveBeenNthCalledWith(2, STARTUP_PHASE_FINISHED, {
      context: 'startup.trace',
      id: 'run-migrations',
      durationMs: expect.any(Number),
    })
    expect(consoleDebug).not.toHaveBeenCalled()
  })

  it('logs to the console before there is a logger, and through the logger from the phase that loads it', async () => {
    process.env.LOG_LEVEL = 'debug'
    const { logger } = mockedContext()
    const ctx = createStartupContext()
    await runStartupPhases(
      [
        serverPhase('provision-db-key', 'propagate', async () => undefined),
        serverPhase('boot-progress', 'propagate', async (c) => { c.logger = logger as unknown as StartupContext['logger'] }),
        serverPhase('locked-mode-gate', 'propagate', async () => undefined),
      ],
      'server',
      ctx,
    )
    expect(consoleDebug.mock.calls).toEqual([
      ['[startup] Startup phase started: provision-db-key'],
      [expect.stringMatching(/^\[startup\] Startup phase finished: provision-db-key \(\d+ ms\)$/)],
      ['[startup] Startup phase started: boot-progress'],
    ])
    expect(logger.debug.mock.calls.map(([message, fields]) => [message, fields.id])).toEqual([
      [STARTUP_PHASE_FINISHED, 'boot-progress'],
      [STARTUP_PHASE_STARTED, 'locked-mode-gate'],
      [STARTUP_PHASE_FINISHED, 'locked-mode-gate'],
    ])
  })

  it.each(['info', 'warn', 'error', undefined])('writes nothing to the console without a logger when LOG_LEVEL is %s', async (level) => {
    if (level === undefined) delete process.env.LOG_LEVEL
    else process.env.LOG_LEVEL = level
    await runStartupPhases([serverPhase('materialize-cloud-files', 'propagate', async () => undefined)], 'server')
    expect(consoleDebug).not.toHaveBeenCalled()
  })
})

describe("the job child's phases", () => {
  it('logs a failed database connect at error, with no context field, and still loads the plugins', async () => {
    const initPlugins = jest.fn(async () => undefined)
    const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
    const outcome = await runStartupPhases(
      createChildStartupPhases({ initDatabase: () => Promise.reject(new Error('locked')), initPlugins }),
      'job-child',
      createStartupContext({ logger: logger as unknown as StartupContext['logger'] }),
    )
    expect(outcome).toBe('completed')
    expect(initPlugins).toHaveBeenCalledTimes(1)
    expect(logger.info).not.toHaveBeenCalled()
    expect(logger.error).toHaveBeenCalledWith(
      'Failed to connect the database backend in child; jobs needing it will fail',
      { error: 'locked' },
    )
  })

  it('logs a failed plugin load at error', async () => {
    const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
    await runStartupPhases(
      createChildStartupPhases({ initDatabase: async () => undefined, initPlugins: () => Promise.reject(new Error('boom')) }),
      'job-child',
      createStartupContext({ logger: logger as unknown as StartupContext['logger'] }),
    )
    expect(logger.info).toHaveBeenCalledWith('Database backend connected in child')
    expect(logger.error).toHaveBeenCalledWith(
      'Failed to initialize plugin registry in child; LLM/embedding handlers will fail until restart',
      { error: 'boom' },
    )
  })
})
