/**
 * Project `add-file` / `remove-file` are store moves (refactor 4.17 Phase 8):
 * `add-file` moves a link from Quilltap Uploads or another project's own store
 * into the project's own store (the one `list-files` lists) through the store
 * browser's Move door (`moveFile`), keeping its relative path; `remove-file`
 * moves a link in the project's store out to Quilltap Uploads. A link in any
 * other store is refused; a collision at the destination is a 409 naming the
 * path. `remove-file` also takes the project off the link's subjects
 * (refactor 4.17 Phase 11), so a file filed for it by subject stops counting.
 */

jest.mock('@/lib/files/link-store-guard', () => jest.requireActual('@/__tests__/helpers/stores-switched-on').linkStoresSwitchedOn())
jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})
jest.mock('@/lib/file-storage/project-store-bridge', () => ({ getProjectDocumentStoreToRead: jest.fn() }))
jest.mock('@/lib/mount-index/reach', () => ({
  resolveProjectStore: jest.fn(),
  projectStoreRefusal: jest.fn(),
  classifyMountOrThrow: jest.fn(),
}))
jest.mock('@/lib/mount-index/file-ops', () => ({
  moveFile: jest.fn(),
  FileOpError: jest.requireActual('@/lib/mount-index/file-op-error').FileOpError,
}))
jest.mock('@/lib/mount-index/database-store', () => ({
  DatabaseStoreError: class DatabaseStoreError extends Error {
    constructor(message: string, public code: string) {
      super(message)
    }
  },
}))

import { handleAddFile, handleRemoveFile } from '@/server/routes/v1/projects/[id]/actions/files'
import { getProjectDocumentStoreToRead } from '@/lib/file-storage/project-store-bridge'
import { getUserUploadsStore, requireUserUploadsStore } from '@/lib/file-storage/user-uploads-bridge'
import { storeOwner } from '../../../../../../../helpers/store-owner'
import { classifyMountOrThrow, projectStoreRefusal, resolveProjectStore } from '@/lib/mount-index/reach'
import { moveFile } from '@/lib/mount-index/file-ops'
import { FileOpError } from '@/lib/mount-index/file-op-error'
import { DatabaseStoreError } from '@/lib/mount-index/database-store'

const PROJECT_ID = 'project-1'
const PROJECT_STORE = 'mp-project'
const OTHER_PROJECT_STORE = 'mp-other-project'
const UPLOADS = 'mock-uploads-mount'
const PATH = 'images/map.webp'

const STORES: Record<string, { id: string; name: string; mountType: string }> = {
  [PROJECT_STORE]: { id: PROJECT_STORE, name: 'The Estate Files', mountType: 'database' },
  [OTHER_PROJECT_STORE]: { id: OTHER_PROJECT_STORE, name: 'The Folly Files', mountType: 'database' },
  [UPLOADS]: { id: UPLOADS, name: 'Quilltap Uploads', mountType: 'database' },
  'mp-vault': { id: 'mp-vault', name: 'Wilhelmina Vault', mountType: 'database' },
  'mp-lantern': { id: 'mp-lantern', name: 'Lantern Backgrounds', mountType: 'database' },
  'mp-folder': { id: 'mp-folder', name: 'Notes Folder', mountType: 'filesystem' },
}

function makeCtx(linkStore: string) {
  return {
    user: { id: 'user-1' },
    repos: {
      projects: { findById: jest.fn(async () => ({ id: PROJECT_ID })) },
      docMountFileLinks: {
        findByIdWithContent: jest.fn(async (id: string) =>
          (id === 'link-1' ? { id, mountPointId: linkStore, relativePath: PATH } : null)),
        removeSubjects: jest.fn(async () => 0),
      },
      docMountPoints: { findById: jest.fn(async (id: string) => STORES[id] ?? null) },
    },
  }
}

const jsonReq = (method: string) =>
  new Request(`http://localhost/api/v1/projects/${PROJECT_ID}`, {
    method,
    body: JSON.stringify({ linkId: 'link-1' }),
    headers: { 'content-type': 'application/json' },
  })

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(resolveProjectStore).mockResolvedValue({
    store: STORES[PROJECT_STORE] as never,
    status: 'ok',
    mountPointId: PROJECT_STORE,
    storeName: 'The Estate Files',
    projectName: 'The Estate',
  })
  jest.mocked(projectStoreRefusal).mockReturnValue(null)
  jest.mocked(getProjectDocumentStoreToRead).mockResolvedValue(null)
  jest.mocked(getUserUploadsStore).mockResolvedValue({ mountPointId: UPLOADS })
  jest.mocked(requireUserUploadsStore).mockResolvedValue({ mountPointId: UPLOADS })
  jest.mocked(classifyMountOrThrow).mockImplementation(async (id: string) => {
    if (id === OTHER_PROJECT_STORE) return storeOwner({ scope: 'project', ownerId: 'project-2', ownerName: 'The Folly', archived: false })
    if (id === 'mp-vault') return storeOwner({ scope: 'character', ownerId: 'char-1', ownerName: 'Wilhelmina', archived: false })
    return null
  })
  jest.mocked(moveFile).mockResolvedValue({
    strategy: 'db-link',
    sourceMountPointId: '',
    destMountPointId: '',
    sourcePath: PATH,
    destPath: PATH,
    sourceSha256: 'sha',
    destSha256: 'sha',
    converted: false,
    sizeBytes: 3,
  })
})

