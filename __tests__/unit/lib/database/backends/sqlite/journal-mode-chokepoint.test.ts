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

const ROOT = path.resolve(__dirname, '../../../../../..')
const SCAN_DIRS = ['app', 'lib', 'migrations', 'scripts', 'packages/quilltap/lib', 'packages/quilltap/bin']
const ALLOWED = new Set([
  path.join('lib', 'database', 'backends', 'sqlite', 'journal-mode.ts'),
  path.join('lib', 'startup', 'db-encryption-converter.ts'),
])

function walk(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '__tests__' || entry.name.startsWith('.')) continue
      walk(full, out)
    } else if (/\.(ts|tsx|js|mjs|cjs)$/.test(entry.name) && !/\.test\./.test(entry.name)) {
      out.push(full)
    }
  }
  return out
}

describe('journal-mode chokepoint', () => {
  it('no file but the door sets journal_mode', () => {
    const offenders: string[] = []
    for (const dir of SCAN_DIRS) {
      for (const file of walk(path.join(ROOT, dir))) {
        const rel = path.relative(ROOT, file)
        if (ALLOWED.has(rel)) continue
        const lines = fs.readFileSync(file, 'utf8').split('\n')
        lines.forEach((line, i) => {
          if (/journal_mode\s*=/i.test(line)) offenders.push(`${rel}:${i + 1}`)
        })
      }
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
