/**
 * Backup and deletion see every owned row (#202): a character, project or
 * group whose store cannot be read comes back as its raw row and is named.
 * The LLM logs are in `every-llm-log.integration.test.ts`, on a real database.
 */

import { describe, it, expect, beforeEach } from '@jest/globals'

jest.mock('@/lib/logger', () => ({
  logger: { child: () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }) },
}))

const rawCharacters = jest.fn()
const hydratedCharacters = jest.fn()
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))

import { getRepositories } from '@/lib/repositories/factory'
import { plainRepositoryMocks } from '../../../helpers/plain-repository-mocks'
import { readOwnedCharacters, unreadableStoreWarning, unreadableRowsWarning } from '@/lib/backup/owned-rows'

describe('owned rows', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    ;(getRepositories as jest.Mock).mockReturnValue(
      plainRepositoryMocks(
        {
          characters: { findAllRaw: () => rawCharacters() },
        },
        { characters: { findAll: () => hydratedCharacters() } },
      ),
    )
  })

  it('carries a character whose store cannot be read as its raw row, and names it', async () => {
    rawCharacters.mockResolvedValue([
      { id: 'c-ok', userId: 'u' },
      { id: 'c-broken', userId: 'u' },
    ])
    hydratedCharacters.mockResolvedValue([{ id: 'c-ok', userId: 'u', name: 'Whole' }])

    const owned = await readOwnedCharacters()

    expect(owned.rows).toEqual([{ id: 'c-ok', userId: 'u', name: 'Whole' }, { id: 'c-broken', userId: 'u' }])
    expect(owned.unreadable).toEqual(['c-broken'])
    expect(unreadableStoreWarning('character', owned.unreadable)).toContain('c-broken')
    expect(unreadableStoreWarning('character', [])).toBeNull()
  })
})

describe('unreadableRowsWarning (#445)', () => {
  it('says nothing when every row was carried', () => {
    expect(unreadableRowsWarning('held letter', 0)).toBeNull()
  })

  it('names the rows a backup could not carry, and what a replace restore does to them', () => {
    expect(unreadableRowsWarning('disguise ledger row', 1)).toMatch(/^1 disguise ledger row did not validate .* remove it for good$/)
    expect(unreadableRowsWarning('held letter', 3)).toMatch(/^3 held letters did not validate and are not in this backup/)
  })
})
