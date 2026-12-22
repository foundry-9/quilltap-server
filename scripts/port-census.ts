/**
 * port-census — what the React side of a lane has that its Angular side lacks
 * (Quilltap 5.0 port; spec 2 §5.9, spec 3 §4.2 and §4.3).
 *
 *   tsx scripts/port-census.ts <owner>              the five lists of what is missing
 *   tsx scripts/port-census.ts <owner> --inventory  everything the React side has, with its files
 *   tsx scripts/port-census.ts <owner> --check      fail unless every missing line is recorded
 *   tsx scripts/port-census.ts --all                one row per owner
 *   tsx scripts/port-census.ts --all --check        the parity audit's run (C1): every owner clean
 *
 * An owner is a lane (L1 to L32) or a foundation phase (A1 to A8). Its React
 * files and the Angular folders it writes come from `web/port/lanes.json`.
 * A lane's recorded differences are `web/port/<owner>/divergences.md`, one per
 * line: the census line in backticks, a dash, the reason.
 *
 *     - `string: Save changes` — the React line is dead code (no caller since #512)
 *
 * `--check` fails on a missing line that is not recorded, on a recorded line
 * with no reason, and on a recorded line the census no longer reports. The
 * extractors and the comparison are in `scripts/lib/port-census.ts`.
 *
 * Exit status: 0 clean, or nothing asked to be checked; 1 when `--check`
 * fails; 2 on a usage error.
 */

import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  allStringLiterals,
  CENSUS_LISTS,
  CENSUS_TITLES,
  checkCensus,
  checkPasses,
  compareCensus,
  lineKey,
  parseDivergences,
  takeCensus,
  type CensusLine,
  type SourceText,
} from './lib/port-census'
import { filesOf, readLanes, type LanesFile } from './lib/port-lanes'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function usage(message: string): never {
  console.error(`port-census: ${message}`)
  console.error('usage: tsx scripts/port-census.ts <owner> [--inventory | --check]')
  console.error('       tsx scripts/port-census.ts --all [--check]')
  process.exit(2)
}

function trackedFiles(lanes: LanesFile): string[] {
  const listed = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', ...lanes.roots], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  return [...new Set(listed.split('\n'))].filter((file) => file && existsSync(path.join(REPO_ROOT, file))).sort()
}

function read(files: readonly string[]): SourceText[] {
  return files.map((file) => ({ path: file, text: readFileSync(path.join(REPO_ROOT, file), 'utf8') }))
}

/** Every `.ts` file under an Angular folder, specs aside; nothing when the folder is not there yet. */
function angularFiles(folders: readonly string[]): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    for (const entry of readdirSync(path.join(REPO_ROOT, dir), { withFileTypes: true })) {
      const rel = `${dir}/${entry.name}`
      if (entry.isDirectory()) walk(rel)
      else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts')) out.push(rel)
    }
  }
  for (const folder of folders) if (existsSync(path.join(REPO_ROOT, folder))) walk(folder)
  return out.sort()
}

interface OwnerCensus {
  owner: string
  reactFiles: string[]
  angularFiles: string[]
  inventory: ReturnType<typeof takeCensus>
  missing: CensusLine[]
}

function censusOf(lanes: LanesFile, owner: string, tracked: readonly string[]): OwnerCensus {
  const reactFiles = filesOf(lanes, owner, tracked)
  const angular = read(angularFiles(lanes.owners[owner].angular))
  const inventory = takeCensus(read(reactFiles))
  const literals = new Set<string>()
  for (const file of angular) allStringLiterals(file, literals)
  return {
    owner,
    reactFiles,
    angularFiles: angular.map((file) => file.path),
    inventory,
    missing: compareCensus(inventory, takeCensus(angular), literals),
  }
}

function divergencesPath(owner: string): string {
  return `web/port/${owner}/divergences.md`
}

function check(owner: string, missing: readonly CensusLine[]) {
  const file = path.join(REPO_ROOT, divergencesPath(owner))
  return checkCensus(missing, existsSync(file) ? parseDivergences(readFileSync(file, 'utf8')) : [])
}

function printLists(lines: readonly CensusLine[], withFiles: boolean): void {
  for (const list of CENSUS_LISTS) {
    const own = lines.filter((line) => line.list === list)
    console.log(`\n${CENSUS_TITLES[list]} (${own.length})`)
    for (const line of own) {
      console.log(`  ${lineKey(line)}`)
      if (withFiles) for (const file of line.files) console.log(`      ${file}`)
    }
  }
}

