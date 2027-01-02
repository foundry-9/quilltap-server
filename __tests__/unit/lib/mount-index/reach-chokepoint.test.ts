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
 * **A caller looks at `unread`** (refactor 5.1, S1.P17). A walk names the tiers
 * it could not list, and a caller that drops the names takes an unread tier for
 * an empty one: that is how a rollback came to take off what hung in a store
 * that could not be read for a moment (L021).
 */

import fs from 'fs'
import path from 'path'
import { readSourceFiles, stripComments } from '../../../helpers/source-tree'

const ROOT = process.cwd()
const SCAN_DIRS = ['lib', 'server']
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
  'server/routes/v1/tools/route.ts',
  // Display listings of a project's stores.
  'lib/services/prospero-notifications/writer.ts',
  'lib/tools/handlers/project-info-handler.ts',
  'lib/pascal/workbench.ts',
  // The default save target for a project's pictures.
  'server/routes/v1/chats/[id]/actions/photo-albums.ts',
  // The project-files bridge and the link management route.
  'lib/file-storage/project-store-bridge.ts',
  'server/routes/v1/projects/[id]/mount-points/route.ts',
])

/**
 * Files outside `lib/mount-index/` that read `.officialMountPointId` off a row
 * and are meant to. Anything that needs the store an owner's files live in
 * asks `resolveProjectStore` / `resolveOwnerStore` instead.
 */
const OFFICIAL_POINTER_SANCTIONED = new Set([
  // Persistence: the store-backed overlay that hydrates a project or group from
  // its store, and the mapping that reports that overlay's error.
  'lib/database/document-store-overlay.ts',
  'lib/api/middleware/map-error.ts',
  // Backup restore and import carry the pointer across instances.
  'lib/backup/restore/restore.ts',
  'lib/import/quilltap-import/execute.ts',
  'lib/import/quilltap-import/selection.ts',
  // The startup heals that set the pointer.
  'lib/startup/ensure-project-scenarios.ts',
  'lib/startup/ensure-group-scenarios.ts',
  // The create routes, which provision the store and report on it.
  'server/routes/v1/projects/route.ts',
  'server/routes/v1/groups/route.ts',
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
  'server/routes/v1/chats/[id]/actions/photo-albums.ts',
  'server/routes/v1/chats/[id]/actions/documents.ts',
  'lib/image-gen/aesthetic.ts',
  'server/routes/v1/projects/[id]/actions/aesthetic.ts',
])

/** A property read of the pointer, outside comments. */
function readsOfficialPointer(text: string): boolean {
  return /\.officialMountPointId\b/.test(stripComments(text))
}

