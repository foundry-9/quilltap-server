/**
 * @jest-environment node
 *
 * loadCollagePool (lib/dynamic-backgrounds/pools.ts): which pictures each
 * page's collage may draw from (spec §3.1), read from links, their meta and
 * their subjects.
 */

jest.mock('@/lib/file-storage/lantern-store-bridge', () => ({
  getLanternBackgroundsStore: jest.fn(async () => ({ mountPointId: 'lantern-mp' })),
}))
jest.mock('@/lib/file-storage/project-store-bridge', () => ({
  getProjectDocumentStore: jest.fn(async () => ({ mountPointId: 'project-mp', mountPointName: 'Project store' })),
}))
jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(() => {
    throw new Error('tests pass repos explicitly')
  }),
}))

import { CollageScopeNotFoundError, loadCollagePool } from '@/lib/dynamic-backgrounds/pools'

const USER = 'user-1'
const PROJECT = '11111111-1111-4111-8111-111111111111'
const CHARACTER = '22222222-2222-4222-8222-222222222222'

let n = 0
/**
 * One stored picture: its link (store, path, hash) and its meta. Defaults to
 * a moderated generated picture in some other store, at the root.
 */
function pic(over: {
  meta?: Record<string, unknown>
  mountPointId?: string
  relativePath?: string
  sha256?: string
  subjects?: string[]
} = {}) {
  n += 1
  const linkId = `l${String(n).padStart(3, '0')}`
  const relativePath = over.relativePath ?? `picture-${n}.webp`
  return {
    linkId,
    subjects: over.subjects ?? [],
    link: {
      id: linkId,
      mountPointId: over.mountPointId ?? 'other-mp',
      relativePath,
      fileName: relativePath.split('/').pop() as string,
      originalFileName: null,
      originalMimeType: 'image/webp',
      sha256: over.sha256 ?? `${n}`.padStart(64, '0'),
      fileSizeBytes: 100,
    },
    meta: {
      linkId,
      category: 'IMAGE',
      source: 'GENERATED',
      generationKey: null,
      generationModeration: 'moderated',
      tags: [] as string[],
      width: 1600,
      height: 900,
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-01T00:00:00.000Z',
      ...over.meta,
    },
  }
}

type Pic = ReturnType<typeof pic>

/** A backdrop the job wrote into the project's store, under `story-backgrounds/`. */
const projectBackdrop = (over: Parameters<typeof pic>[0] = {}) =>
  pic({ mountPointId: 'project-mp', relativePath: `story-backgrounds/scene-${n + 1}.webp`, ...over })

/** A project-less backdrop: Lantern store, under generated/. */
const lanternBackdrop = (over: Parameters<typeof pic>[0] = {}) =>
  pic({ mountPointId: 'lantern-mp', relativePath: `generated/scene-${n + 1}.webp`, ...over })

