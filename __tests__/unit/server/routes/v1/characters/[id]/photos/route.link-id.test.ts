/**
 * Refactor 4.17, Phase 5 — POST /api/v1/characters/[id]/photos by id takes a
 * stored file's `linkId` and nothing else. The link the id resolves to is
 * saved to the album; an id that names no link is a 400 naming the field, and
 * a body that still sends `fileId` is a 400 naming that field. No row is
 * copied in from its own bytes any more.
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
}))
jest.mock('@/lib/photos/character-gallery-service', () => ({
  listCharacterGallery: jest.fn(),
  saveToCharacterGallery: jest.fn(),
  saveLinkToCharacterGallery: jest.fn(async () => ({ linkId: 'album-from-link' })),
}))

import { POST } from '@/server/routes/v1/characters/[id]/photos/route'
import { resolveStoredFile } from '@/lib/files/stored-file-ref'
import { saveLinkToCharacterGallery } from '@/lib/photos/character-gallery-service'

function jsonReq(body: unknown) {
  return {
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => body,
  } as never
}

beforeEach(() => {
  jest.clearAllMocks()
})

describe('POST /api/v1/characters/[id]/photos by link id', () => {
  it('saves the link the id names', async () => {
    ;(resolveStoredFile as jest.Mock).mockResolvedValueOnce({ linkId: 'link-1', via: 'link', link: { id: 'link-1' } })

    const res = await POST(jsonReq({ linkId: 'link-1', caption: 'at the harbour' }), { id: 'char-1' } as never)

    expect(res.status).toBe(201)
    expect(saveLinkToCharacterGallery).toHaveBeenCalledWith(
      expect.objectContaining({ characterId: 'char-1', sourceLinkId: 'link-1', caption: 'at the harbour' }),
    )
  })

  it('refuses an id that names no link, naming the field', async () => {
    const res = await POST(jsonReq({ linkId: 'retired-file-1' }), { id: 'char-1' } as never)
    expect(res.status).toBe(400)
    await expect(res.json()).resolves.toMatchObject({ error: "linkId must be a stored file's link id; retired-file-1 is not one" })
    expect(saveLinkToCharacterGallery).not.toHaveBeenCalled()
  })

  it('refuses `fileId` with a 400 that names it', async () => {
    const res = await POST(jsonReq({ fileId: 'file-1' }), { id: 'char-1' } as never)
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toContain('fileId is no longer accepted: send linkId')
    expect(resolveStoredFile).not.toHaveBeenCalled()
  })
})
