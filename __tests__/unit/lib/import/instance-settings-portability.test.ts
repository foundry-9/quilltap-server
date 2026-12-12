/**
 * @jest-environment node
 *
 * The complete Instance Settings export (refactor 4.17 spec 6, §5.5; #514).
 *
 * Two instances, each an in-memory `instance_settings` table and its own
 * profiles, templates, tags and characters. The export runs through the live
 * NDJSON writer on instance A, the archive is read back through the live
 * stream reader, and the records are imported into instance B.
 *
 *  - A state key and an unregistered key never travel (T-b): portability is
 *    by declaration, not "everything not on a deny list".
 *  - Ids inside a setting travel with the name of the row they name, and the
 *    receiving instance's row of that name supplies the id.
 *  - A name with no match leaves the field at its default, with a warning
 *    that says to import profiles first.
 *  - A built-in roleplay template id is kept as it is.
 *  - An archive from before `refs` keeps an id the receiving instance has and
 *    clears one it lacks.
 *  - A value its key's schema refuses is skipped with a warning.
 */

import path from 'path'
import { rawQuery } from '@/lib/database/manager'
import { getRepositories } from '@/lib/repositories/factory'
import { plainRepositoryMocks } from '../../../helpers/plain-repository-mocks'
import { createNdjsonStream } from '@/lib/export/ndjson-writer'
import { assembleExportFromStream } from '@/lib/import/quilltap-import-stream'
import { importInstanceSettings } from '@/lib/import/quilltap-import/import-configuration'
import { previewImport } from '@/lib/import/quilltap-import/preview'
import { listPortableInstanceSettings } from '@/lib/instance-settings'
import { builtInRoleplayTemplateId } from '@/lib/roleplay-templates/built-in-ids'
import type { ExportedInstanceSetting } from '@/lib/export/types'

jest.mock('@/lib/logger', () => {
  const log = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  return { logger: { ...log, child: jest.fn(() => log) } }
})

jest.mock('@/lib/plugins/registry', () => ({ getPlugin: jest.fn() }))

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'))

const USER = 'user-portability'

// Instance A (the exporter)
const A_NIGHT_DESK = '0a000000-0000-4000-8000-000000000001'
const A_GONE_PROFILE = '0a000000-0000-4000-8000-000000000002'
const A_LANTERN_IMAGES = '0a000000-0000-4000-8000-000000000003'
const A_TEMPLATE = '0a000000-0000-4000-8000-000000000004'
const A_TAG_HARBOUR = '0a000000-0000-4000-8000-000000000005'
const A_TAG_ORPHAN = '0a000000-0000-4000-8000-000000000006'
const SHARED_CHARACTER = '0c000000-0000-4000-8000-000000000001'
const A_ONLY_CHARACTER = '0a000000-0000-4000-8000-000000000007'

// Instance B (the importer)
const B_NIGHT_DESK = '0b000000-0000-4000-8000-000000000001'
const B_LANTERN_IMAGES = '0b000000-0000-4000-8000-000000000003'
const B_TEMPLATE = '0b000000-0000-4000-8000-000000000004'
const B_TAG_HARBOUR = '0b000000-0000-4000-8000-000000000005'
const B_KEEPS_THIS_PROFILE = '0b000000-0000-4000-8000-000000000009'

interface Row { id: string; name: string }
interface Instance {
  db: any
  connections: Row[]
  imageProfiles: Row[]
  roleplayTemplates: Row[]
  tags: Row[]
  characters: Row[]
}

function makeInstance(rows: Partial<Omit<Instance, 'db'>>): Instance {
  const db = new Database(':memory:')
  db.exec('CREATE TABLE "instance_settings" ("key" TEXT PRIMARY KEY, "value" TEXT NOT NULL)')
  return {
    db,
    connections: rows.connections ?? [],
    imageProfiles: rows.imageProfiles ?? [],
    roleplayTemplates: rows.roleplayTemplates ?? [],
    tags: rows.tags ?? [],
    characters: rows.characters ?? [],
  }
}

