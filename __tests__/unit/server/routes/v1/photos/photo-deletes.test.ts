/**
 * Removing a photo from the user's gallery and from a character's album,
 * through the real middleware: one in use is refused with what uses it unless
 * the request says to let go of those uses, and an unknown action deletes nothing.
 */

import { DELETE as deleteFromGallery } from '@/server/routes/v1/photos/[id]/route'
import { DELETE as deleteFromAlbum } from '@/server/routes/v1/characters/[id]/photos/[linkId]/route'
import { getServerSession } from '@/lib/auth/session'
import { DatabaseStoreError } from '@/lib/mount-index/database-store'
import { removeFromCharacterGallery } from '@/lib/photos/character-gallery-service'
import { removeFromUserGallery } from '@/lib/photos/user-gallery-service'
import { getRepositories, getRepositoriesSafe } from '@/lib/repositories/factory'

jest.mock('@/lib/photos/user-gallery-service', () => ({ getUserGalleryEntry: jest.fn(), removeFromUserGallery: jest.fn() }))
jest.mock('@/lib/photos/character-gallery-service', () => ({ removeFromCharacterGallery: jest.fn() }))

const request = (path: string) => new Request(`http://localhost/api/v1/${path}`, { method: 'DELETE' })

const ROUTES = [
  {
    name: 'the gallery',
    service: removeFromUserGallery as unknown as jest.Mock,
    target: { linkId: 'photo-1' },
    call: (query = '') => deleteFromGallery(request(`photos/photo-1${query}`), { params: Promise.resolve({ id: 'photo-1' }) }),
  },
  {
    name: 'a character’s album',
    service: removeFromCharacterGallery as unknown as jest.Mock,
    target: { characterId: 'char-1', linkId: 'photo-1' },
    call: (query = '') =>
      deleteFromAlbum(request(`characters/char-1/photos/photo-1${query}`), { params: Promise.resolve({ id: 'char-1', linkId: 'photo-1' }) }),
  },
]

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(getServerSession).mockResolvedValue({ user: { id: 'u1' } } as never)
  const repos = { users: { findById: async () => ({ id: 'u1' }) } } as never
  jest.mocked(getRepositories).mockReturnValue(repos)
  jest.mocked(getRepositoriesSafe).mockResolvedValue(repos)
})

describe.each(ROUTES)('$name', ({ service, target, call }) => {
  it('refuses a photo in use, naming its uses, until told to let go of them', async () => {
    const uses = { characters: [{ id: 'char-2', name: 'Wilhelmina', usage: 'default' }], messages: [] }
    service.mockResolvedValueOnce({ deleted: false, inUse: uses })
    const refused = await call()
    expect(refused.status).toBe(400)
    expect((await refused.json()).details).toEqual({ code: 'FILE_HAS_ASSOCIATIONS', associations: uses })
    expect(service).toHaveBeenLastCalledWith(expect.objectContaining({ ...target, dissociate: false }))

    service.mockResolvedValueOnce({ deleted: true, fileGC: true })
    const done = await call('?dissociate=true')
    expect(await done.json()).toEqual({ deleted: true, fileGC: true })
    expect(service).toHaveBeenLastCalledWith(expect.objectContaining({ ...target, dissociate: true }))
  })

  it('says 404 for a photo that is not there, and 409 when its store refuses', async () => {
    service.mockResolvedValueOnce({ deleted: false })
    expect((await call()).status).toBe(404)
    service.mockRejectedValueOnce(new DatabaseStoreError('The store is being converted', 'CONFLICT'))
    expect((await call()).status).toBe(409)
  })

  it('deletes nothing for an action it does not know', async () => {
    expect((await call('?action=hide')).status).toBe(400)
    expect(service).not.toHaveBeenCalled()
  })
})
