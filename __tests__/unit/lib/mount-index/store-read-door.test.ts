/**
 * Whether a document store may be read has one answer: `storeMayBeRead`
 * (`capabilities.ts`), or the list of the stores for which it is yes
 * (`docMountPoints.findReadable`). A store that is switched off is frozen (#1512):
 * read like any other, and never written. No reader decides by the switch itself,
 * and none lists the stores that are switched on: that is for the scan, the
 * watcher and the embedding, which a frozen store does not have, and for lists of
 * places to save to. Whoever is on the list below does one of those, with the
 * reason.
 *
 * A writer asks the guard (`store-write-guard-chokepoint.test.ts`).
 *
 * The second fence is for the same question asked in other words: `storeIsFrozen` and
 * the write flags are for a label, a place to save to and a writer, and say nothing
 * about reading.
 *
 * What the fences cannot see: `enabled` taken off a store under a name that does not
 * say it is one (`row.enabled`, a lambda over a list whose name says nothing), SQL that is
 * put together from parts, and a use that is on the list below and changes what it decides.
 */

import { defineFence, hitAt, enclosingFunction } from '../../../helpers/fence'
import { storeMayBeRead, storeOutOfSight, type StoreReading } from '@/lib/mount-index/capabilities'

const row = (over: Partial<StoreReading> = {}): StoreReading =>
  ({ enabled: false, conversionStatus: 'idle', mountType: 'database', lastScannedAt: null, ...over })

describe('storeOutOfSight', () => {
  it.each([
    ['a store that is switched on', row({ enabled: true })],
    ['one that is being converted', row({ enabled: true, conversionStatus: 'converting' })],
    ['a folder whose first scan has not run yet', row({ enabled: true, mountType: 'filesystem' })],
    ['a frozen store', row()],
    ['a frozen folder that was scanned here', row({ mountType: 'obsidian', lastScannedAt: '2026-01-01T00:00:00.000Z' })],
    ['a frozen store whose last conversion failed', row({ conversionStatus: 'error' })],
  ])('%s may be read', (_what, store) => {
    expect(storeOutOfSight(store)).toBeNull()
    expect(storeMayBeRead(store)).toBe(true)
  })

  it.each([
    ['a store that an import is building', row({ conversionStatus: 'converting' }), 'being-built'],
    ['a folder that nobody has opened here', row({ mountType: 'filesystem' }), 'never-opened'],
    ['the same, its row without the date', row({ mountType: 'obsidian', lastScannedAt: undefined }), 'never-opened'],
  ])('%s may not', (_what, store, why) => {
    expect(storeOutOfSight(store)).toBe(why)
    expect(storeMayBeRead(store)).toBe(false)
  })
})

const INDEXING = 'the scan, the watcher or the embedding, which a frozen store does not have: its index is frozen with it'
/** A name that says it is a list of stores. */
const STORES = '(?:mps|mounts|mountPoints|\\w*[sS]tores)'

const PLACES_TO_SAVE = 'a list of places to save to, where a frozen store has no place'

/** A name that says it is a store. */
const STORE = '(?:mp|mount|mountPoint|claimed|\\w*[sS]tore|\\w*Mount)'

