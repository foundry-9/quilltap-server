/**
 * The album save's bridge from the job child to the parent (#1072): what
 * crosses the channel, and that a refusal is the same error on both sides.
 */
jest.mock('@/lib/background-jobs/child/host-rpc-client', () => ({ callHost: jest.fn() }))
jest.mock('@/lib/database/repositories', () => ({
  getRepositories: () => ({ docMountFileLinks: { deleteWithGC: jest.fn() } }),
}))
jest.mock('@/lib/photos/save-image-to-album', () => ({
  ...jest.requireActual('@/lib/photos/save-image-to-album'),
  saveImageToAlbum: jest.fn(),
}))

import { callHost } from '@/lib/background-jobs/child/host-rpc-client'
import { saveImageToAlbum, SaveImageToAlbumError } from '@/lib/photos/save-image-to-album'
import { getChildRepositoriesProxy, runWithJobScope } from '@/lib/background-jobs/child/child-repositories-proxy'
import { FileOpError } from '@/lib/mount-index/file-op-error'
import { saveImageToAlbumInParent, saveImageToAlbumOnHost } from '@/lib/background-jobs/album-save-bridge'

const input = {
  mountPointId: 'mp-1', fileId: 'link-1', idFromText: true, caption: 'Kettle', tags: ['brass'], chatId: 'chat-1',
  attribution: { name: 'Olive', id: 'c1', role: 'character' as const },
}
const saved = {
  mountPointName: 'Album', relativePath: 'photos/kettle.webp', linkId: 'real-link',
  keptAt: '2026-03-04T05:06:07.008Z', fileId: 'link-1', sha256: 'a'.repeat(64),
}
const existing = { existingRelativePath: 'photos/old.webp', existingCreatedAt: '2026-03-01T00:00:00.000Z' }
const refusal = { code: 'ALREADY_SAVED' as const, message: 'Image already saved to Album', ...existing }

beforeEach(() => {
  jest.clearAllMocks()
})

describe('saveImageToAlbumInParent', () => {
  afterEach(() => {
    delete process.env.QUILLTAP_JOB_CHILD
  })

  it('saves directly in the parent', async () => {
    jest.mocked(saveImageToAlbum).mockResolvedValueOnce(saved)
    await expect(saveImageToAlbumInParent(input)).resolves.toEqual(saved)
    expect(callHost).not.toHaveBeenCalled()
  })

  describe('in the job child', () => {
    beforeEach(() => {
      process.env.QUILLTAP_JOB_CHILD = '1'
    })
    afterEach(() => {
      expect(saveImageToAlbum).not.toHaveBeenCalled()
    })

    it('asks the parent and returns the link it answered', async () => {
      jest.mocked(callHost).mockResolvedValueOnce({ ok: true, saved })
      await expect(saveImageToAlbumInParent(input)).resolves.toEqual(saved)
      expect(callHost).toHaveBeenCalledWith('saveImageToAlbum', input)
    })

    it('names the links this job has already deleted (#1100)', async () => {
      jest.mocked(callHost).mockResolvedValue({ ok: true, saved })
      await runWithJobScope('job-1', async () => {
        await saveImageToAlbumInParent(input)
        await getChildRepositoriesProxy().docMountFileLinks.deleteWithGC('old-link')
        await saveImageToAlbumInParent(input)
      })
      expect(jest.mocked(callHost).mock.calls).toEqual([
        ['saveImageToAlbum', input],
        ['saveImageToAlbum', { ...input, leavingLinkIds: ['old-link'] }],
      ])
    })

    it('throws the refusal the parent answered, with its code and existing copy', async () => {
      jest.mocked(callHost).mockResolvedValueOnce({ ok: false, ...refusal })
      const err = await saveImageToAlbumInParent(input).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(SaveImageToAlbumError)
      expect(err).toMatchObject(refusal)
    })

    it("throws the store's refusal as the FileOpError it was, which the doc tools tell the model (L171)", async () => {
      jest.mocked(saveImageToAlbum).mockRejectedValueOnce(new FileOpError('The store is disabled.', 'CONFLICT'))
      const answer = await saveImageToAlbumOnHost(input)
      jest.mocked(saveImageToAlbum).mockClear()
      // As it crosses the channel.
      jest.mocked(callHost).mockResolvedValueOnce(structuredClone(answer))
      const err = await saveImageToAlbumInParent(input).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(FileOpError)
      expect(err).toMatchObject({ code: 'CONFLICT', message: 'The store is disabled.' })
    })

    it('passes on a call that failed', async () => {
      jest.mocked(callHost).mockRejectedValueOnce(new Error('disk full'))
      await expect(saveImageToAlbumInParent(input)).rejects.toThrow('disk full')
    })
  })
})

describe('saveImageToAlbumOnHost', () => {
  it('answers an expected refusal as data', async () => {
    jest.mocked(saveImageToAlbum).mockRejectedValueOnce(new SaveImageToAlbumError(refusal.code, refusal.message, existing))
    await expect(saveImageToAlbumOnHost(input)).resolves.toEqual({ ok: false, ...refusal })
  })

  it('throws anything else', async () => {
    jest.mocked(saveImageToAlbum).mockRejectedValueOnce(new Error('disk full'))
    await expect(saveImageToAlbumOnHost(input)).rejects.toThrow('disk full')
  })
})
