/**
 * Which files an Angular gate reads (5.0 port, spec 2 §5.8).
 *
 * By default: every `.ts` file under `web/src/` that git tracks or would track
 * (so a new file is checked before it is staged), specs aside. With
 * `--web-root <dir>` on the command line: every `.ts` file under that folder
 * instead, read from disk. The gates' self-tests use it to plant a violation
 * in a temporary folder and watch the gate fail.
 */

import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

export interface GateFile {
  /** Repo-relative, or relative to `--web-root`'s parent when that is given. */
  path: string
  content: string
}

export const WEB_SOURCE_ROOT = 'web/src'

const isSpec = (file: string) => /\.spec\.ts$/.test(file)

function walk(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (entry.isFile() && entry.name.endsWith('.ts')) out.push(full)
  }
}

/** The value of `--web-root`, or null. */
export function webRootArgument(argv: readonly string[] = process.argv): string | null {
  const at = argv.indexOf('--web-root')
  if (at === -1) return null
  const value = argv[at + 1]
  if (!value) throw new Error('--web-root needs a folder')
  return path.resolve(value)
}

/** The Angular app's source files, specs aside, sorted. */
export function webSourceFiles(repoRoot: string, argv: readonly string[] = process.argv): GateFile[] {
  const override = webRootArgument(argv)
  if (override !== null) {
    const found: string[] = []
    walk(override, found)
    return found
      .filter((file) => !isSpec(file))
      .sort()
      .map((file) => ({
        path: path.relative(path.dirname(override), file).split(path.sep).join('/'),
        content: readFileSync(file, 'utf8'),
      }))
  }
  const listed = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', WEB_SOURCE_ROOT], {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  return [...new Set(listed.split('\n'))]
    .filter((file) => file.endsWith('.ts') && !isSpec(file))
    .filter((file) => existsSync(path.join(repoRoot, file)))
    .sort()
    .map((file) => ({ path: file, content: readFileSync(path.join(repoRoot, file), 'utf8') }))
}

export interface GateFinding {
  file: string
  line: number
  message: string
}

/** Prints findings and sets the exit status; returns whether the gate passed. */
export function reportFindings(gate: string, findings: readonly GateFinding[], pass: string, help: readonly string[]): boolean {
  if (findings.length === 0) {
    console.log(`${gate}: ${pass}`)
    return true
  }
  console.error(`\n${gate}: ${findings.length} finding(s).`)
  for (const line of help) console.error(line)
  console.error('')
  for (const finding of findings) console.error(`  ${finding.file}:${finding.line}  ${finding.message}`)
  console.error('')
  process.exitCode = 1
  return false
}
