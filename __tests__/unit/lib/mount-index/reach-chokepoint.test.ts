/**
 * The reach chokepoint fence (Refactor 4.12, tier walk).
 *
 * What a character or a cast can reach is `lib/mount-index/reach.ts` (and the
 * forward walk beside it, `tiered-mount-pool.ts`). A tier is never walked by
 * hand: a hand-rolled group loop — a membership read followed by the group's
 * `officialMountPointId` or its `groupDocMountLinks` — is how the group tier
 * came to have three different orders and two dedupe rules; a hand-rolled
 * project-link read is how the project tier came to mean "official only" in
 * some places and "every link" in others.
 *
 * "Which store is the project's" is `resolveProjectStore` in the same file
 * (#425): a call site that reads `officialMountPointId` off a project and
 * looks the store up itself decides for itself what a disabled or missing
 * store means, which is how a `doc_write_file` came to land in a directory no
 * store indexes while an upload went to a sibling store.
 *
 * @jest-environment node
 */

import fs from 'fs'
import path from 'path'

const ROOT = process.cwd()
const SCAN_DIRS = ['lib', 'app']
const REACH_DIR = 'lib/mount-index/'

/** How far after a membership read a store lookup still counts as the same loop. */
const GROUP_LOOP_WINDOW = 30

/**
 * Sites that read a project's links for something other than a reach walk:
 * a yes/no capability probe, a display listing, or the link management API.
 */
const PROJECT_LINK_SANCTIONED = new Set([
  // "Does this project have any stores?" — capability probes for the doc tools.
  'lib/services/chat-message/turn-tools.service.ts',
  'lib/services/carina/carina.service.ts',
  'app/api/v1/tools/route.ts',
  // Display listings of a project's stores.
  'lib/services/prospero-notifications/writer.ts',
  'lib/tools/handlers/project-info-handler.ts',
  'lib/pascal/workbench.ts',
  // The default save target for a project's pictures.
  'app/api/v1/chats/[id]/actions/photo-albums.ts',
  // The project-files bridge and the link management route.
  'lib/file-storage/project-store-bridge.ts',
  'app/api/v1/projects/[id]/mount-points/route.ts',
])

/**
 * Files outside `lib/mount-index/` that read `.officialMountPointId` off a row
 * and are meant to. Anything that needs the store an owner's files live in
 * asks `resolveProjectStore` / `resolveOwnerStore` instead.
 */
const OFFICIAL_POINTER_SANCTIONED = new Set([
  // Persistence: the store-backed overlay that hydrates a project or group from
  // its store, and the middleware that reports that overlay's error.
  'lib/database/document-store-overlay.ts',
  'lib/api/middleware/context.ts',
  // Backup restore and import carry the pointer across instances.
  'lib/backup/restore/restore.ts',
  'lib/import/quilltap-import/execute.ts',
  'lib/import/quilltap-import/selection.ts',
  // The startup heals that set the pointer.
  'lib/startup/ensure-project-scenarios.ts',
  'lib/startup/ensure-group-scenarios.ts',
  // The create routes, which provision the store and report on it.
  'app/api/v1/projects/route.ts',
  'app/api/v1/groups/route.ts',
  // Reports and listings: which store is the official one, by id, for display.
  'lib/tools/almanack/phase5-personae.ts',
  'lib/research/records.ts',
  'lib/pascal/workbench.ts',
  'lib/scenarios/everywhere.ts',
  'lib/services/prospero-notifications/writer.ts',
  'lib/tools/handlers/project-info-handler.ts',
  'lib/photos/photo-album-options.ts',
  // Not yet through the door; they pre-date it. The chat's document and album
  // pickers offer the project's official store, and a project's aesthetic
  // documents are read and written in it by id.
  'app/api/v1/chats/[id]/actions/photo-albums.ts',
  'app/api/v1/chats/[id]/actions/documents.ts',
  'lib/image-gen/aesthetic.ts',
  'app/api/v1/projects/[id]/actions/aesthetic.ts',
])

/** A property read of the pointer, on a line that is not a comment. */
function readsOfficialPointer(text: string): boolean {
  return text
    .split('\n')
    .some((line) => !/^\s*(\*|\/\/|\/\*)/.test(line) && /\.officialMountPointId\b/.test(line))
}

function walk(dir: string, out: string[]): void {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '__tests__') continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full)
  }
}

function sourceFiles(): Array<{ rel: string; text: string }> {
  const files: string[] = []
  for (const dir of SCAN_DIRS) walk(path.join(ROOT, dir), files)
  return files
    .map((file) => path.relative(ROOT, file).split(path.sep).join('/'))
    .filter((rel) => !rel.startsWith(REACH_DIR))
    .map((rel) => ({ rel, text: fs.readFileSync(path.join(ROOT, rel), 'utf8') }))
}

describe('reach chokepoint fence', () => {
  const files = sourceFiles()

  it('no hand-rolled group-tier loop outside lib/mount-index/', () => {
    const offenders: string[] = []
    for (const { rel, text } of files) {
      const lines = text.split('\n')
      lines.forEach((line, i) => {
        if (!line.includes('groupCharacterMembers.findByCharacterId')) return
        const window = lines.slice(i + 1, i + 1 + GROUP_LOOP_WINDOW).join('\n')
        if (/officialMountPointId|groupDocMountLinks/.test(window)) offenders.push(`${rel}:${i + 1}`)
      })
    }
    expect(offenders).toEqual([])
  })

  it('no project-link read outside lib/mount-index/ but the sanctioned display sites', () => {
    const offenders = files
      .filter(({ text }) => text.includes('projectDocMountLinks.findByProjectId'))
      .map(({ rel }) => rel)
      .filter((rel) => !PROJECT_LINK_SANCTIONED.has(rel))
    expect(offenders).toEqual([])
  })

  it('no officialMountPointId read outside lib/mount-index/ but the sanctioned sites', () => {
    const offenders = files
      .filter(({ text }) => readsOfficialPointer(text))
      .map(({ rel }) => rel)
      .filter((rel) => !OFFICIAL_POINTER_SANCTIONED.has(rel))
    expect(offenders).toEqual([])
  })

  it('every sanctioned officialMountPointId site still exists and still reads the pointer', () => {
    for (const rel of OFFICIAL_POINTER_SANCTIONED) {
      const text = fs.readFileSync(path.join(ROOT, rel), 'utf8')
      expect({ rel, reads: readsOfficialPointer(text) }).toEqual({ rel, reads: true })
    }
  })

  it('the doc tools, the move sweep and the upload bridge ask resolveProjectStore', () => {
    for (const rel of [
      'lib/doc-edit/path-resolver.ts',
      'lib/tools/handlers/doc-edit/text-handlers.ts',
      'lib/documents/core/move.ts',
      'lib/file-storage/project-store-bridge.ts',
    ]) {
      const text = fs.readFileSync(path.join(ROOT, rel), 'utf8')
      expect({ rel, asks: text.includes('resolveProjectStore(') }).toEqual({ rel, asks: true })
    }
  })

  it('every sanctioned project-link site still exists and still reads the links', () => {
    for (const rel of PROJECT_LINK_SANCTIONED) {
      const text = fs.readFileSync(path.join(ROOT, rel), 'utf8')
      expect({ rel, reads: text.includes('projectDocMountLinks.findByProjectId') }).toEqual({ rel, reads: true })
    }
  })
})
