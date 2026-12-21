#!/usr/bin/env node
/**
 * The React freeze (Quilltap 5.0 port, row R0.2; decision D16 in
 * docs/developer/features/v5-0.md).
 *
 * While the port runs, the React UI takes fixes only, and every change to it
 * is logged in the runbook's drift list (docs/developer/features/v5-0-runbook.md,
 * section 9) so the Angular side carries it. This script holds the log: a
 * change to a frozen path must come with a new table row in section 9.
 *
 * FROZEN. `components/**`, `hooks/**`, `lib/hooks/**`, and `app/**` except
 * `app/api/**`. A file added, edited, deleted or renamed (either name) counts.
 *
 * Nothing lives under `app/api/` since the 5.0 port's V3 moved the API routes
 * to `server/routes/`. The exception stays for that move: the commit that
 * lands V3 shows every `app/api/**` file as renamed away, and without it the
 * last-commit half would fail on V3's own commit. It goes with the row after
 * V3 (docs/developer/features/v5-0-server.md §9, V3).
 *
 * TWO HALVES.
 *   - The working tree (staged, unstaged and untracked files not ignored,
 *     against `HEAD`): if it touches a frozen path, the working-tree runbook
 *     must hold more section 9 rows than `HEAD`'s.
 *   - The last commit (`HEAD` against its first parent): if it touched a frozen
 *     path, it must have added a section 9 row. With no parent, or a parent the
 *     clone does not hold (a shallow checkout), this half is skipped with a note.
 *
 * A row is new when the section has more table rows than before; editing a row
 * (marking it carried) is not a new one.
 *
 * Section 9 is deleted at cutover (C3), and this script with it. If the
 * runbook or its section 9 is gone and the script is still here, it fails
 * saying so, rather than passing in silence.
 *
 * Run standalone with `node scripts/check-react-freeze.mjs`; `npm run lint`
 * runs it alongside the other repo-wide guards.
 */

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** The runbook that holds the drift list, repo-relative. */
export const RUNBOOK = 'docs/developer/features/v5-0-runbook.md'

/** Where a failure points the reader. */
const DRIFT_LIST_LINK = `${RUNBOOK}#9-the-react-drift-list`