function makeRepos(opts: {
  pictures?: Pic[]
  project?: Record<string, unknown> | null
  chats?: Array<Record<string, unknown>>
  character?: Record<string, unknown> | null
}) {
  const pictures = opts.pictures ?? []
  const byLink = new Map(pictures.map((p) => [p.linkId, p]))
  return {
    docMountLinkMeta: {
      findGeneratedImages: jest.fn(async () =>
        pictures.map((p) => p.meta).filter((m) => m.source === 'GENERATED' && m.category === 'IMAGE'),
      ),
      findInMountPoints: jest.fn(async (ids: readonly string[]) =>
        pictures.filter((p) => ids.includes(p.link.mountPointId)).map((p) => ({ mountPointId: p.link.mountPointId, meta: p.meta })),
      ),
      findLinksBySubjects: jest.fn(async (ids: readonly string[]) => {
        const out = new Map<string, string[]>()
        for (const p of pictures) {
          for (const s of p.subjects.filter((id) => ids.includes(id))) out.set(s, [...(out.get(s) ?? []), p.linkId])
        }
        return out
      }),
      findByTag: jest.fn(async (tag: string) => pictures.map((p) => p.meta).filter((m) => m.tags.includes(tag))),
      findByLinkIds: jest.fn(async (ids: readonly string[]) =>
        new Map(ids.filter((id) => byLink.has(id)).map((id) => [id, byLink.get(id)!.meta])),
      ),
      findSubjectsByLinkIds: jest.fn(async (ids: readonly string[]) =>
        new Map(ids.filter((id) => (byLink.get(id)?.subjects.length ?? 0) > 0).map((id) => [id, byLink.get(id)!.subjects])),
      ),
      findModerationBySha256s: jest.fn(async () => []),
    },
    docMountFileLinks: {
      findByIdsWithContent: jest.fn(async (ids: readonly string[]) =>
        ids.filter((id) => byLink.has(id)).map((id) => byLink.get(id)!.link),
      ),
    },
    disguiseTimeline: { findDisguiseIdsWornBy: jest.fn(async () => []) },
    projects: { findById: jest.fn(async () => (opts.project === undefined ? { id: PROJECT } : opts.project)) },
    chats: {
      findByProjectId: jest.fn(async (projectId: string) =>
        (opts.chats ?? []).filter((c) => c.projectId === projectId),
      ),
      findByIds: jest.fn(async () => []),
    },
    characters: { findByIdRaw: jest.fn(async () => (opts.character === undefined ? { id: CHARACTER, archivedAt: null } : opts.character)) },
  } as never
}

const allow = { allowUncensored: true }
const ids = (pool: Array<{ linkId: string }>) => pool.map((p) => p.linkId).sort()

describe('loadCollagePool — home', () => {
  it('takes project and project-less backdrops, and no tool pictures', async () => {
    const project = projectBackdrop()
    const lantern = lanternBackdrop()
    const tool = pic({ mountPointId: 'lantern-mp', relativePath: 'tool/teapot.webp' })
    const repos = makeRepos({ pictures: [project, lantern, tool] })
    const pool = await loadCollagePool({ scope: 'home', id: null, userId: USER }, allow, repos)
    expect(ids(pool)).toEqual([project.linkId, lantern.linkId].sort())
  })

  it('takes a generated/ picture only in the Lantern store', async () => {
    const lantern = lanternBackdrop()
    const elsewhere = pic({ mountPointId: 'other-mp', relativePath: 'generated/scene.webp' })
    const pool = await loadCollagePool({ scope: 'home', id: null, userId: USER }, allow, makeRepos({ pictures: [lantern, elsewhere] }))
    expect(ids(pool)).toEqual([lantern.linkId])
  })

  it('takes a pre-4.17 project-less backdrop re-filed under recovered/ by the folder its row recorded', async () => {
    const recovered = pic({ mountPointId: 'uploads-mp', relativePath: 'recovered/old-scene.webp' })
    const recoveredOther = pic({ mountPointId: 'uploads-mp', relativePath: 'recovered/old-portrait.webp' })
    const repos = makeRepos({ pictures: [recovered, recoveredOther] }) as unknown as Record<string, unknown>
    const findByIdsOrMountLinkIds = jest.fn(async () => [
      { id: 'row-scene', mountLinkId: recovered.linkId, folderPath: '/story-backgrounds/' },
      { id: 'row-portrait', mountLinkId: recoveredOther.linkId, folderPath: '/character-avatars/' },
    ])
    repos.files = { findByIdsOrMountLinkIds }
    const pool = await loadCollagePool({ scope: 'home', id: null, userId: USER }, allow, repos as never)
    expect(ids(pool)).toEqual([recovered.linkId])
    expect(findByIdsOrMountLinkIds).toHaveBeenCalledWith([recovered.linkId, recoveredOther.linkId])
  })

  it('never takes avatar rolls or non-images, and dedupes by sha256', async () => {
    const a = projectBackdrop()
    const twin = projectBackdrop({ sha256: a.link.sha256 })
    const roll = projectBackdrop({ meta: { generationKey: 'k' } })
    const pdf = projectBackdrop({ relativePath: 'story-backgrounds/notes.pdf' })
    pdf.link.originalMimeType = 'application/pdf'
    const repos = makeRepos({ pictures: [a, twin, roll, pdf] })
    const pool = await loadCollagePool({ scope: 'home', id: null, userId: USER }, allow, repos)
    expect(ids(pool)).toEqual([a.linkId])
  })

  it('assumes 16:9 for a backdrop with no recorded size and sorts by link id', async () => {
    const b = projectBackdrop({ meta: { width: null, height: null } })
    const a = projectBackdrop()
    const pool = await loadCollagePool({ scope: 'home', id: null, userId: USER }, allow, makeRepos({ pictures: [b, a] }))
    expect(pool.map((p) => p.linkId)).toEqual([b.linkId, a.linkId].sort())
    const sized = pool.find((p) => p.linkId === b.linkId)!
    expect(sized.width / sized.height).toBeCloseTo(16 / 9)
    expect(sized.link.id).toBe(b.linkId)
    expect(sized.sha256).toBe(b.link.sha256)
  })
})

