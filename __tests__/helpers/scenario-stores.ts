/**
 * An in-memory stand-in for the repositories the scenario location reads:
 * document-store files by `(mountPointId, relativePath)`, plus the raw owner
 * rows (characters, projects, groups) that point at those mounts.
 *
 * The location's own logic — path validation, parsing, default resolution,
 * classification, the character tier's id derivation — runs for real on top;
 * only storage is faked. File writes (`writeDatabaseDocument` and friends) are
 * module-mocked by each suite and routed into `files` with `applyWrite`.
 */

import { sameStorePath } from '@/lib/mount-index/store-path-fold'
import type { RepositoryContainer } from '@/lib/repositories/factory'

export interface FakeOwner {
  id: string
  name: string
  officialMountPointId?: string | null
}

export interface FakeCharacter {
  id: string
  name: string
  characterDocumentMountPointId: string | null
  archivedAt?: string | null
  defaultScenarioId?: string | null
}

export interface FakeScenarioStores {
  /** `mountPointId|relativePath` → content. */
  files: Map<string, string>
  characters: FakeCharacter[]
  projects: FakeOwner[]
  groups: FakeOwner[]
  repos: RepositoryContainer
  put(mountPointId: string, relativePath: string, content: string): void
  calls: {
    findManyByMountPointsInFolder: jest.Mock
    addScenario: jest.Mock
    updateScenario: jest.Mock
    removeScenario: jest.Mock
    characterUpdate: jest.Mock
  }
}

/**
 * `editDatabaseDocument` over `files`, for a suite that stands in for the store's
 * module. What it writes goes to `write`, the suite's `writeDatabaseDocument`.
 * Nobody saves in between here: that is for the suites on a real store.
 */
export async function editOverFiles(
  stores: FakeScenarioStores,
  write: (mountPointId: string, relativePath: string, content: string) => unknown,
  mountPointId: string,
  relativePath: string,
  change: (current: { text: string; mtime: number }) => string | null,
): Promise<{ outcome: 'written' | 'unchanged' | 'absent' }> {
  const key = [...stores.files.keys()].find((at) => sameStorePath(at, `${mountPointId}|${relativePath}`))
  if (key === undefined) return { outcome: 'absent' }
  const text = stores.files.get(key)!
  const next = change({ text, mtime: 0 })
  if (next === null || next === text) return { outcome: 'unchanged' }
  await write(mountPointId, relativePath, next)
  return { outcome: 'written' }
}

const STAMP = '2026-10-12T00:00:00.000Z'

function docFor(mountPointId: string, relativePath: string, content: string) {
  return {
    id: `doc:${mountPointId}:${relativePath}`,
    fileId: `file:${mountPointId}:${relativePath}`,
    content,
    contentSha256: '',
    plainTextLength: content.length,
    createdAt: STAMP,
    updatedAt: STAMP,
    linkId: `link:${mountPointId}:${relativePath}`,
    mountPointId,
    relativePath,
    fileName: relativePath.split('/').pop() ?? relativePath,
    folderId: null,
    lastModified: STAMP,
    linkGroupId: null,
    fileType: 'markdown' as const,
  }
}

export function makeScenarioStores(seed: {
  characters?: FakeCharacter[]
  projects?: FakeOwner[]
  groups?: FakeOwner[]
} = {}): FakeScenarioStores {
  const files = new Map<string, string>()
  const characters = seed.characters ?? []
  const projects = seed.projects ?? []
  const groups = seed.groups ?? []

  const findManyByMountPointsInFolder = jest.fn(async (mountPointIds: string[], folder: string) => {
    const prefix = `${folder}/`.toLowerCase()
    const docs = []
    for (const [key, content] of files) {
      const [mountPointId, relativePath] = key.split('|')
      if (!mountPointIds.includes(mountPointId)) continue
      if (!relativePath.toLowerCase().startsWith(prefix)) continue
      if (relativePath.slice(prefix.length).includes('/')) continue
      docs.push(docFor(mountPointId, relativePath, content))
    }
    return docs
  })

  const addScenario = jest.fn(async () => ({ id: 'transient' }))
  const updateScenario = jest.fn(async () => ({ id: 'updated' }))
  const removeScenario = jest.fn(async () => true)
  const characterUpdate = jest.fn(async () => ({}))

  const findByMountPointAndPath = async (mountPointId: string, relativePath: string) => {
    // NOCASE, as the real lookup is; the row answers with its stored path.
    for (const [key, content] of files) {
      const [mount, stored] = key.split('|')
      if (mount === mountPointId && sameStorePath(stored, relativePath)) {
        return docFor(mountPointId, stored, content)
      }
    }
    return null
  }

  const holdersIn = <T extends { id: string; name: string; archivedAt?: string | null }>(owners: T[], pointer: keyof T) =>
    jest.fn(async (ids: readonly string[]) =>
      owners.flatMap((o) => (ids.includes(o[pointer] as string) ? [{ id: o.id, name: o.name, mountPointId: o[pointer] as string, archivedAt: o.archivedAt ?? null }] : [])))

  const repos = {
    docMountDocuments: {
      findByMountPointAndPath: jest.fn(findByMountPointAndPath),
      findManyByMountPointsInFolder,
    },
    docMountFileLinks: { findByMountPointAndPath: jest.fn(findByMountPointAndPath) },
    docMountFolders: { findByMountPointAndPath: jest.fn(async () => null) },
    characters: {
      findByIdRaw: jest.fn(async (id: string) => characters.find((c) => c.id === id) ?? null),
      findAllRaw: jest.fn(async () => characters),
      findHoldersOfStores: holdersIn(characters, 'characterDocumentMountPointId'),
      addScenario,
      updateScenario,
      removeScenario,
      update: characterUpdate,
    },
    projects: {
      findByIdRaw: jest.fn(async (id: string) => projects.find((p) => p.id === id) ?? null),
      findAllRaw: jest.fn(async () => projects),
      findHoldersOfStores: holdersIn(projects, 'officialMountPointId'),
    },
    groups: {
      findByIdRaw: jest.fn(async (id: string) => groups.find((g) => g.id === id) ?? null),
      findAllRaw: jest.fn(async () => groups),
      findHoldersOfStores: holdersIn(groups, 'officialMountPointId'),
    },
  } as unknown as RepositoryContainer

  return {
    files,
    characters,
    projects,
    groups,
    repos,
    put(mountPointId, relativePath, content) {
      files.set(`${mountPointId}|${relativePath}`, content)
    },
    calls: { findManyByMountPointsInFolder, addScenario, updateScenario, removeScenario, characterUpdate },
  }
}
