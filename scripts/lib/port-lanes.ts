/**
 * `web/port/lanes.json`: who ports which React file (Quilltap 5.0 port; spec 3
 * §4.1, written in spec 2 A2, deleted in C3). Read by `scripts/port-census.ts`
 * and held by `__tests__/unit/web-gates/lanes.test.ts`. Pure but for
 * {@link readLanes}.
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'

export const LANES_PATH = 'web/port/lanes.json'

export interface LaneOwner {
  title: string
  /** The folders of the Angular app this owner writes. */
  angular: string[]
}

export interface LanesFile {
  roots: string[]
  owners: Record<string, LaneOwner>
  /** Owner id → the paths (files or globs) it ports. */
  assign: Record<string, string[]>
  notPorted: { path: string; reason: string }[]
}

export const NOT_PORTED = 'not-ported'

/** The lanes of spec 3 and the foundation phases of spec 2. */
export const OWNER_ID = /^(?:L(?:[1-9]|[12]\d|3[0-2])|A[1-8])$/

export function readLanes(repoRoot: string): LanesFile {
  return JSON.parse(readFileSync(path.join(repoRoot, LANES_PATH), 'utf8')) as LanesFile
}

/** A path of the file as an anchored pattern: `*` stays within a folder name, `**` does not. Brackets are literal (`[id]`). */
export function pathPattern(glob: string): RegExp {
  let out = ''
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]
    if (c === '*' && glob[i + 1] === '*') {
      out += '.*'
      i++
    } else if (c === '*') {
      out += '[^/]*'
    } else {
      out += c.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    }
  }
  return new RegExp(`^${out}$`)
}

/** Tests go with the file they test and are not assigned. */
export function isAssignable(file: string, roots: readonly string[]): boolean {
  if (!roots.some((root) => file === root || file.startsWith(`${root}/`))) return false
  if (/(^|\/)(__tests__|__mocks__)\//.test(file)) return false
  return !/\.(test|spec)\.[^/]+$/.test(file)
}

export interface LaneEntry {
  owner: string
  path: string
  pattern: RegExp
}

export function laneEntries(lanes: LanesFile): LaneEntry[] {
  return [
    ...Object.entries(lanes.assign).flatMap(([owner, paths]) => paths.map((p) => ({ owner, path: p, pattern: pathPattern(p) }))),
    ...lanes.notPorted.map((entry) => ({ owner: NOT_PORTED, path: entry.path, pattern: pathPattern(entry.path) })),
  ]
}

export interface LaneProblems {
  /** Files under the roots no path matches. */
  unassigned: string[]
  /** Files more than one path matches, with the paths. */
  twice: string[]
  /** Paths that match no file. */
  stale: string[]
  /** Everything else wrong with the file's shape. */
  shape: string[]
}

/** Everything wrong with `lanes` for the tracked `files` of the repository. */
export function checkLanes(lanes: LanesFile, files: readonly string[]): LaneProblems {
  const problems: LaneProblems = { unassigned: [], twice: [], stale: [], shape: [] }
  const entries = laneEntries(lanes)
  const used = new Set<LaneEntry>()
  for (const file of files.filter((f) => isAssignable(f, lanes.roots))) {
    const matches = entries.filter((entry) => entry.pattern.test(file))
    for (const match of matches) used.add(match)
    if (matches.length === 0) problems.unassigned.push(file)
    else if (matches.length > 1) problems.twice.push(`${file}: ${matches.map((m) => `${m.owner} (${m.path})`).join(' and ')}`)
  }
  for (const entry of entries) {
    if (!used.has(entry)) problems.stale.push(`${entry.owner}: ${entry.path} matches no file`)
  }

  for (const id of Object.keys(lanes.owners)) {
    if (!OWNER_ID.test(id)) problems.shape.push(`owner ${id} is not a lane (L1 to L32) or a foundation phase (A1 to A8)`)
  }
  for (const id of Object.keys(lanes.assign)) {
    if (!(id in lanes.owners)) problems.shape.push(`assign names ${id}, which is not in owners`)
  }
  for (const entry of lanes.notPorted) {
    if (typeof entry.reason !== 'string' || entry.reason.trim().length < 12) problems.shape.push(`notPorted ${entry.path} has no reason`)
  }
  const folders: { owner: string; folder: string }[] = []
  for (const [id, owner] of Object.entries(lanes.owners)) {
    for (const folder of owner.angular) {
      if (!folder.startsWith('web/src/app/')) problems.shape.push(`${id} writes ${folder}, which is not under web/src/app/`)
      folders.push({ owner: id, folder })
    }
  }
  for (const a of folders) {
    for (const b of folders) {
      if (a === b) continue
      if (a.folder === b.folder && a.owner < b.owner) problems.shape.push(`${a.folder} is written by ${a.owner} and ${b.owner}`)
      if (b.folder.startsWith(`${a.folder}/`)) problems.shape.push(`${b.folder} (${b.owner}) is inside ${a.folder} (${a.owner})`)
    }
  }
  return problems
}

/** The React files an owner ports, sorted. */
export function filesOf(lanes: LanesFile, owner: string, files: readonly string[]): string[] {
  const patterns = (lanes.assign[owner] ?? []).map(pathPattern)
  return files.filter((file) => isAssignable(file, lanes.roots) && patterns.some((pattern) => pattern.test(file))).sort()
}