describe('add-file', () => {
  it('moves a file from Quilltap Uploads into the project store at the same path', async () => {
    const ctx = makeCtx(UPLOADS)
    const res = await handleAddFile(jsonReq('POST'), PROJECT_ID, ctx as never)
    expect(res.status).toBe(200)
    expect(moveFile).toHaveBeenCalledWith({
      sourceMountPointId: UPLOADS,
      sourcePath: PATH,
      destMountPointId: PROJECT_STORE,
      destPath: PATH,
    })
    // Adding files nothing by subject: the store holds it.
    expect(ctx.repos.docMountFileLinks.removeSubjects).not.toHaveBeenCalled()
  })

  it("moves a file out of another project's own store", async () => {
    const ctx = makeCtx(OTHER_PROJECT_STORE)
    expect((await handleAddFile(jsonReq('POST'), PROJECT_ID, ctx as never)).status).toBe(200)
    expect(moveFile).toHaveBeenCalledWith(expect.objectContaining({ sourceMountPointId: OTHER_PROJECT_STORE, destMountPointId: PROJECT_STORE }))
  })

  it('moves into the store an upload would go to when the project names none', async () => {
    jest.mocked(resolveProjectStore).mockResolvedValue({ store: null, status: 'unset', mountPointId: null, storeName: null, projectName: 'The Estate' })
    jest.mocked(getProjectDocumentStoreToRead).mockResolvedValue({ mountPointId: PROJECT_STORE, mountPointName: 'The Estate Files' })
    const ctx = makeCtx(UPLOADS)
    expect((await handleAddFile(jsonReq('POST'), PROJECT_ID, ctx as never)).status).toBe(200)
    expect(moveFile).toHaveBeenCalledWith(expect.objectContaining({ destMountPointId: PROJECT_STORE }))
  })

  it('succeeds with nothing moved for a file already in the project store', async () => {
    const ctx = makeCtx(PROJECT_STORE)
    expect((await handleAddFile(jsonReq('POST'), PROJECT_ID, ctx as never)).status).toBe(200)
    expect(moveFile).not.toHaveBeenCalled()
  })

  it.each([
    ['a character vault', 'mp-vault', "Wilhelmina's character vault"],
    ['Lantern Backgrounds', 'mp-lantern', 'Lantern Backgrounds'],
  ])('refuses a file in %s with a 400 that says why', async (_label, store, named) => {
    const ctx = makeCtx(store)
    const res = await handleAddFile(jsonReq('POST'), PROJECT_ID, ctx as never)
    expect(res.status).toBe(400)
    const { error } = await res.json()
    expect(error).toContain(named)
    expect(error).toContain('pull it out from under its owner')
    expect(moveFile).not.toHaveBeenCalled()
  })

  it('refuses Quilltap General and a group store', async () => {
    jest.mocked(classifyMountOrThrow).mockResolvedValueOnce(storeOwner({ scope: 'general', ownerId: null, ownerName: 'Quilltap General', archived: false }))
    let res = await handleAddFile(jsonReq('POST'), PROJECT_ID, makeCtx('mp-general') as never)
    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain('Quilltap General')
    jest.mocked(classifyMountOrThrow).mockResolvedValueOnce(storeOwner({ scope: 'group', ownerId: 'g-1', ownerName: 'The Drones', archived: false }))
    res = await handleAddFile(jsonReq('POST'), PROJECT_ID, makeCtx('mp-group') as never)
    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain('The Drones')
    expect(moveFile).not.toHaveBeenCalled()
  })

  it('refuses a move through a folder-backed store, which would mint a new id', async () => {
    jest.mocked(resolveProjectStore).mockResolvedValue({
      store: STORES['mp-folder'] as never, status: 'ok', mountPointId: 'mp-folder', storeName: 'Notes Folder', projectName: 'The Estate',
    })
    const res = await handleAddFile(jsonReq('POST'), PROJECT_ID, makeCtx(UPLOADS) as never)
    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain('Notes Folder')
    expect(moveFile).not.toHaveBeenCalled()
  })

  it('says that Quilltap Uploads is a folder when an earlier version left it in one (L342)', async () => {
    // What the lookup answers for a store in a folder.
    jest.mocked(getUserUploadsStore).mockResolvedValue(null)
    const ctx = makeCtx(UPLOADS)
    ctx.repos.docMountPoints.findById.mockImplementation(async (id: string) =>
      (id === UPLOADS ? { ...STORES[UPLOADS], mountType: 'filesystem' } : STORES[id] ?? null))
    const res = await handleAddFile(jsonReq('POST'), PROJECT_ID, ctx as never)
    expect(res.status).toBe(400)
    const { error } = await res.json()
    expect(error).toContain('"Quilltap Uploads" is a folder on disk')
    expect(error).not.toContain('neither Quilltap Uploads')
    expect(moveFile).not.toHaveBeenCalled()
  })

  it('answers 400 when the project has no store of its own', async () => {
    jest.mocked(resolveProjectStore).mockResolvedValue({ store: null, status: 'missing', mountPointId: 'mp-gone', storeName: null, projectName: 'The Estate' })
    jest.mocked(projectStoreRefusal).mockReturnValue('The project\'s document store (id mp-gone) could not be found')
    const res = await handleAddFile(jsonReq('POST'), PROJECT_ID, makeCtx(UPLOADS) as never)
    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain('mp-gone')
  })

  it.each([
    ['the move door', () => new FileOpError(`Destination already exists: ${PATH}. Move will not overwrite.`, 'DEST_EXISTS')],
    ['the database store', () => new (DatabaseStoreError as unknown as new (m: string, c: string) => Error)(`Target already exists: ${PATH}`, 'CONFLICT')],
  ])('answers 409 with the path when %s finds the path taken', async (_label, makeError) => {
    jest.mocked(moveFile).mockRejectedValue(makeError())
    const ctx = makeCtx(UPLOADS)
    const res = await handleAddFile(jsonReq('POST'), PROJECT_ID, ctx as never)
    expect(res.status).toBe(409)
    const body = await res.json()
    expect(body).toMatchObject({ code: 'DEST_EXISTS', path: PATH })
    expect(body.error).toContain(PATH)
  })
})