/** The walks that answer `unread` beside their stores. */
const WALKS =
  /\b(?:resolveProjectMountPointIds(?:ForChat)?|resolveGroupMountPointIdsForCharacter|resolveMountPointIdsForGroup|resolveGroupMountsForCharacter|groupMountsFor|castGroupMounts|resolveTieredMountPool|resolveCastPool|generalTierMounts)\s*\(/

const HANDED_ON = 'the tier goes whole to the wardrobe pool, whose `unread` joins it'
const DOC_TOOLS = 'the doc tools go on with what they reach; what they then say is the document acts\' (S10.P11, S10.P13)'
/**
 * Callers of a walk that neither use `unread` nor ask `requireWholeReach`, each
 * with its reason. An entry that is not needed any more fails too.
 */
const UNREAD_NOT_USED: Record<string, string> = {
  'lib/research/chat-state.ts': HANDED_ON,
  'lib/chat/opening/green-room/inventory.ts': HANDED_ON,
  'lib/background-jobs/handlers/character-avatar.ts': HANDED_ON,
  'lib/background-jobs/handlers/scene-state-tracking.ts': HANDED_ON,
  'lib/background-jobs/handlers/wardrobe-announcement.ts': HANDED_ON,
  'lib/disguises/wear-wardrobe.ts': HANDED_ON,
  'lib/services/scene-picture/prepare.ts': HANDED_ON,
  'lib/chat/context-manager.ts': 'the pool goes whole to the knowledge search, and its project tier (`projectTierOf`) to the wardrobe pool',
  'lib/scenario-builder/mount-pool.ts': 'the pool is the answer, handed back whole',
  'lib/pascal/custom-tools.ts': 'the roster goes on with the stores it reaches; its `incomplete` is about a store or a definition, not yet about a tier',
  'lib/doc-edit/path-resolver.ts': DOC_TOOLS,
  'lib/tools/handlers/doc-edit/text-handlers.ts': DOC_TOOLS,
  'lib/tools/handlers/search-scriptorium-handler.ts': DOC_TOOLS,
}

/**
 * Entries of the list above whose `unread` is about something else: the rows of
 * stores (`readEach`, `getAccessibleMountPoints`) or the sources of a search.
 * The scan reads words, so it cannot see that these pass over the walk's own.
 */
const UNREAD_OF_SOMETHING_ELSE = new Set([
  'lib/pascal/custom-tools.ts',
  'lib/doc-edit/path-resolver.ts',
  'lib/tools/handlers/doc-edit/text-handlers.ts',
  'lib/tools/handlers/search-scriptorium-handler.ts',
])

/** Whether a source calls a walk, and whether its code (not its comments, nor an empty `unread: []`) looks at what was unread. */
function walkUse(source: string): { calls: boolean; looks: boolean } {
  const code = stripComments(source)
  return { calls: WALKS.test(code), looks: /\bunread\b(?!-tier|: \[\])|\brequireWholeReach\s*\(/.test(code) }
}

function sourceFiles(): Array<{ rel: string; text: string }> {
  return readSourceFiles({ roots: SCAN_DIRS, includeTests: true, exclude: [/(^|\/)__tests__\//] }).filter(
    ({ rel }) => !rel.startsWith(REACH_DIR),
  )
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

  it('every caller of a walk looks at `unread`, or is listed with a reason', () => {
    const blind = files.filter(({ rel, text }) => {
      const { calls, looks } = walkUse(text)
      return calls && (!looks || UNREAD_OF_SOMETHING_ELSE.has(rel))
    })
    expect(blind.map(({ rel }) => rel).sort()).toEqual(Object.keys(UNREAD_NOT_USED).sort())
  })

  it('every entry that is there for an `unread` of another kind still has one', () => {
    const idle = [...UNREAD_OF_SOMETHING_ELSE].filter((rel) => {
      const file = files.find((f) => f.rel === rel)
      return !file || !walkUse(file.text).looks
    })
    expect(idle).toEqual([])
  })

  it('the rule sees a blind caller, and is not satisfied by a comment', () => {
    const call = 'const { mountPointIds } = await resolveProjectMountPointIds(id)'
    expect(walkUse(call)).toEqual({ calls: true, looks: false })
    expect(walkUse(`// unread is nothing here\n${call}`)).toEqual({ calls: true, looks: false })
    expect(walkUse('const { mountPointIds, unread } = await groupMountsFor(id)')).toEqual({ calls: true, looks: true })
    expect(walkUse(`${call}; const pool = { unread: [] }`)).toEqual({ calls: true, looks: false })
    expect(walkUse("requireWholeReach(await castGroupMounts(ids), 'list them')")).toEqual({ calls: true, looks: true })
    expect(walkUse('// resolveCastPool(opts) is elsewhere')).toEqual({ calls: false, looks: false })
  })

  it('every sanctioned project-link site still exists and still reads the links', () => {
    for (const rel of PROJECT_LINK_SANCTIONED) {
      const text = fs.readFileSync(path.join(ROOT, rel), 'utf8')
      expect({ rel, reads: text.includes('projectDocMountLinks.findByProjectId') }).toEqual({ rel, reads: true })
    }
  })
})