describe('loadCollagePool — project', () => {
  it('takes backdrops filed under the project and those of chats moved into it', async () => {
    const filed = projectBackdrop()
    const moved = lanternBackdrop({ subjects: ['chat-in'] })
    const elsewhere = lanternBackdrop({ subjects: ['chat-out'] })
    const repos = makeRepos({
      chats: [{ id: 'chat-in', projectId: PROJECT }, { id: 'chat-out', projectId: null }],
      pictures: [filed, moved, elsewhere],
    })
    const pool = await loadCollagePool({ scope: 'project', id: PROJECT, userId: USER }, allow, repos)
    expect(ids(pool)).toEqual([filed.linkId, moved.linkId].sort())
  })

  it('throws for an unknown project', async () => {
    await expect(
      loadCollagePool({ scope: 'project', id: PROJECT, userId: USER }, allow, makeRepos({ project: null })),
    ).rejects.toBeInstanceOf(CollageScopeNotFoundError)
  })
})

describe('loadCollagePool — character', () => {
  it('takes avatar rolls only', async () => {
    const roll = pic({ relativePath: 'images/history/a.webp', meta: { generationKey: 'k1', tags: [CHARACTER], width: null, height: null } })
    const notRoll = pic({ relativePath: 'photos/kept.webp', meta: { tags: [CHARACTER] } })
    const pool = await loadCollagePool(
      { scope: 'character', id: CHARACTER, userId: USER },
      allow,
      makeRepos({ pictures: [roll, notRoll] }),
    )
    expect(ids(pool)).toEqual([roll.linkId])
    expect(pool[0].width / pool[0].height).toBeCloseTo(2 / 3)
  })

  it('is empty for an archived character', async () => {
    const roll = pic({ meta: { generationKey: 'k1', tags: [CHARACTER] } })
    const pool = await loadCollagePool(
      { scope: 'character', id: CHARACTER, userId: USER },
      allow,
      makeRepos({ pictures: [roll], character: { id: CHARACTER, archivedAt: '2026-01-01T00:00:00.000Z' } }),
    )
    expect(pool).toEqual([])
  })
})

describe('loadCollagePool — eligibility', () => {
  it('leaves out an unknown picture filed for an Unmoderated chat when uncensored pictures are not allowed', async () => {
    const unknown = lanternBackdrop({ subjects: ['chat-hot'], meta: { generationModeration: null } })
    const clean = lanternBackdrop()
    const repos = makeRepos({ pictures: [unknown, clean] }) as unknown as {
      chats: { findByIds: jest.Mock }
    }
    repos.chats.findByIds.mockResolvedValue([{ id: 'chat-hot', conciergeMode: 'unmoderated' }])
    const pool = await loadCollagePool({ scope: 'home', id: null, userId: USER }, { allowUncensored: false }, repos as never)
    expect(ids(pool)).toEqual([clean.linkId])
  })
})