let current: Instance
let instances: Instance[] = []

function switchTo(instance: Instance) {
  current = instance
}

/** Store a value as the instance does: JSON, or `raw` text for a state key written that way. */
function store(instance: Instance, key: string, value: unknown, raw = false) {
  instance.db
    .prepare('INSERT OR REPLACE INTO "instance_settings" ("key", "value") VALUES (?, ?)')
    .run(key, raw ? String(value) : JSON.stringify(value))
}

function stored(instance: Instance, key: string): unknown {
  const row = instance.db.prepare('SELECT "value" FROM "instance_settings" WHERE "key" = ?').get(key)
  if (!row) return undefined
  try {
    return JSON.parse(row.value)
  } catch {
    return row.value
  }
}

const finder = (list: () => Row[]) => ({
  findAll: jest.fn(async () => list()),
  findById: jest.fn(async (id: string) => list().find((row) => row.id === id) ?? null),
})

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(rawQuery).mockImplementation((async (sql: string, params: unknown[] = []) => {
    const statement = current.db.prepare(sql)
    return statement.reader ? statement.all(...params) : (statement.run(...params), [])
  }) as never)
  jest.mocked(getRepositories).mockImplementation((() =>
    plainRepositoryMocks(
      {
        roleplayTemplates: finder(() => current.roleplayTemplates),
      },
      {
        connections: finder(() => current.connections),
        imageProfiles: finder(() => current.imageProfiles),
        tags: finder(() => current.tags),
        characters: finder(() => current.characters),
      }
    )) as never)
})

afterEach(() => {
  for (const instance of instances) instance.db.close()
  instances = []
})

function track(instance: Instance): Instance {
  instances.push(instance)
  return instance
}

async function readAllText(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let text = ''
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    if (value) text += decoder.decode(value, { stream: true })
  }
  return text + decoder.decode()
}

/** Export Instance Settings from `instance`: the archive's text and its records as the importer reads them. */
async function exportFrom(instance: Instance): Promise<{ text: string; settings: ExportedInstanceSetting[] }> {
  switchTo(instance)
  const text = await readAllText(createNdjsonStream({ type: 'instance-settings', scope: 'all' }))
  const lines = text.split('\n').filter((line) => line.length > 0).map((line) => JSON.parse(line))
  const assembled = await assembleExportFromStream(
    (async function* () {
      for (const line of lines) yield line
    })(),
  )
  return { text, settings: (assembled.data as { instanceSettings: ExportedInstanceSetting[] }).instanceSettings }
}

async function importInto(instance: Instance, settings: ExportedInstanceSetting[]) {
  switchTo(instance)
  const warnings: string[] = []
  const counts = await importInstanceSettings(settings, warnings)
  return { counts, warnings }
}

