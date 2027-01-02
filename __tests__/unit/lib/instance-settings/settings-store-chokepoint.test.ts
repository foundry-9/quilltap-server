/**
 * One door to the instance settings' store (refactor 4.17 spec 6, §5.2–§5.3).
 *
 * Instance-wide preferences are read with `getInstanceSettings()` and written
 * with `updateInstanceSettings()` (`lib/instance-settings/`), over
 * `instance_settings` keys. The `chat_settings` table they were folded from
 * was dropped by `drop-chat-settings-table-v1` (4.18) with its repository, so
 * nothing may call or name that repository again, and no SQL names the table
 * outside `migrations/`. And nothing outside the module spells SQL against
 * `instance_settings`: a raw read or write beside the typed accessors bypasses
 * the registry's schemas and defaults.
 *
 * Inside the module, a JSON setting is written only by `patchJsonSetting`, and
 * the preferences only by `updateInstanceSettings` (refactor 5.1 S2.P1). Both
 * read what is stored, strictly, inside the write's own transaction; a write
 * beside them would start from an earlier read, or from the defaults after a
 * failed one.
 */

import { readSourceFiles, stripComments } from '../../../helpers/source-tree'

const ROOTS = ['lib', 'server', 'web/src']
const MODULE = 'lib/instance-settings/'

