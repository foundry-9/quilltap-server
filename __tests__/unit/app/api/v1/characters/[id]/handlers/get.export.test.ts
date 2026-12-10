/**
 * #165: the SillyTavern export named its download with a hand-built
 * `filename="${character.name}.json"`. A name above U+00FF is not a ByteString,
 * so building the response threw and the catch answered 500; a `"` broke the
 * header. Both formats now go through `buildContentDisposition`.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals'

jest.mock('@/lib/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() },
}))

jest.mock('@/lib/sillytavern/character', () => ({
  exportSTCharacter: jest.fn(() => ({ spec: 'chara_card_v2' })),
  createSTCharacterPNG: jest.fn(async () => Buffer.from([0x89, 0x50, 0x4e, 0x47])),
}))

jest.mock('@/lib/files/stored-file-ref', () => ({
  resolveStoredFile: jest.fn(async () => null),
  readStoredFileBytes: jest.fn(async () => null),
  resolveStoredFileImage: jest.fn(async () => null),
  findUnstoredLegacyRow: jest.fn(async () => null),
  readUnstoredLegacyRowBytes: jest.fn(async () => null),
  storedFileUrl: (linkId: string) => `/api/v1/files/${linkId}`,
}))

const { handleGet } = require('@/app/api/v1/characters/[id]/handlers/get')

const NAME = 'Suparṇā "the Post"'

function exportReq(format: 'json' | 'png') {
  const url = `http://localhost/api/v1/characters/char-1?action=export&format=${format}`
  return { url, nextUrl: new URL(url) }
}

describe('GET /api/v1/characters/[id]?action=export — non-Latin-1 names (#165)', () => {
  let ctx: any

  beforeEach(() => {
    const character = { id: 'char-1', name: NAME, archivedAt: null, defaultImageId: null }
    ctx = {
      user: { id: 'user-1' },
      repos: {
        characters: {
          findByIdRaw: jest.fn(async () => character),
          findById: jest.fn(async () => character),
        },
      },
    }
  })

  for (const format of ['json', 'png'] as const) {
    it(`answers 200 with an RFC 5987 filename for ${format}`, async () => {
      const res = await handleGet(exportReq(format), ctx, 'char-1')

      expect(res.status).toBe(200)
      const header = res.headers.get('Content-Disposition') as string
      expect(header.startsWith(`attachment; filename="Supar__ \\"the Post\\".${format}"`)).toBe(true)
      expect(header).toContain(`filename*=UTF-8''${encodeURIComponent('Suparṇā')}`)
    })
  }
})

describe('GET /api/v1/characters/[id]?action=export&format=png — a disk-keyed legacy portrait', () => {
  it('embeds the portrait read from its row when no store holds it (until Phase 4)', async () => {
    const storedFileRef = jest.requireMock('@/lib/files/stored-file-ref') as Record<string, jest.Mock>
    const { createSTCharacterPNG } = jest.requireMock('@/lib/sillytavern/character') as Record<string, jest.Mock>
    const diskRow = { id: 'disk-img', category: 'IMAGE', storageKey: 'disk-img/portrait.png' }
    storedFileRef.findUnstoredLegacyRow.mockImplementationOnce(async () => diskRow)
    storedFileRef.readUnstoredLegacyRowBytes.mockImplementationOnce(async () => Buffer.from('portrait-bytes'))
    const character = { id: 'char-1', name: 'Ada', archivedAt: null, defaultImageId: 'disk-img' }
    const ctx = {
      user: { id: 'user-1' },
      repos: { characters: { findByIdRaw: jest.fn(async () => character), findById: jest.fn(async () => character) } },
    }

    const res = await handleGet(exportReq('png'), ctx, 'char-1')

    expect(res.status).toBe(200)
    expect(storedFileRef.readUnstoredLegacyRowBytes).toHaveBeenCalledWith(diskRow)
    expect((createSTCharacterPNG.mock.calls.at(-1) as unknown[])[1]).toEqual(Buffer.from('portrait-bytes'))
  })
})