describe('what an Instance Settings export carries (T-b)', () => {
  it('carries the preference and setting keys, and never a state key or an unregistered key', async () => {
    const a = track(makeInstance({}))
    store(a, 'timezone', 'Pacific/Auckland')
    store(a, 'composer', { composerEmoji: false })
    store(a, 'taboo', { phrases: ['as an AI'] })
    store(a, 'headshoulders_backfill_enqueued_v1', '2026-11-01T00:00:00.000Z', true)
    store(a, 'wardrobe_folder_migrated_v1', 'true', true)
    store(a, 'builtInRoleplayTemplateRekeys', {})
    store(a, 'generalMountPointId', 'mp-general', true)
    store(a, 'somethingAFutureVersionWrote', { on: true })

    switchTo(a)
    expect((await listPortableInstanceSettings()).map((row) => row.key)).toEqual(['composer', 'taboo', 'timezone'])

    const { text, settings } = await exportFrom(a)
    expect(settings.map((row) => row.key).sort()).toEqual(['composer', 'taboo', 'timezone'])
    expect(text).toContain('Pacific/Auckland')
    expect(text).not.toContain('headshoulders_backfill_enqueued_v1')
    expect(text).not.toContain('wardrobe_folder_migrated_v1')
    expect(text).not.toContain('somethingAFutureVersionWrote')
  })

  it('does not write a one-shot flag or an unregistered key that an older archive carried', async () => {
    const b = track(makeInstance({}))

    const { counts } = await importInto(b, [
      { key: 'headshoulders_backfill_enqueued_v1', value: '2026-11-01T00:00:00.000Z' },
      { key: 'shared_wardrobe_moved_to_general_v1', value: 'true' },
      { key: 'somethingAFutureVersionWrote', value: '{"on":true}' },
      { key: 'maxConcurrentJobs', value: '8' },
    ])

    expect(stored(b, 'headshoulders_backfill_enqueued_v1')).toBeUndefined()
    expect(stored(b, 'shared_wardrobe_moved_to_general_v1')).toBeUndefined()
    expect(stored(b, 'somethingAFutureVersionWrote')).toBeUndefined()
    expect(stored(b, 'maxConcurrentJobs')).toBe(8)
    expect(counts).toEqual({ imported: 1, skipped: 3 })
  })
})

