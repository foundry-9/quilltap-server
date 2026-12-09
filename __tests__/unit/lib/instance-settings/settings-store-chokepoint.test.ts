/**
 * One door to the instance settings' stores (refactor 4.17 spec 6, §5.2).
 *
 * Instance-wide preferences are read with `getInstanceSettings()` and written
 * with `updateInstanceSettings()` (`lib/instance-settings/`). Until the fold
 * they stand on the single user's `chat_settings` row, so nothing else may
 * call the row's repository: a second reader picks its own row (a retired
 * user's, the first one) or keeps its own null branch, and a second writer
 * skips the validation and the child refusal. And nothing outside the module
 * spells SQL against `instance_settings`: a raw read or write beside the
 * typed accessors bypasses the registry's schemas and defaults.
 */

import { readSourceFiles, stripComments } from '../../../helpers/source-tree'

const ROOTS = ['lib', 'app', 'components', 'hooks', 'instrumentation.ts']
const MODULE = 'lib/instance-settings/'

/** A call to the row's repository: `repos.chatSettings.findByUserId(…)` and the like. */
const ROW_REPOSITORY_CALL = /\.\s*chatSettings\s*\.\s*[A-Za-z_]\w*\s*\(|\bchatSettings\s*\.\s*(?:findByUserId|findForInstance|updateForUser)\s*\(/
const ROW_REPOSITORY_CLASS = /\bChatSettingsRepository\b/

/** Files besides the module that may name the row's repository, and why. */
const ROW_ALLOWED: Record<string, string> = {
  'lib/database/repositories/chat-settings.repository.ts': 'the repository itself',
  'lib/database/repositories/index.ts': 'the container that builds it for getRepositories(); goes with the table (Phase 7)',
}

/** SQL that names the table: a read, a write, a delete or its DDL. */
const INSTANCE_SETTINGS_SQL =
  /\b(?:FROM|INTO|UPDATE|JOIN|TABLE(?:\s+IF\s+(?:NOT\s+)?EXISTS)?)\s+"?instance_settings\b/i

/** Files besides the module (and `migrations/`, outside these roots) that may, and why. */
const SQL_ALLOWED: Record<string, string> = {
  'lib/startup/version-guard.ts': 'runs before the backend exists, on its own connection',
  'components/startup/version-guard-gate.tsx': 'a command shown to the operator, not a query the server runs',
}

function offendersOf(pattern: RegExp, allowed: Record<string, string>): string[] {
  const offenders: string[] = []
  for (const { rel, text } of readSourceFiles({ roots: ROOTS })) {
    if (rel.startsWith(MODULE) || rel in allowed) continue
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

  it('no file outside lib/instance-settings/ calls the chat_settings repository', () => {
    // Read with getInstanceSettings(), write with updateInstanceSettings().
    expect(offendersOf(ROW_REPOSITORY_CALL, ROW_ALLOWED)).toEqual([])
  })

  it('no file outside lib/instance-settings/ names ChatSettingsRepository', () => {
    expect(offendersOf(ROW_REPOSITORY_CLASS, ROW_ALLOWED)).toEqual([])
  })

  it('no file outside lib/instance-settings/ spells SQL against instance_settings', () => {
    // Use a typed accessor in lib/instance-settings, or raw-sync.ts for a
    // synchronous start-up marker.
    expect(offendersOf(INSTANCE_SETTINGS_SQL, SQL_ALLOWED)).toEqual([])
  })

  it('every allowance still names something to allow', () => {
    const texts = new Map(readSourceFiles({ roots: ROOTS }).map(({ rel, text }) => [rel, stripComments(text)]))
    for (const rel of Object.keys(ROW_ALLOWED)) {
      expect({ rel, names: ROW_REPOSITORY_CLASS.test(texts.get(rel) ?? '') }).toEqual({ rel, names: true })
    }
    for (const rel of Object.keys(SQL_ALLOWED)) {
      expect({ rel, names: INSTANCE_SETTINGS_SQL.test(texts.get(rel) ?? '') }).toEqual({ rel, names: true })
    }
  })

  it('the door holds the row and the table, and the patterns catch what they should', () => {
    const rowStore = stripComments(readSourceFiles({ roots: ['lib/instance-settings/row-store.ts'] })[0].text)
    expect(rowStore).toMatch(ROW_REPOSITORY_CALL)
    const rawSync = stripComments(readSourceFiles({ roots: ['lib/instance-settings/raw-sync.ts'] })[0].text)
    expect(rawSync).toMatch(INSTANCE_SETTINGS_SQL)

    expect('const s = await repos.chatSettings.findByUserId(userId)').toMatch(ROW_REPOSITORY_CALL)
    expect('getRepositories().chatSettings.updateForUser(id, {})').toMatch(ROW_REPOSITORY_CALL)
    expect('const tz = chatSettings.timezone').not.toMatch(ROW_REPOSITORY_CALL)
    expect('db.prepare(`SELECT "value" FROM "instance_settings" WHERE "key" = ?`)').toMatch(INSTANCE_SETTINGS_SQL)
    expect('DELETE FROM instance_settings').toMatch(INSTANCE_SETTINGS_SQL)
    expect('CREATE TABLE IF NOT EXISTS "instance_settings" (').toMatch(INSTANCE_SETTINGS_SQL)
    expect("const KEY = 'instance_settings_flag'").not.toMatch(INSTANCE_SETTINGS_SQL)
  })
})