/** Whether a repo-relative path is in the frozen React UI. */
export function isFrozenPath(file) {
  const p = file.replace(/\\/g, '/').replace(/^\.\//, '')
  if (p.startsWith('components/') || p.startsWith('hooks/') || p.startsWith('lib/hooks/')) return true
  // `app/api/` is empty since V3; kept so V3's own commit passes (see FROZEN above).
  if (p.startsWith('app/')) return !p.startsWith('app/api/')
  return false
}

const TABLE_LINE = /^\s*\|/
const SEPARATOR_LINE = /^\s*\|(\s*:?-{3,}:?\s*\|)+\s*$/

/**
 * The table rows of the runbook's section 9 (between the `## 9.` heading and
 * the next `## ` heading), without the header and separator rows, each
 * trimmed. `null` when there is no runbook text or no section 9.
 */
export function driftRows(runbookText) {
  if (typeof runbookText !== 'string') return null
  const lines = runbookText.split('\n')
  const start = lines.findIndex((line) => /^## 9\.(\s|$)/.test(line))
  if (start === -1) return null
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    if (/^## /.test(lines[i])) {
      end = i
      break
    }
  }
  const table = lines.slice(start + 1, end).filter((line) => TABLE_LINE.test(line))
  const rows = []
  for (let i = 0; i < table.length; i++) {
    if (SEPARATOR_LINE.test(table[i])) continue
    // A header row is the one directly above a separator.
    if (i + 1 < table.length && SEPARATOR_LINE.test(table[i + 1])) continue
    rows.push(table[i].trim())
  }
  return rows
}

/**
 * The verdict for one change, pure. `changedFiles` are repo-relative paths;
 * `oldRunbook` and `newRunbook` are the runbook's text before and after the
 * change (`null` when the file is absent).
 *
 * Returns `{ status, frozen, added }`:
 *   - `no-section`: the new runbook has no section 9 (fails whatever changed);
 *   - `clean`: no frozen path changed;
 *   - `logged`: frozen paths changed and section 9 gained a row;
 *   - `unlogged`: frozen paths changed and section 9 gained none (fails).
 */
export function judgeChange({ changedFiles, oldRunbook, newRunbook }) {
  const frozen = [...new Set(changedFiles.filter(isFrozenPath))].sort()
  const newRows = driftRows(newRunbook)
  if (newRows === null) return { status: 'no-section', frozen, added: 0 }
  const oldRows = driftRows(oldRunbook) ?? []
  const added = Math.max(0, newRows.length - oldRows.length)
  if (frozen.length === 0) return { status: 'clean', frozen, added }
  return { status: added > 0 ? 'logged' : 'unlogged', frozen, added }
}

/** Whether a verdict fails the check. */
export function isFailure(verdict) {
  return verdict.status === 'no-section' || verdict.status === 'unlogged'
}

function git(args) {
  return execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

function splitNul(output) {
  return output.split('\0').filter(Boolean)
}

/** The runbook's text at a revision, or `null` when that revision has no such file. */
function runbookAt(rev) {
  try {
    return git(['show', `${rev}:${RUNBOOK}`])
  } catch {
    return null
  }
}

function hasRevision(rev) {
  try {
    git(['rev-parse', '--verify', '--quiet', `${rev}^{commit}`])
    return true
  } catch {
    return false
  }
}

function fail(lines) {
  for (const line of lines) console.error(line)
  process.exit(1)
}

function reportUnlogged(where, verdict) {
  fail([
    `check-react-freeze: ${where} changes the React UI, which is frozen for the 5.0 port (D16),`,
    `and adds no line to the React drift list (${DRIFT_LIST_LINK}).`,
    'Add one row to that table for this change: the date, the commit, the files, what it fixed,',
    'the lane that owns those files, and an empty Carried cell. Fixes only; a new UI feature goes',
    'in Angular. Frozen files changed:\n',
    ...verdict.frozen.map((file) => `  ${file}`),
  ])
}

function main() {
  const runbookPath = path.join(REPO_ROOT, RUNBOOK)
  const workingRunbook = existsSync(runbookPath) ? readFileSync(runbookPath, 'utf8') : null
  if (driftRows(workingRunbook) === null) {
    fail([
      `check-react-freeze: ${workingRunbook === null ? `${RUNBOOK} is gone` : `${RUNBOOK} has no section 9 (the React drift list)`}.`,
      'The drift list is deleted at cutover (C3), and this check goes with it: remove',
      'scripts/check-react-freeze.mjs, its entry in the `lint` script of package.json, its test',
      '(__tests__/unit/scripts/check-react-freeze.test.ts) and the freeze sections of CLAUDE.md,',
      'docs/developer/rules/frontend.md and docs/developer/rules/workflow.md.',
    ])
  }

  if (!hasRevision('HEAD')) {
    console.log('check-react-freeze: no commit yet; nothing to compare.')
    return
  }

  // The working tree against HEAD. --no-renames lists a rename as its delete
  // and its add, so both names are judged.
  const workingFiles = [
    ...splitNul(git(['diff', '--name-only', '--no-renames', '-z', 'HEAD', '--'])),
    ...splitNul(git(['ls-files', '--others', '--exclude-standard', '-z'])),
  ]
  const working = judgeChange({
    changedFiles: workingFiles,
    oldRunbook: runbookAt('HEAD'),
    newRunbook: workingRunbook,
  })
  if (isFailure(working)) reportUnlogged('The working tree', working)

  // The last commit against its first parent.
  let lastNote
  if (!hasRevision('HEAD^1')) {
    lastNote = 'last commit not checked (HEAD has no parent in this clone: a root commit or a shallow checkout)'
  } else {
    const lastFiles = splitNul(git(['diff', '--name-only', '--no-renames', '-z', 'HEAD^1', 'HEAD', '--']))
    const last = judgeChange({
      changedFiles: lastFiles,
      oldRunbook: runbookAt('HEAD^1'),
      newRunbook: runbookAt('HEAD'),
    })
    if (last.status === 'no-section') {
      fail([
        `check-react-freeze: the last commit's ${RUNBOOK} has no section 9 (the React drift list).`,
        'If the drift list was deleted at cutover (C3), remove this check as well.',
      ])
    }
    if (isFailure(last)) reportUnlogged('The last commit', last)
    lastNote = last.status === 'clean' ? 'last commit leaves it alone' : `last commit's ${last.frozen.length} frozen file(s) logged`
  }

  const workingNote =
    working.status === 'clean' ? 'working tree leaves the React UI alone' : `working tree's ${working.frozen.length} frozen file(s) logged`
  const count = driftRows(workingRunbook).length
  console.log(`check-react-freeze: ${count} drift ${count === 1 ? 'line' : 'lines'}; ${workingNote}; ${lastNote}.`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