describe('ids inside settings travel by name', () => {
  it('matches a profile by name on the receiving instance, trimmed and case-insensitively', async () => {
    const a = track(makeInstance({ connections: [{ id: A_NIGHT_DESK, name: 'Night Desk' }] }))
    store(a, 'conciergeSettings', { enabled: true, uncensoredTextProfileId: A_NIGHT_DESK })
    store(a, 'timezone', 'Pacific/Auckland')
    const b = track(makeInstance({ connections: [{ id: B_NIGHT_DESK, name: '  night desk ' }] }))

    const { text, settings } = await exportFrom(a)
    expect(text).toContain('Night Desk')
    const concierge = settings.find((row) => row.key === 'conciergeSettings')
    expect(concierge?.refs).toEqual([
      { path: 'uncensoredTextProfileId', kind: 'connectionProfile', name: 'Night Desk' },
    ])

    const { warnings } = await importInto(b, settings)

    expect(warnings).toEqual([])
    expect(stored(b, 'conciergeSettings')).toMatchObject({ enabled: true, uncensoredTextProfileId: B_NIGHT_DESK })
    expect(stored(b, 'timezone')).toBe('Pacific/Auckland')
  })

  it('carries the memory consolidation profile by name (#590)', async () => {
    const a = track(makeInstance({ connections: [{ id: A_NIGHT_DESK, name: 'Night Desk' }] }))
    store(a, 'memoryConsolidation', { enabled: true, connectionProfileId: A_NIGHT_DESK })
    const b = track(makeInstance({ connections: [{ id: B_NIGHT_DESK, name: 'Night Desk' }] }))

    const { settings } = await exportFrom(a)
    expect(settings.find((row) => row.key === 'memoryConsolidation')?.refs).toEqual([
      { path: 'connectionProfileId', kind: 'connectionProfile', name: 'Night Desk' },
    ])

    const { warnings } = await importInto(b, settings)
    expect(warnings).toEqual([])
    expect(stored(b, 'memoryConsolidation')).toMatchObject({ enabled: true, connectionProfileId: B_NIGHT_DESK })
  })

  it('leaves a field whose profile is missing at its default, with a warning to import profiles first', async () => {
    const a = track(makeInstance({
      connections: [{ id: A_NIGHT_DESK, name: 'Night Desk' }],
      imageProfiles: [{ id: A_LANTERN_IMAGES, name: 'Lantern Plates' }],
    }))
    store(a, 'conciergeSettings', { enabled: true, uncensoredTextProfileId: A_NIGHT_DESK, uncensoredImageProfileId: A_LANTERN_IMAGES })
    const b = track(makeInstance({ imageProfiles: [{ id: B_LANTERN_IMAGES, name: 'Lantern Plates' }] }))

    const { settings } = await exportFrom(a)
    const { warnings, counts } = await importInto(b, settings)

    expect(stored(b, 'conciergeSettings')).toMatchObject({
      enabled: true,
      uncensoredTextProfileId: null,
      uncensoredImageProfileId: B_LANTERN_IMAGES,
    })
    expect(warnings).toEqual([
      'Instance setting "conciergeSettings": the connection profile "Night Desk" is not on this instance, so that choice was left at its default. Import your profiles first, then import the settings again.',
    ])
    expect(counts).toEqual({ imported: 1, skipped: 0 })
  })

  it('keeps a built-in roleplay template id, and matches a user template by name', async () => {
    const standard = builtInRoleplayTemplateId('Standard')
    const a = track(makeInstance({ roleplayTemplates: [{ id: A_TEMPLATE, name: 'Harbour Rules' }] }))
    const b = track(makeInstance({ roleplayTemplates: [{ id: B_TEMPLATE, name: 'Harbour Rules' }] }))

    store(a, 'defaultRoleplayTemplateId', standard)
    let exported = await exportFrom(a)
    let result = await importInto(b, exported.settings)
    expect(stored(b, 'defaultRoleplayTemplateId')).toBe(standard)
    expect(result.warnings).toEqual([])

    store(a, 'defaultRoleplayTemplateId', A_TEMPLATE)
    exported = await exportFrom(a)
    result = await importInto(b, exported.settings)
    expect(stored(b, 'defaultRoleplayTemplateId')).toBe(B_TEMPLATE)
    expect(result.warnings).toEqual([])
  })

  it('re-keys tag styles by tag name and keeps cap overrides only for characters present', async () => {
    const a = track(makeInstance({
      tags: [{ id: A_TAG_HARBOUR, name: 'Harbour' }, { id: A_TAG_ORPHAN, name: 'Orphan' }],
      characters: [{ id: SHARED_CHARACTER, name: 'Ottoline Vane' }, { id: A_ONLY_CHARACTER, name: 'Barnaby Fisk' }],
    }))
    store(a, 'tagStyles', {
      [A_TAG_HARBOUR]: { emoji: '⚓' },
      [A_TAG_ORPHAN]: { emoji: '🕯' },
    })
    store(a, 'memoryMaintenance', {
      enabled: true,
      perCharacterCapOverrides: { [SHARED_CHARACTER]: 900, [A_ONLY_CHARACTER]: 1200 },
    })
    const b = track(makeInstance({
      tags: [{ id: B_TAG_HARBOUR, name: 'harbour' }],
      characters: [{ id: SHARED_CHARACTER, name: 'Ottoline Vane' }],
    }))

    const { settings } = await exportFrom(a)
    const { warnings } = await importInto(b, settings)

    const tagStyles = stored(b, 'tagStyles') as Record<string, { emoji?: string }>
    expect(Object.keys(tagStyles)).toEqual([B_TAG_HARBOUR])
    expect(tagStyles[B_TAG_HARBOUR].emoji).toBe('⚓')
    expect((stored(b, 'memoryMaintenance') as { perCharacterCapOverrides: unknown }).perCharacterCapOverrides)
      .toEqual({ [SHARED_CHARACTER]: 900 })
    // Keys are exported (and so imported) in key order.
    expect(warnings).toEqual([
      'Instance setting "memoryMaintenance": 1 per-character cap override names a character that is not on this instance and was left out. Import those characters first, then import the settings again.',
      'Instance setting "tagStyles": 1 tag style names a tag that is not on this instance and was left out. Import your tags first, then import the settings again.',
    ])
  })
})

