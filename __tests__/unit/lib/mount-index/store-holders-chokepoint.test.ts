/**
 * Who has a store as its own is asked at one door by whatever goes by the answer.
 * `classifyMount` is for the text of a label or a list, and each of its callers is
 * named here with what it does.
 */

import { defineFence } from '../../../helpers/fence'

const ROOTS = ['lib', 'server', 'migrations', 'scripts', 'packages/quilltap/lib', 'packages/quilltap/bin'] as const
const DOOR = 'holdersOfStore (lib/mount-index/store-holders.ts), or classifyMountOrThrow (lib/mount-index/reach.ts) where General counts'

defineFence({
  name: 'the owner of a store as a validated row',
  door: DOOR,
  roots: ROOTS,
  extensions: ['.ts', '.mts', '.js', '.mjs'],
  exclude: ['lib/cli-core/'],
  sees: ['lib/mount-index/reach.ts', 'lib/mount-index/store-admin.ts', 'lib/tools/handlers/doc-edit/shared.ts'],
  find: /\bfindByStorePointer\w*/,
  allowed: {
    'lib/mount-index/reach.ts#classifyMount': { matches: 3, reason: 'the one reader for labels and lists, whose callers the next fence names' },
    'lib/database/repositories/store-backed.repository.ts#findByStorePointerRaw': 'defines the read',
  },
  catches: [
    'const owner = await repos.characters.findByStorePointerRaw(id)',
    "const read = repos.projects['findByStorePointerRaw']",
  ],
  passes: ["const [owner] = await holdersOfStore(id, ['character'])"],
})