defineFence({
  name: 'a store is judged by its switch',
  door: 'storeMayBeRead (lib/mount-index/capabilities.ts) or docMountPoints.findReadable for a reader; storeIsFrozen for a label; the guard for a writer',
  roots: ['lib', 'server', 'web/src/app', 'packages/quilltap/lib'],
  extensions: ['.ts', '.js'],
  exclude: [/(^|\/)dist\//, /\.generated\.js$/, /\.spec\.ts$/],
  sees: ['lib/mount-index/scan-runner.ts', 'lib/mount-index/watcher.ts', 'lib/pascal/workbench.ts', 'lib/startup/reconcile-embedding-dimensions.ts'],
  find: (file) => [...file.code.matchAll(new RegExp(
    // Not a copy of the value into another record (`enabled: mp.enabled,`): nothing is decided by that.
    `(?<!\\benabled:\\s*)\\b${STORE}(?:\\(\\))?\\??\\.enabled\\b|(?<=\\benabled:\\s*)\\b${STORE}\\??\\.enabled\\b(?!\\s*[,}\\n])|\\bfindEnabled(?:WithUnread)?\\b|\\{[^{}]*\\benabled\\b[^{}:]*\\}\\s*=\\s*(?:await\\s+)?[^;\\n]*\\b${STORE}\\b|\\bdoc_mount_points\\b[^;\`'"]*\\benabled\\b\\s*(?:=|<>|!=|IS\\b)|\\bm\\.enabled\\s*=`
    + `|\\b${STORE}(?:\\(\\))?\\??\\.?\\[['"]enabled['"]\\]`
    + `|\\{[^{}]*\\benabled\\s*:\\s*\\w+[^{}]*\\}\\s*=\\s*(?:await\\s+)?[^;\\n]*\\b${STORE}\\b`
    + `|\\b${STORES}(?:\\(\\))?\\??\\.(?:filter|find|some|every)\\(\\s*(?:\\(\\s*(\\w+)\\s*\\)|(\\w+))\\s*=>[^\\n]*\\b(?:\\1|\\2)\\??\\.enabled\\b`
    + `|\\b${STORES}(?:\\(\\))?\\??\\.(?:filter|find|some|every)\\(\\s*\\(\\s*\\{[^{}]*\\benabled\\b`
    + `|\\bdocMountPoints\\.(?:find|count|exists)\\w*\\(\\s*\\{[^{}]*\\benabled\\s*:\\s*true`
    + `|\\bdoc_mount_points\\b[^;\`]*["']enabled["']\\s*(?:=|<>|!=|IS\\b)`, 'g'))]
    .map((match) => ({ ...hitAt(file, match.index, match[0].length), within: enclosingFunction(file, match.index) })),
  allowed: {
    'lib/mount-index/capabilities.ts': { reason: 'the doors themselves: what a store allows, whether it is frozen, and whether it may be read', matches: 3 },
    'lib/database/repositories/doc-mount-points.repository.ts': { reason: 'the list of the stores that are switched on, where it is made', matches: 3 },
    'lib/mount-index/scan-runner.ts': { reason: INDEXING, matches: 1 },
    'lib/mount-index/watcher.ts': { reason: INDEXING, matches: 3 },
    'lib/mount-index/chunks-to-embed.ts': { reason: INDEXING, matches: 1 },
    'lib/mount-index/backfill-upload-blob-text.ts': { reason: INDEXING, matches: 1 },
    'lib/startup/requeue-unembedded-chunks.ts': { reason: INDEXING, matches: 1 },
    'lib/startup/reconcile-embedding-dimensions.ts': { reason: INDEXING, matches: 1 },
    'lib/background-jobs/handlers/embedding-reindex.ts': { reason: INDEXING, matches: 1 },
    'lib/database/repositories/doc-mount-blobs.repository.ts': { reason: INDEXING, matches: 1 },
    'lib/database/repositories/doc-mount-file-links.repository.ts': { reason: INDEXING, matches: 1 },
    'lib/pascal/workbench.ts#listCustomToolDestinations': { reason: PLACES_TO_SAVE, matches: 1 },
    'lib/import/quilltap-import/import-document-stores.ts': { reason: 'what the file says of its own stores, not of one that is here', matches: 4 },
    'lib/library/document-stores.ts#storeChanges': { reason: 'compares a form with the store it edits', matches: 1 },
    'web/src/app/surfaces/scriptorium/edit-store-dialog.ts#formOf': { reason: 'fills the form that has the switch', matches: 1 },
    'web/src/app/surfaces/aurora/groups/group-linked-stores-card.ts': { reason: 'the word (frozen) beside a store that is listed either way', matches: 2 },
  },
  catches: [
    'const shown = stores.filter((store) => store.enabled)',
    'if (!mp?.enabled) return null',
    'const stores = await repos.docMountPoints.findEnabled()',
    'const { enabled } = await load(store)',
    "db.prepare('SELECT id FROM doc_mount_points WHERE enabled = 1')",
    'if (this.store().enabled) show()',
    "if (mount['enabled']) read(mount)",
    'const shown = stores.filter((s) => s.enabled)',
    'const shown = stores.filter(({ enabled }) => enabled)',
    'const { enabled: on } = store',
    'const open = mountPoints.find(m => m?.enabled)',
    'const rows = await repos.docMountPoints.findByFilter({ enabled: true })',
    `db.prepare('SELECT id FROM "doc_mount_points" WHERE "enabled" = 1')`,
  ],
  passes: [
    'if (!storeMayBeRead(mount)) return null',
    'const stores = await repos.docMountPoints.findReadable()',
    'if (plugin.enabled) load(plugin)',
    'const { enabled } = settings',
    'return { id: mp.id, enabled: mp.enabled }',
  ],
})

const LABEL = 'a word or a sentence about the switch, beside a store that is shown either way'
const WRITES = 'decides about a write, or about work that a frozen store does not have'

defineFence({
  name: 'whether a store may be read is asked as whether it is frozen, or whether it takes a write',
  door: 'storeMayBeRead (lib/mount-index/capabilities.ts) or docMountPoints.findReadable, for a reader',
  roots: ['lib', 'server', 'web/src/app', 'packages/quilltap/lib'],
  extensions: ['.ts', '.js'],
  exclude: [/(^|\/)dist\//, /\.generated\.js$/, /\.spec\.ts$/],
  sees: ['lib/mount-index/reach.ts', 'lib/pascal/tool-preset-pool.ts', 'packages/quilltap/lib/docs-commands.js'],
  find: (file) => [...file.code.matchAll(/(?<!function )\b(?:storeIsFrozen|deriveMountCapabilities)\(/g)]
    .map((match) => ({ ...hitAt(file, match.index, match[0].length + 30), within: enclosingFunction(file, match.index) })),
  allowed: {
    'lib/database/repositories/doc-mount-points.repository.ts#updateLastScanned': { reason: 'a scan that ends in a frozen store leaves no first date', matches: 1 },
    'lib/mount-index/capabilities.ts#storeWriteRefusal': { reason: 'the door of the writers', matches: 1 },
    'lib/mount-index/store-admin.ts': { reason: WRITES, matches: 7 },
    'lib/mount-index/built-in-stores.ts': { reason: 'the three stores that cannot be frozen, and what is said of one that is', matches: 3 },
    'lib/mount-index/character-vault.ts': { reason: 'a store that would be written to if it were adopted', matches: 1 },
    'lib/mount-index/swap-store.ts': { reason: WRITES, matches: 1 },
    'lib/mount-index/sync/index.ts': { reason: 'a line in the log', matches: 1 },
    'lib/mount-index/reach.ts': { reason: 'the status of a project store, which storeMayBeRead then parts into frozen and out of sight', matches: 1 },
    'lib/import/quilltap-import/import-document-stores.ts': { reason: WRITES, matches: 1 },
    'lib/file-storage/deleted-ids.ts#takeIdOffFiles': { reason: 'why a store that the guard has just refused took no write', matches: 1 },
    'lib/file-storage/project-store-bridge.ts': { reason: 'the place to save to; its reader asks storeMayBeRead on the same line', matches: 1 },
    'lib/pascal/tool-preset-pool.ts': { reason: PLACES_TO_SAVE, matches: 1 },
    'lib/photos/photo-album-options.ts': { reason: 'marks an album that takes no picture, which is listed all the same', matches: 2 },
    'lib/search-replace/global/store-documents.ts': { reason: LABEL, matches: 1 },
    'lib/services/prospero-notifications/writer.ts': { reason: LABEL, matches: 3 },
    'lib/library/document-stores.ts#frozenNotice': { reason: LABEL, matches: 1 },
    'lib/library/destination.ts': { reason: 'what a store takes, for a place to put files', matches: 1 },
    'server/routes/v1/mount-points/[id]/route.ts': { reason: 'the flags that the browser greys its verbs by', matches: 1 },
    'web/src/app/surfaces/scriptorium/edit-store-dialog.ts': { reason: 'whether the switch may be turned', matches: 1 },
    'web/src/app/surfaces/scriptorium/store-card.ts': { reason: LABEL, matches: 1 },
    'web/src/app/surfaces/scriptorium/store-detail.ts': { reason: LABEL, matches: 1 },
    'packages/quilltap/lib/docs-commands.js': { reason: LABEL, matches: 1 },
  },
  catches: ['if (!storeIsFrozen(mp)) list.push(mp)', 'if (deriveMountCapabilities(mp).canWrite) return read(mp)'],
  passes: ['if (storeMayBeRead(mp)) list.push(mp)', 'export function deriveMountCapabilities(mp: Store) {}'],
})
