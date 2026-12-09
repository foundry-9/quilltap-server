/**
 * One door to the instance settings' store (refactor 4.17 spec 6, §5.2–§5.3).
 *
 * Instance-wide preferences are read with `getInstanceSettings()` and written
 * with `updateInstanceSettings()` (`lib/instance-settings/`), over
 * `instance_settings` keys. The `chat_settings` row they were folded from is
 * frozen until `drop-chat-settings-table-v1` (4.18): nothing calls its
 * repository, and no SQL names the table outside `migrations/`, so no reader
 * picks up the stale row and no writer changes it. And nothing outside the
 * module spells SQL against `instance_settings`: a raw read or write beside
 * the typed accessors bypasses the registry's schemas and defaults.
 */

import { readSourceFiles, stripComments } from '../../../helpers/source-tree'

const ROOTS = ['lib', 'app', 'components', 'hooks', 'instrumentation.ts']
const MODULE = 'lib/instance-settings/'

/** A call to the row's repository: `repos.chatSettings.findByUserId(…)` and the like. */
const ROW_REPOSITORY_CALL = /\.\s*chatSettings\s*\.\s*[A-Za-z_]\w*\s*\(|\bchatSettings\s*\.\s*(?:findByUserId|findForInstance|updateForUser)\s*\(/
const ROW_REPOSITORY_CLASS = /\bChatSettingsRepository\b/

/** Files that may name the row's repository, and why (the module may not: it reads keys). */
const ROW_ALLOWED: Record<string, string> = {
  'lib/database/repositories/chat-settings.repository.ts': 'the repository itself',
  'lib/database/repositories/index.ts': 'the container that builds it for getRepositories(); goes with the table (Phase 7)',
}

/** SQL that names the frozen table. */
const CHAT_SETTINGS_SQL =
  /\b(?:FROM|INTO|UPDATE|JOIN|TABLE(?:\s+IF\s+(?:NOT\s+)?EXISTS)?)\s+"?chat_settings\b/i

/** SQL that names the table: a read, a write, a delete or its DDL. */
const INSTANCE_SETTINGS_SQL =
  /\b(?:FROM|INTO|UPDATE|JOIN|TABLE(?:\s+IF\s+(?:NOT\s+)?EXISTS)?)\s+"?instance_settings\b/i

/** Files besides the module (and `migrations/`, outside these roots) that may, and why. */
const SQL_ALLOWED: Record<string, string> = {
  'lib/startup/version-guard.ts': 'runs before the backend exists, on its own connection',
  'components/startup/version-guard-gate.tsx': 'a command shown to the operator, not a query the server runs',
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

  it('no file calls the frozen chat_settings repository', () => {
    // Read with getInstanceSettings(), write with updateInstanceSettings().
    expect(offendersOf(ROW_REPOSITORY_CALL, ROW_ALLOWED, { moduleExempt: false })).toEqual([])
  })

  it('no file names ChatSettingsRepository but the repository and its container', () => {
    expect(offendersOf(ROW_REPOSITORY_CLASS, ROW_ALLOWED, { moduleExempt: false })).toEqual([])
  })

  it('no file spells SQL against the frozen chat_settings table', () => {
    // migrations/ (outside these roots) holds the fold and, in 4.18, the drop.
    expect(offendersOf(CHAT_SETTINGS_SQL, {}, { moduleExempt: false })).toEqual([])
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
  })
})