/** A call to the row's repository: `repos.chatSettings.findByUserId(…)` and the like. */
const ROW_REPOSITORY_CALL = /\.\s*chatSettings\s*\.\s*[A-Za-z_]\w*\s*\(|\bchatSettings\s*\.\s*(?:findByUserId|findForInstance|updateForUser)\s*\(/
const ROW_REPOSITORY_CLASS = /\bChatSettingsRepository\b/

/** Files that may spell the dropped table's name as a string, and why. */
const TABLE_NAME_ALLOWED: Record<string, string> = {
  'lib/database/rehome-owner-rows.ts': "OWNER_TABLES_NOT_REHOMED documents the initial schema's owner tables; nothing queries them",
}

/** The dropped table's name as a string literal. */
const TABLE_NAME = /['"`]chat_settings['"`]/

/** SQL that names the dropped table. */
const CHAT_SETTINGS_SQL =
  /\b(?:FROM|INTO|UPDATE|JOIN|TABLE(?:\s+IF\s+(?:NOT\s+)?EXISTS)?)\s+"?chat_settings\b/i

/** SQL that names the table: a read, a write, a delete or its DDL. */
const INSTANCE_SETTINGS_SQL =
  /\b(?:FROM|INTO|UPDATE|JOIN|TABLE(?:\s+IF\s+(?:NOT\s+)?EXISTS)?)\s+"?instance_settings\b/i

/** Files besides the module (and `migrations/`, outside these roots) that may, and why. */
const SQL_ALLOWED: Record<string, string> = {
  'lib/database/backends/sqlite/mount-index-file.ts': 'asks for the built-in pointers on the connection it is given: the migrations\' own, before the backend exists',
  'lib/startup/version-guard.ts': 'runs before the backend exists, on its own connection',
  'lib/startup/highest-app-version.ts': "the version guard's read, which the CLI shares; the CLI's core may not reach lib/instance-settings",
}

/** The functions of the module's index that may call each writing primitive, and why a scalar may skip the patch door. */
const WRITERS: Record<string, { call: RegExp; allowed: Record<string, string> }> = {
  writeJsonSetting: {
    call: /\bwriteJsonSetting\s*(?:<[^(]*>)?\(/,
    allowed: { patchJsonSetting: 'the patch door' },
  },
  patchJsonSetting: {
    call: /\bpatchJsonSetting\s*(?:<[^(]*>)?\(/,
    allowed: {
      changeJsonSetting: 'every plain setter',
      setTabooSettings: 'normalizes the list',
      recordConsoleUpload: 'adds one mark',
      forgetConsoleUploads: 'takes marks off',
    },
  },
  UPSERT_SETTING: {
    call: /\bUPSERT_SETTING\b/,
    allowed: {
      writeSetting: 'one whole value',
      writeJsonSetting: 'inside the patch door',
      updateInstanceSettings: 'the preferences',
    },
  },
  writeSetting: {
    call: /\bwriteSetting\s*\(/,
    allowed: {
      setMaxConcurrentJobs: 'a number, replaced whole',
      setBuiltInStorePointer: 'an id, replaced whole',
      setLastMaintenanceSweepAt: 'a timestamp, replaced whole',
      markFileReferenceRetargetDone: 'a marker',
      markFileReferenceSweepArchiveDone: 'a marker',
      writeImportedInstanceSetting: 'an import replaces the value',
    },
  },
}

/** Which function of the module's index each use of `call` is in, declarations left out. */
function callersOf(call: RegExp, source: string): string[] {
  const callers: string[] = []
  let current = '(module)'
  for (const line of source.split('\n')) {
    const declared = /^(?:export )?(?:async )?function (\w+)/.exec(line)
    if (declared) current = declared[1]
    const body = declared ? line.slice(declared[0].length) : line
    if (/^const UPSERT_SETTING\b/.test(line)) continue
    if (call.test(body)) callers.push(current)
    if (line === '}') current = '(module)'
  }
  return callers
}

function offendersOf(pattern: RegExp, allowed: Record<string, string>, { moduleExempt = true } = {}): string[] {
  const offenders: string[] = []
  for (const { rel, text } of readSourceFiles({ roots: ROOTS })) {
    if ((moduleExempt && rel.startsWith(MODULE)) || rel in allowed) continue
    stripComments(text)
      .split('\n')
      .forEach((line, i) => {
        if (pattern.test(line)) offenders.push(`${rel}:${i + 1}`)
      })
  }
  return offenders
}

describe('instance settings store chokepoint', () => {
  it('scans the source tree', () => {
    expect(readSourceFiles({ roots: ROOTS }).length).toBeGreaterThan(1000)
  })

  it('no file calls a chat_settings repository', () => {
    // Read with getInstanceSettings(), write with updateInstanceSettings().
    expect(offendersOf(ROW_REPOSITORY_CALL, {}, { moduleExempt: false })).toEqual([])
  })

  it('no file names ChatSettingsRepository', () => {
    expect(offendersOf(ROW_REPOSITORY_CLASS, {}, { moduleExempt: false })).toEqual([])
  })

  it('no file spells SQL against the dropped chat_settings table', () => {
    // migrations/ (outside these roots) holds the fold and the drop.
    expect(offendersOf(CHAT_SETTINGS_SQL, {}, { moduleExempt: false })).toEqual([])
  })

  it('nothing builds a chat_settings collection', () => {
    // getCollection('chat_settings') would create the table again from a schema.
    expect(offendersOf(TABLE_NAME, TABLE_NAME_ALLOWED, { moduleExempt: false })).toEqual([])
  })

  it('no file outside lib/instance-settings/ spells SQL against instance_settings', () => {
    // Use a typed accessor in lib/instance-settings, or raw-sync.ts for a
    // synchronous start-up marker.
    expect(offendersOf(INSTANCE_SETTINGS_SQL, SQL_ALLOWED)).toEqual([])
  })

  it('a JSON setting is written only through patchJsonSetting, the preferences only through updateInstanceSettings', () => {
    const index = stripComments(readSourceFiles({ roots: ['lib/instance-settings/index.ts'] })[0].text)
    for (const [primitive, { call, allowed }] of Object.entries(WRITERS)) {
      // To change part of a setting, go through changeJsonSetting; it reads what is stored inside the write.
      expect({ primitive, callers: [...new Set(callersOf(call, index))].sort() }).toEqual({
        primitive,
        callers: Object.keys(allowed).sort(),
      })
    }
    // The primitives stay private to the index.
    expect(index).not.toMatch(/export\s+(?:async\s+)?(?:function|const)\s+(?:writeJsonSetting|patchJsonSetting|changeJsonSetting|writeSetting|UPSERT_SETTING)\b/)
    expect(callersOf(WRITERS.writeJsonSetting.call, 'export async function setHistorySettings(v) {\n  return writeJsonSetting(KEY, S, v)\n}')).toEqual([
      'setHistorySettings',
    ])
  })

  it('every allowance still names something to allow', () => {
    const texts = new Map(readSourceFiles({ roots: ROOTS }).map(({ rel, text }) => [rel, stripComments(text)]))
    for (const rel of Object.keys(TABLE_NAME_ALLOWED)) {
      expect({ rel, names: TABLE_NAME.test(texts.get(rel) ?? '') }).toEqual({ rel, names: true })
    }
    for (const rel of Object.keys(SQL_ALLOWED)) {
      expect({ rel, names: INSTANCE_SETTINGS_SQL.test(texts.get(rel) ?? '') }).toEqual({ rel, names: true })
    }
  })

  it('the door holds the table, and the patterns catch what they should', () => {
    const reader = stripComments(readSourceFiles({ roots: ['lib/instance-settings/index.ts'] })[0].text)
    expect(reader).toMatch(INSTANCE_SETTINGS_SQL)
    expect(reader).not.toMatch(ROW_REPOSITORY_CALL)
    const rawSync = stripComments(readSourceFiles({ roots: ['lib/instance-settings/raw-sync.ts'] })[0].text)
    expect(rawSync).toMatch(INSTANCE_SETTINGS_SQL)

    expect('const s = await repos.chatSettings.findByUserId(userId)').toMatch(ROW_REPOSITORY_CALL)
    expect('getRepositories().chatSettings.updateForUser(id, {})').toMatch(ROW_REPOSITORY_CALL)
    expect('const tz = chatSettings.timezone').not.toMatch(ROW_REPOSITORY_CALL)
    expect('db.prepare(`SELECT "value" FROM "instance_settings" WHERE "key" = ?`)').toMatch(INSTANCE_SETTINGS_SQL)
    expect('DELETE FROM instance_settings').toMatch(INSTANCE_SETTINGS_SQL)
    expect('CREATE TABLE IF NOT EXISTS "instance_settings" (').toMatch(INSTANCE_SETTINGS_SQL)
    expect("const KEY = 'instance_settings_flag'").not.toMatch(INSTANCE_SETTINGS_SQL)
    expect('SELECT * FROM "chat_settings" WHERE "userId" = ?').toMatch(CHAT_SETTINGS_SQL)
    expect("const TABLES = ['chat_settings']").not.toMatch(CHAT_SETTINGS_SQL)
    expect("const TABLES = ['chat_settings']").toMatch(TABLE_NAME)
    expect("getCollection('chat_settings')").toMatch(TABLE_NAME)
    expect('const chatSettings = await getInstanceSettings()').not.toMatch(TABLE_NAME)
  })
})
