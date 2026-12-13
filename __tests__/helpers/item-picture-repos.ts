/**
 * An in-memory fake of what an item's picture history reads and writes
 * (refactor 4.17 Phase 8): the links (`docMountFileLinks`), their meta and
 * subjects (`docMountLinkMeta`), the aliases of retired `files.id`s
 * (`docMountLinkAliases`) and the `files` rows still written beside the
 * links (`files`). Enough for `lib/wardrobe/item-images.ts`, the family
 * kernel and the Wardrobe gallery to run their real reads.
 *
 * A picture is described once ({@link FakePicture}); the repositories answer
 * from that list, in the order it was given (the order the pictures were
 * filed). Bytes are read through `@/lib/mount-index/read-file`; mock it with
 * {@link readFileModule} so a link's bytes are `bytes:<mount>:<path>`.
 */

import type { DocMountFileLinkWithContent, DocMountLinkMeta } from '@/lib/schemas/mount-index.types'

/** One stored picture: a link filed for one or more subjects, with its meta and (optionally) the row behind it. */
export interface FakePicture {
  linkId: string
  /** The subjects (items) the link is filed for. */
  subjects: string[]
  createdAt: string
  mountPointId?: string
  /** The link's leaf name; default `<linkId>.webp`. */
  fileName?: string
  /** The images folder its path is under; default `Wardrobe/images`. */
  imagesFolder?: string
  description?: string
  sha256?: string
  /** Meta fields over the defaults (IMAGE, GENERATED); `null` for a link with no meta. */
  meta?: Partial<DocMountLinkMeta> | null
  /** The `files` row behind it: recording the link (`recorded`), known only by alias (`alias`), or none. */
  row?: { id: string; via: 'recorded' | 'alias'; extra?: Record<string, unknown> } | null
}

export function makeLink(p: FakePicture): DocMountFileLinkWithContent {
  const fileName = p.fileName ?? `${p.linkId}.webp`
  const folder = p.imagesFolder ?? 'Wardrobe/images'
  return {
    id: p.linkId,
    fileId: `content-${p.linkId}`,
    mountPointId: p.mountPointId ?? 'vault-src',
    relativePath: `${folder}/${p.subjects[0]}/${fileName}`,
    fileName,
    originalFileName: fileName,
    originalMimeType: 'image/png',
    description: p.description ?? '',
    sha256: p.sha256 ?? `sha-${p.linkId}`,
    fileSizeBytes: 100,
    fileType: 'blob',
    source: 'database',
    createdAt: p.createdAt,
    updatedAt: p.createdAt,
  } as unknown as DocMountFileLinkWithContent
}

export function makeMeta(p: FakePicture): DocMountLinkMeta | null {
  if (p.meta === null) return null
  return {
    linkId: p.linkId,
    category: 'IMAGE',
    source: 'GENERATED',
    width: null,
    height: null,
    generationPrompt: `prompt for ${p.linkId}`,
    generationModel: null,
    generationRevisedPrompt: null,
    generationKey: null,
    generationModeration: null,
    tags: [...p.subjects],
    createdAt: p.createdAt,
    updatedAt: p.createdAt,
    ...(p.meta ?? {}),
  } as DocMountLinkMeta
}

/** The `files` row behind a picture, as `files.findByIdOrMountLinkId` answers it. */
export function makeRow(p: FakePicture): Record<string, unknown> | null {
  if (!p.row) return null
  const meta = makeMeta(p)
  const link = makeLink(p)
  return {
    id: p.row.id,
    userId: 'user-1',
    sha256: link.sha256,
    originalFilename: link.fileName,
    mimeType: 'image/webp',
    size: 10,
    linkedTo: [...p.subjects],
    source: meta?.source ?? 'GENERATED',
    category: meta?.category ?? 'IMAGE',
    generationPrompt: meta?.generationPrompt ?? null,
    description: null,
    tags: [...p.subjects],
    storageKey: `mount-blob:${link.mountPointId}:blob-${p.linkId}`,
    mountLinkId: p.row.via === 'recorded' ? p.linkId : null,
    projectId: null,
    folderPath: null,
    createdAt: p.createdAt,
    updatedAt: p.createdAt,
    ...(p.row.extra ?? {}),
  }
}

/**
 * The fake repositories over `pictures` (mutable: `state.pictures` may be
 * edited by a test). `dropLinkAt` is what a mocked
 * `deleteWardrobeItemImageLink` should call, so a removed picture leaves the
 * list.
 */