describe('remove-file', () => {
  it('moves a file in the project store out to Quilltap Uploads at the same path, and unfiles it', async () => {
    const ctx = makeCtx(PROJECT_STORE)
    const res = await handleRemoveFile(jsonReq('DELETE'), PROJECT_ID, ctx as never)
    expect(res.status).toBe(200)
    expect(moveFile).toHaveBeenCalledWith({
      sourceMountPointId: PROJECT_STORE,
      sourcePath: PATH,
      destMountPointId: UPLOADS,
      destPath: PATH,
    })
    expect(ctx.repos.docMountFileLinks.removeSubjects).toHaveBeenCalledWith('link-1', [PROJECT_ID])
  })

  it('moves nothing for a file not in the project store; only this project\'s subject goes', async () => {
    const ctx = makeCtx(OTHER_PROJECT_STORE)
    expect((await handleRemoveFile(jsonReq('DELETE'), PROJECT_ID, ctx as never)).status).toBe(200)
    expect(moveFile).not.toHaveBeenCalled()
    expect(ctx.repos.docMountFileLinks.removeSubjects).toHaveBeenCalledWith('link-1', [PROJECT_ID])
  })

  it.each([
    ['a 409 and the reason when Uploads is in a folder (L342)', new FileOpError('The document store "Quilltap Uploads" is in a folder.', 'CONFLICT'), 409, /is in a folder/],
    ['a 500 when Uploads could not be read', new Error('disk I/O error'), 500, /not available/],
  ])('answers %s, and leaves the file filed', async (_what, thrown, status, error) => {
    // The lookup answers null for both; only the writer's door says which.
    jest.mocked(getUserUploadsStore).mockResolvedValue(null)
    jest.mocked(requireUserUploadsStore).mockRejectedValue(thrown)
    const ctx = makeCtx(PROJECT_STORE)
    const res = await handleRemoveFile(jsonReq('DELETE'), PROJECT_ID, ctx as never)
    expect({ status: res.status, error: (await res.json()).error }).toEqual({ status, error: expect.stringMatching(error) })
    expect(moveFile).not.toHaveBeenCalled()
    expect(ctx.repos.docMountFileLinks.removeSubjects).not.toHaveBeenCalled()
  })

  it('answers 409 with the path when Uploads already holds that path', async () => {
    jest.mocked(moveFile).mockRejectedValue(new FileOpError(`Destination already exists: ${PATH}. Move will not overwrite.`, 'DEST_EXISTS'))
    const ctx = makeCtx(PROJECT_STORE)
    const res = await handleRemoveFile(jsonReq('DELETE'), PROJECT_ID, ctx as never)
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ code: 'DEST_EXISTS', path: PATH })
    // A refused move leaves the file filed as it was.
    expect(ctx.repos.docMountFileLinks.removeSubjects).not.toHaveBeenCalled()
  })
})