function main(): void {
  const args = process.argv.slice(2)
  const flags = new Set(args.filter((arg) => arg.startsWith('--')))
  const names = args.filter((arg) => !arg.startsWith('--'))
  for (const flag of flags) if (!['--all', '--check', '--inventory', '--files'].includes(flag)) usage(`unknown option ${flag}`)
  const lanes = readLanes(REPO_ROOT)
  const tracked = trackedFiles(lanes)

  if (flags.has('--all')) {
    if (names.length > 0 || flags.has('--inventory')) usage('--all takes no owner and no --inventory')
    const rows: string[] = []
    let failed = 0
    console.log('owner  React  Angular    api    key   hook string shortcut  missing' + (flags.has('--check') ? '  check' : ''))
    for (const owner of Object.keys(lanes.owners)) {
      const census = censusOf(lanes, owner, tracked)
      const counts = CENSUS_LISTS.map((list) => census.missing.filter((line) => line.list === list).length)
      let verdict = ''
      if (flags.has('--check')) {
        const result = check(owner, census.missing)
        const passes = checkPasses(result)
        if (!passes) failed++
        verdict = passes ? '  clean' : `  ${result.unrecorded.length} unrecorded, ${result.unreasoned.length} without a reason, ${result.stale.length} stale`
      }
      rows.push(
        `${owner.padEnd(5)} ${String(census.reactFiles.length).padStart(6)} ${String(census.angularFiles.length).padStart(8)} ` +
          counts.map((n, i) => String(n).padStart(i === 4 ? 8 : 6)).join(' ') +
          ` ${String(census.missing.length).padStart(8)}${verdict}`,
      )
      console.log(rows[rows.length - 1])
    }
    if (flags.has('--check')) {
      if (failed > 0) {
        console.error(`\nport-census: ${failed} owner(s) are not clean. Run \`tsx scripts/port-census.ts <owner> --check\` for the lines.`)
        process.exit(1)
      }
      console.log('\nport-census: every owner is clean.')
    }
    return
  }

  if (names.length !== 1) usage('name one owner, or pass --all')
  const owner = names[0].toUpperCase()
  if (!(owner in lanes.owners)) usage(`${names[0]} is not an owner in web/port/lanes.json (${Object.keys(lanes.owners).join(', ')})`)
  if (flags.has('--inventory') && flags.has('--check')) usage('--inventory and --check do not go together')
  const census = censusOf(lanes, owner, tracked)
  const title = `${owner} — ${lanes.owners[owner].title}`

  if (flags.has('--inventory')) {
    console.log(`${title}: everything the React side has.`)
    console.log(`\nReact files (${census.reactFiles.length})`)
    for (const file of census.reactFiles) console.log(`  ${file}`)
    const lines = CENSUS_LISTS.flatMap((list) =>
      [...census.inventory[list].entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([item, files]) => ({ list, item, files: [...files].sort() })),
    )
    printLists(lines, true)
    return
  }

  console.log(`${title}: what React has that Angular lacks.`)
  console.log(`React files: ${census.reactFiles.length}. Angular files: ${census.angularFiles.length} (${lanes.owners[owner].angular.join(', ') || 'no folder'}).`)

  if (!flags.has('--check')) {
    printLists(census.missing, flags.has('--files'))
    console.log(`\n${census.missing.length} line(s).`)
    return
  }

  const result = check(owner, census.missing)
  if (checkPasses(result)) {
    console.log(`port-census: ${owner} is clean (${census.missing.length} line(s), each recorded in ${divergencesPath(owner)}).`)
    return
  }
  if (result.unrecorded.length > 0) {
    console.error(`\n${result.unrecorded.length} line(s) the Angular side lacks and ${divergencesPath(owner)} does not record:`)
    printLists(result.unrecorded, true)
  }
  if (result.unreasoned.length > 0) {
    console.error(`\n${result.unreasoned.length} recorded line(s) with no reason:`)
    for (const entry of result.unreasoned) console.error(`  ${divergencesPath(owner)}:${entry.line}  ${entry.key}`)
  }
  if (result.stale.length > 0) {
    console.error(`\n${result.stale.length} recorded line(s) the census no longer reports; delete them:`)
    for (const entry of result.stale) console.error(`  ${divergencesPath(owner)}:${entry.line}  ${entry.key}`)
  }
  console.error(
    '\nPort the line, or record it: the React line is dead code (name the proof); the string is assembled\n' +
      'differently but reads the same on screen (name the test); the owner approved the difference (name the date).',
  )
  process.exit(1)
}

main()