export function makeItemPictureRepos(initial: FakePicture[], opts: { extraAliases?: Record<string, string> } = {}) {
  const state = { pictures: [...initial], rows: new Map<string, Record<string, unknown>>() }
  for (const p of state.pictures) {
    const row = makeRow(p)
    if (row) state.rows.set(row.id as string, row)
  }
  const live = () => state.pictures
  const byLink = (id: string) => live().find((p) => p.linkId === id)

  /** The live link a retired row id's alias names, else undefined. */
  const aliasOf = (rowId: string): string | undefined => {
    const linkId = opts.extraAliases?.[rowId] ?? live().find((x) => x.row?.id === rowId && x.row.via === 'alias')?.linkId
    return linkId && byLink(linkId) ? linkId : undefined
  }

  const repos = {
    docMountLinkMeta: {
      findLinksBySubjects: jest.fn(async (ids: string[]) => {
        const out = new Map<string, string[]>()
        for (const p of live()) {
          for (const s of p.subjects) {
            if (!ids.includes(s)) continue
            out.set(s, [...(out.get(s) ?? []), p.linkId])
          }
        }
        return out
      }),
      findByLinkIds: jest.fn(async (ids: string[]) => {
        const out = new Map<string, DocMountLinkMeta>()
        for (const id of ids) {
          const p = byLink(id)
          const meta = p ? makeMeta(p) : null
          if (meta) out.set(id, meta)
        }
        return out
      }),
      findSubjectsByLinkIds: jest.fn(async (ids: string[]) => {
        const out = new Map<string, string[]>()
        for (const id of ids) {
          const p = byLink(id)
          if (p && p.subjects.length > 0) out.set(id, [...p.subjects])
        }
        return out
      }),
      findModerationBySha256s: jest.fn(async () => [] as Array<{ sha256: string; linkId: string; generationModeration: string }>),
    },
    docMountFileLinks: {
      findByIdsWithContent: jest.fn(async (ids: string[]) =>
        ids.map((id) => byLink(id)).filter((p): p is FakePicture => !!p).map(makeLink)),
      findByIdWithContent: jest.fn(async (id: string) => {
        const p = byLink(id)
        return p ? makeLink(p) : null
      }),
    },
    docMountLinkAliases: {
      findLinkIdsByLegacyFileIds: jest.fn(async (ids: string[]) => {
        const out = new Map<string, string>()
        for (const id of ids) {
          const linkId = aliasOf(id)
          if (linkId) out.set(id, linkId)
        }
        return out
      }),
      findLinkIdByLegacyFileId: jest.fn(async (id: string) => aliasOf(id) ?? null),
      findLegacyFileIdsByLinkId: jest.fn(async (linkId: string) => {
        const fromPictures = live().filter((p) => p.linkId === linkId && p.row?.via === 'alias').map((p) => p.row!.id)
        const fromExtra = Object.entries(opts.extraAliases ?? {}).filter(([, l]) => l === linkId).map(([r]) => r)
        return [...fromPictures, ...fromExtra]
      }),
    },
    files: {
      findByIdOrMountLinkId: jest.fn(async (id: string) => {
        for (const row of state.rows.values()) {
          if (row.id === id || (row.mountLinkId && row.mountLinkId === id)) return row
        }
        return null
      }),
      create: jest.fn(async (data: Record<string, unknown>, options: { id: string }) => {
        const row = { ...data, id: options.id, createdAt: 'now', updatedAt: 'now' }
        state.rows.set(options.id, row)
        return row
      }),
      update: jest.fn(async () => null),
      delete: jest.fn(async (id: string) => state.rows.delete(id)),
    },
  }

  /** Drop the link at `<folder>/<itemId>/<leaf>` in `mountPointId`, as the bridge's delete would; true when one was there. */
  function dropLinkAt(mountPointId: string, itemId: string, leafName: string, folder = 'Wardrobe/images'): boolean {
    const path = `${folder}/${itemId}/${leafName}`
    const before = state.pictures.length
    state.pictures = state.pictures.filter((p) => {
      const link = makeLink(p)
      return !(link.mountPointId === mountPointId && link.relativePath === path)
    })
    return state.pictures.length < before
  }

  return { repos, state, dropLinkAt }
}

/** A `jest.mock('@/lib/mount-index/read-file', …)` factory: a link's bytes are `bytes:<mount>:<path>`. */
export function readFileModule() {
  return {
    readMountFileBytes: jest.fn(async (mountPointId: string, relativePath: string) => {
      const bytes = Buffer.from(`bytes:${mountPointId}:${relativePath}`)
      return { bytes, mimeType: 'image/webp', sha256: 'sha', sizeBytes: bytes.length, fileType: 'blob' }
    }),
  }
}