defineFence({
  name: 'the owner of a store for a label',
  door: DOOR,
  roots: ROOTS,
  extensions: ['.ts', '.mts', '.js', '.mjs'],
  exclude: ['lib/cli-core/'],
  sees: ['lib/mount-index/reach.ts', 'lib/mount-index/deconvert-rule.ts', 'server/routes/v1/projects/[id]/actions/files.ts'],
  find: [/\bclassifyMount\s*\(/, /\bclassifyMount\s+as\b/, /=\s*classifyMount\b(?!\s*\()/, /[(,:]\s*classifyMount\s*[,)}]/],
  allowed: {
    'lib/mount-index/reach.ts#classifyMount': 'defines the reader for labels',
    'lib/research/scope.ts#withOwners': { matches: 1, reason: 'names the owner beside each store in a list' },
    'lib/research/pictures.ts#placeOfLink': { matches: 1, reason: 'says where a picture is' },
    'lib/background-jobs/host/undone-work.ts#addresseeOf': { matches: 1, reason: 'names the addressee of a letter in a notice' },
  },
  catches: [
    'const owner = await classifyMount(store.id)',
    "import { classifyMount as whose } from '@/lib/mount-index/reach'",
    'const whose = classifyMount;',
    'const owners = await forEachRow(ids, classifyMount)',
    'const reads = { whose: classifyMount }',
  ],
  passes: ['const owner = await classifyMountOrThrow(store.id)', "import { classifyMount } from '@/lib/mount-index/reach'"],
})

defineFence({
  name: 'the owner columns',
  door: DOOR,
  roots: ROOTS,
  extensions: ['.ts', '.mts', '.js', '.mjs'],
  exclude: ['lib/cli-core/'],
  sees: ['lib/mount-index/store-holders.ts', 'lib/database/repositories/archived-vaults.ts'],
  find: [
    /\bfindHoldersOfStores\b/,
    /\b(?:WHERE|AND|OR|ON)\s+["`\w.]*(?:characterDocumentMountPointId|officialMountPointId)["`]?\s*(?:IN\b|=)/i,
    /\b(?:WHERE|AND|OR|ON)\s+["`\w.]+\s*=\s*["`\w.]*(?:characterDocumentMountPointId|officialMountPointId)\b/i,
    /Filter\(\{\s*(?:characterDocumentMountPointId|officialMountPointId)\b/,
  ],
  allowed: {
    'lib/mount-index/store-holders.ts': 'the door itself',
    'lib/database/repositories/store-backed.repository.ts#findHoldersOfStores': 'defines the read',
    'lib/database/repositories/archived-vaults.ts': 'asks inside a write, where nothing can be awaited, and throws as the door does',
  },
  catches: [
    'const holders = await repos.groups.findHoldersOfStores([id])',
    "rawQuery('SELECT id FROM characters WHERE characterDocumentMountPointId = ?', [id])",
    'db.prepare(`SELECT id FROM projects WHERE "officialMountPointId" IN ${list.sql}`)',
    'repos.projects.findOneByFilter({ officialMountPointId: id })',
    'SELECT m.id FROM doc_mount_points m JOIN projects p ON p.officialMountPointId = m.id',
    'SELECT m.id FROM doc_mount_points m JOIN projects p ON m.id = p.officialMountPointId',
    'SELECT 1 FROM a JOIN characters c ON a.x = 1 AND a.id = c.characterDocumentMountPointId',
    'SELECT 1 FROM a, characters c WHERE a.id = c.characterDocumentMountPointId',
  ],
  passes: [
    'const holders = await holdersOfStores(ids)',
    'const store = project.officialMountPointId ? await repos.docMountPoints.findById(project.officialMountPointId) : null',
  ],
})

defineFence({
  name: 'the owner of a store by comparing its pointer',
  door: DOOR,
  roots: ROOTS,
  extensions: ['.ts', '.mts', '.js', '.mjs'],
  exclude: ['lib/cli-core/', 'lib/database/repositories/'],
  sees: ['lib/pascal/workbench.ts', 'lib/mount-index/store-admin.ts'],
  find: [
    /\.(?:characterDocumentMountPointId|officialMountPointId)\b\)?\s*[!=]==?(?![=\s]*(?:null|undefined)\b)/,
    /[!=]==?\s*\(?[\w.?![\]]*\.(?:characterDocumentMountPointId|officialMountPointId)\b/,
  ],
  allowed: {
    'lib/import/quilltap-import/execute.ts': { matches: 1, reason: 'leaves the own store of a group in the file out of its links; both ids are from the file' },
    'lib/import/quilltap-import/reconcile.ts': { matches: 1, reason: 'asks whether the one character it is writing already has the vault' },
    'lib/mount-index/character-vault.ts': { matches: 1, reason: 'reads the one character again to see that its pointer was written' },
    'lib/pascal/workbench.ts': { matches: 2, reason: 'labels the stores of the tool library, and marks the own one of a group' },
    'lib/research/records.ts': { matches: 1, reason: 'labels the own store in a list of stores' },
    'lib/startup/ensure-group-scenarios.ts': { matches: 1, reason: 'counts for the log whether the pointer was mended' },
    'lib/startup/ensure-project-scenarios.ts': { matches: 1, reason: 'counts for the log whether the pointer was mended' },
  },
  catches: [
    '(await characters.findAllRaw()).some((c) => c.characterDocumentMountPointId === id)',
    'projects.find((p) => id === p.officialMountPointId)',
  ],
  passes: ['if (project.officialMountPointId === null) return', 'const id = project.officialMountPointId'],
})

defineFence({
  name: 'the answer of the door replaced when it fails',
  door: 'let the failed read through: it refuses the act',
  roots: ['lib', 'server', 'migrations', 'scripts'],
  exclude: ['lib/cli-core/'],
  sees: ['lib/mount-index/store-admin.ts', 'lib/mount-index/archived-owner.ts'],
  find: /\b(?:holdersOfStores?|classifyMountOrThrow)\((?:[^()]|\([^()]*\))*\)\s*\.catch\(/,
  catches: ['const holders = await holdersOfStore(id).catch(() => [])', 'const owner = await classifyMountOrThrow(idOf(store)).catch(() => null)'],
  passes: ["const [owner] = await holdersOfStore(id, ['character'])"],
})