describe('an archive written before refs existed', () => {
  it('keeps an id the receiving instance has and clears one it lacks, with the warning', async () => {
    const b = track(makeInstance({ connections: [{ id: B_KEEPS_THIS_PROFILE, name: 'Steady' }] }))

    const { warnings } = await importInto(b, [
      { key: 'brahmaConsole', value: JSON.stringify({ maxAgentTurns: 6, inlineConnectionProfileId: B_KEEPS_THIS_PROFILE }) },
      { key: 'calliope', value: JSON.stringify({ maxAgentTurns: 4, connectionProfileId: A_GONE_PROFILE }) },
    ])

    expect(stored(b, 'brahmaConsole')).toMatchObject({ maxAgentTurns: 6, inlineConnectionProfileId: B_KEEPS_THIS_PROFILE })
    expect(stored(b, 'calliope')).toMatchObject({ maxAgentTurns: 4, connectionProfileId: null })
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('Instance setting "calliope"')
    expect(warnings[0]).toContain('Import your profiles first, then import the settings again.')
  })
})

describe('validation on import', () => {
  it('skips a value its key’s schema refuses, with a warning, and imports the rest', async () => {
    const b = track(makeInstance({}))
    store(b, 'autoLockSettings', { enabled: false, idleMinutes: 15 })

    const { warnings, counts } = await importInto(b, [
      { key: 'autoLockSettings', value: JSON.stringify({ enabled: true, idleMinutes: 0 }) },
      { key: 'taboo', value: 'not json at all' },
      { key: 'timezone', value: JSON.stringify('Europe/Lisbon') },
    ])

    expect(stored(b, 'autoLockSettings')).toEqual({ enabled: false, idleMinutes: 15 })
    expect(stored(b, 'taboo')).toBeUndefined()
    expect(stored(b, 'timezone')).toBe('Europe/Lisbon')
    expect(counts).toEqual({ imported: 1, skipped: 2 })
    expect(warnings).toHaveLength(2)
    expect(warnings[0]).toContain('"autoLockSettings"')
    expect(warnings[1]).toContain('"taboo"')
  })
})

describe('the import preview', () => {
  it('lists what the import will write, and says which choices will be left at their defaults', async () => {
    const b = track(makeInstance({ connections: [{ id: B_NIGHT_DESK, name: 'Night Desk' }] }))
    switchTo(b)

    const preview = await previewImport({
      manifest: {
        format: 'quilltap-export',
        version: '1.0',
        exportType: 'instance-settings',
        createdAt: '2026-12-09T00:00:00.000Z',
        appVersion: '4.17.0',
        settings: { includeMemories: false, scope: 'all', selectedIds: [] },
        counts: {},
      },
      data: {
        instanceSettings: [
          { key: 'wardrobe_folder_migrated_v1', value: 'true' },
          { key: 'autoLockSettings', value: JSON.stringify({ enabled: true, idleMinutes: 0 }) },
          {
            key: 'conciergeSettings',
            value: JSON.stringify({ enabled: true, uncensoredTextProfileId: A_NIGHT_DESK, imagePromptProfileId: A_GONE_PROFILE }),
            refs: [
              { path: 'uncensoredTextProfileId', kind: 'connectionProfile', name: 'Night Desk' },
              { path: 'imagePromptProfileId', kind: 'connectionProfile', name: 'Sketching Room' },
            ],
          },
          { key: 'timezone', value: JSON.stringify('Europe/Lisbon') },
        ],
      },
    } as never)

    const listed = preview.entities.instanceSettings ?? []
    expect(listed.map((entity) => entity.id)).toEqual(['autoLockSettings', 'conciergeSettings', 'timezone'])
    expect(listed[0].detail).toBeDefined()
    expect(listed[1].detail).toContain('“Sketching Room”')
    expect(listed[1].detail).not.toContain('Night Desk')
    expect(listed[2].detail).toBeUndefined()
    expect(stored(b, 'conciergeSettings')).toBeUndefined()
  })
})
