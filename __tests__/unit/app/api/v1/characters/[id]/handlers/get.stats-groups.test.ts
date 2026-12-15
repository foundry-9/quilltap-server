/**
 * The character stats read sends each group's description as the badge's
 * excerpt (at most 240 characters, cut at a word boundary), not in full: the
 * header badge's tooltip is its only reader.
 */

import { describe, it, expect, jest } from '@jest/globals'

jest.mock('@/lib/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() },
}))

jest.mock('@/lib/inventory/location', () => ({
  resolveInventoryLocation: jest.fn(async () => null),
}))

const { handleGet } = require('@/app/api/v1/characters/[id]/handlers/get')

function statsReq() {
  const url = 'http://localhost/api/v1/characters/char-1?action=stats'
  return { url, nextUrl: new URL(url) }
}

describe('GET /api/v1/characters/[id]?action=stats — groups', () => {
  it('sends a long group description as the 240-character excerpt', async () => {
    const description = 'An invented fellowship of clockmakers and aeronauts. '.repeat(10)
    const character = { id: 'char-1', name: 'Ada', archivedAt: null, characterDocumentMountPointId: null, scenarios: [] }
    const ctx = {
      user: { id: 'user-1' },
      repos: {
        characters: { findByIdRaw: jest.fn(async () => character), findById: jest.fn(async () => character) },
        memories: { countByCharacterId: jest.fn(async () => 0) },
        chats: { findByCharacterId: jest.fn(async () => []) },
        wardrobe: { findByCharacterId: jest.fn(async () => []) },
        docMountFileLinks: { findByMountPointId: jest.fn(async () => []) },
        docMountPoints: { findById: jest.fn(async () => null) },
        groupCharacterMembers: { findByCharacterId: jest.fn(async () => [{ groupId: 'g-1', characterId: 'char-1' }]) },
        groups: {
          findByIds: jest.fn(async () => [{ id: 'g-1', name: 'The Guild', description, color: '#336699', icon: '⚙️' }]),
        },
      },
    }

    const res = await handleGet(statsReq(), ctx, 'char-1')
    expect(res.status).toBe(200)
    const body = (await res.json()) as { groups: Array<{ id: string; description: string }> }

    const excerpt = body.groups[0].description
    expect(excerpt.length).toBeLessThanOrEqual(240)
    expect(excerpt.endsWith('…')).toBe(true)
    expect(description.startsWith(excerpt.slice(0, -1))).toBe(true)
    expect(body.groups[0]).toMatchObject({ id: 'g-1', color: '#336699', icon: '⚙️' })
  })
})
