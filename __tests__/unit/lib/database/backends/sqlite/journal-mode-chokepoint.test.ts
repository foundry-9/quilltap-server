/**
 * One journal-mode door (#419).
 *
 * WAL is recorded in the database file, so any connection that asks for it
 * changes the mode for every connection after. The migration layer and two
 * dozen migrations each asked for WAL by hand while the server defaulted to
 * `truncate`, which put every database into WAL at each boot.
 * `applyJournalMode` (`lib/database/backends/sqlite/journal-mode.ts`) is now
 * the only code that sets a journal mode.
 *
 * The encryption converter is the one exception: the rekey needs DELETE, and
 * it leaves the converted file in TRUNCATE for the next open to reconfigure.
 */

import fs from 'node:fs'
import path from 'node:path'
import { readSourceFiles } from '../../../../../helpers/source-tree'

const ROOT = path.resolve(__dirname, '../../../../../..')
const SCAN_DIRS = ['app', 'server', 'lib', 'migrations', 'scripts', 'packages/quilltap/lib', 'packages/quilltap/bin']
const ALLOWED = new Set([
  'lib/database/backends/sqlite/journal-mode.ts',
  'lib/startup/db-encryption-converter.ts',
])

describe('journal-mode chokepoint', () => {
  it('no file but the door sets journal_mode', () => {
    const offenders: string[] = []
    for (const { rel, text } of readSourceFiles({
      roots: SCAN_DIRS,
      extensions: ['.ts', '.tsx', '.js', '.mjs', '.cjs'],
      // A generated CLI bundle's source is scanned where it lives.
      exclude: [/\.generated\.js$/],
    })) {
      if (ALLOWED.has(rel)) continue
      text.split('\n').forEach((line, i) => {
        if (/journal_mode\s*=/i.test(line)) offenders.push(`${rel}:${i + 1}`)
      })
    }
    expect(offenders).toEqual([])
  })

  it('the door itself still sets it', () => {
    const door = fs.readFileSync(
      path.join(ROOT, 'lib', 'database', 'backends', 'sqlite', 'journal-mode.ts'),
      'utf8',
    )
    expect(door).toMatch(/journal_mode = \$\{wanted\}/)
  })
})
