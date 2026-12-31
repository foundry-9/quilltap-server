/**
 * `deleteCharacter` / `deletionSummary` — the one client delete request and the
 * toast that says what went with it (the Aurora shelf and the character page).
 */

import { deleteCharacter, deletionSummary } from '@/lib/characters/delete-character'

const mockFetch = global.fetch as jest.Mock

beforeEach(() => {
  mockFetch.mockReset()
})

describe('deleteCharacter', () => {
  it('sends the cascade choices as query flags', async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({ deletedChats: 2 }) })
    const result = await deleteCharacter('c1', { cascadeChats: true, cascadeImages: false }, 'nope')
    expect(mockFetch).toHaveBeenCalledWith('/api/v1/characters/c1?cascadeChats=true', { method: 'DELETE' })
    expect(result).toEqual({ deletedChats: 2 })
  })

  it('sends no query string when nothing cascades', async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({}) })
    await deleteCharacter('c1', { cascadeChats: false, cascadeImages: false }, 'nope')
    expect(mockFetch).toHaveBeenCalledWith('/api/v1/characters/c1', { method: 'DELETE' })
  })

  it('throws the caller’s message on a failed answer', async () => {
    mockFetch.mockResolvedValue({ ok: false, json: async () => ({ error: 'x' }) })
    await expect(deleteCharacter('c1', { cascadeChats: true, cascadeImages: true }, 'Could not delete')).rejects.toThrow(
      'Could not delete',
    )
  })

  it('says why the server refused (409), and falls back to the caller’s message', async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ error: 'Nothing has been deleted: the list is damaged.' }) })
    await expect(deleteCharacter('c1', { cascadeChats: true, cascadeImages: true }, 'Could not delete')).rejects.toThrow(
      'Nothing has been deleted: the list is damaged.',
    )
    mockFetch.mockResolvedValueOnce({ ok: false, status: 409, json: async () => { throw new Error('bad json') } })
    await expect(deleteCharacter('c1', { cascadeChats: true, cascadeImages: true }, 'Could not delete')).rejects.toThrow('Could not delete')
  })

  it('reads an unparseable success body as nothing else removed', async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => { throw new Error('bad json') } })
    await expect(deleteCharacter('c1', { cascadeChats: false, cascadeImages: false }, 'nope')).resolves.toEqual({})
  })
})

describe('deletionSummary', () => {
  it('names the character and only the counts above zero, singular and plural', () => {
    expect(deletionSummary({}, 'Gatsby')).toBe('Gatsby deleted')
    expect(deletionSummary({ deletedChats: 1, deletedImages: 0, deletedMemories: 3 }, 'Gatsby')).toBe(
      'Gatsby deleted. 1 chat deleted. 3 memories deleted',
    )
    expect(deletionSummary({ deletedChats: 2, deletedImages: 1, deletedMemories: 1 }, 'Character')).toBe(
      'Character deleted. 2 chats deleted. 1 image deleted. 1 memory deleted',
    )
  })
  it('names the images that were to go and were kept', () => {
    expect(deletionSummary({ deletedImages: 2, keptImages: 1, imagesUnchecked: null }, 'Gatsby')).toBe(
      'Gatsby deleted. 2 images deleted. 1 image kept, being wanted elsewhere or unwilling to go',
    )
    expect(deletionSummary({ deletedImages: 0, keptImages: 3, imagesUnchecked: 'Quilltap could not read what else uses them' }, 'Gatsby')).toBe(
      'Gatsby deleted. 3 images kept, for it could not be told who else has need of them: Quilltap could not read what else uses them',
    )
  })
})
