/**
 * Refactor 4.17, Phase 3 — POST /api/v1/characters/[id]/photos with an id
 * from either field resolves through the stored-file door and saves the link;
 * a legacy `files` row no document store holds (bytes under a `files/` key) is
 * still copied in from the row's bytes, as before 4.17, until Phase 4's boot
 * step files it into a store.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})

const repos = { marker: 'repos' }

jest.mock('@/lib/api/middleware', () => ({
  createContextParamsHandler:
    (handler: (req: any, ctx: any, params: any) => Promise<any>) =>
    async (req: any, params: any) =>
      handler(req, { user: { id: 'user-1' }, repos }, params),
}))
jest.mock('@/lib/files/stored-file-ref', () => ({
  resolveStoredFile: jest.fn(async () => null),
  findUnstoredLegacyRow: jest.fn(async () => null),
}))
jest.mock('@/lib/photos/character-gallery-service', () => ({
  listCharacterGallery: jest.fn(),
  saveToCharacterGallery: jest.fn(),
  saveFileToCharacterGallery: jest.fn(async () => ({ linkId: 'album-from-row' })),
  saveLinkToCharacterGallery: jest.fn(async () => ({ linkId: 'album-from-link' })),
}))

import { POST } from '@/app/api/v1/characters/[id]/photos/route'
import { findUnstoredLegacyRow, resolveStoredFile } from '@/lib/files/stored-file-ref'
import { saveFileToCharacterGallery, saveLinkToCharacterGallery } from '@/lib/photos/character-gallery-service'

function jsonReq(body: unknown) {
  return {
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => body,
  } as never
}

beforeEach(() => {
  jest.clearAllMocks()
})

describe('POST /api/v1/characters/[id]/photos by id', () => {
  it('saves the link a files.id resolves to', async () => {
    ;(resolveStoredFile as jest.Mock).mockResolvedValueOnce({ linkId: 'link-1', via: 'legacy-row', link: { id: 'link-1' } })

    const res = await POST(jsonReq({ fileId: 'file-1' }), { id: 'char-1' } as never)

    expect(res.status).toBe(201)
    expect(saveLinkToCharacterGallery).toHaveBeenCalledWith(expect.objectContaining({ sourceLinkId: 'link-1' }))
    expect(saveFileToCharacterGallery).not.toHaveBeenCalled()
  })

  it('copies a disk-keyed legacy row in from its own bytes', async () => {
    ;(findUnstoredLegacyRow as jest.Mock).mockResolvedValueOnce({ id: 'disk-1', storageKey: 'disk-1/a.png' })

    const res = await POST(jsonReq({ fileId: 'disk-1', caption: 'at the harbor' }), { id: 'char-1' } as never)

    expect(res.status).toBe(201)
    expect(saveFileToCharacterGallery).toHaveBeenCalledWith(
      expect.objectContaining({ characterId: 'char-1', fileId: 'disk-1', caption: 'at the harbor' }),
    )
    expect(saveLinkToCharacterGallery).not.toHaveBeenCalled()
  })

  it('refuses an id that names nothing', async () => {
    const res = await POST(jsonReq({ linkId: 'nope' }), { id: 'char-1' } as never)
    expect(res.status).toBe(400)
  })
})
