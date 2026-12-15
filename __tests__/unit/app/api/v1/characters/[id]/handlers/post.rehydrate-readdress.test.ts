/**
 * Refactor 4.17 Phase 5: a rehydrate re-addresses the character's vault item
 * pictures. The boot step left an archived character's vault alone, so its
 * items may still hold a retired `files.id`; once the character is live again
 * the route runs them through the aliases. A failure there is a warning on the
 * rehydrate's answer, never a failed rehydrate.
 */

import { NextRequest } from 'next/server'
import { handlePost } from '@/app/api/v1/characters/[id]/handlers/post'
import { rehydrateCharacter } from '@/lib/characters/archive-service'
import { readdressRehydratedVault } from '@/lib/startup/settle-legacy-file-references'

jest.mock('@/lib/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() },
}))
jest.mock('@/lib/characters/archive-service', () => ({
  ...jest.requireActual('@/lib/characters/archive-service'),
  rehydrateCharacter: jest.fn(),
}))
jest.mock('@/lib/startup/settle-legacy-file-references', () => ({
  readdressRehydratedVault: jest.fn(),
}))

const CHAR_ID = '00000000-0000-4000-8000-000000000002'

const rehydrateReq = () =>
  new NextRequest(`http://localhost/api/v1/characters/${CHAR_ID}?action=rehydrate`, { method: 'POST' })

describe('POST /api/v1/characters/[id]?action=rehydrate', () => {
  let ctx: any

  beforeEach(() => {
    jest.clearAllMocks()
    const character = { id: CHAR_ID, name: 'Wilhelmina Quarrier', archivedAt: '2026-11-01T00:00:00.000Z' }
    ctx = {
      user: { id: 'user-1' },
      repos: { characters: { findByIdRaw: jest.fn(async () => character), findById: jest.fn(async () => character) } },
    }
    jest.mocked(rehydrateCharacter).mockResolvedValue({
      rehydrated: true,
      archived: false,
      archiveBundleFileId: 'bundle-1',
      warnings: [],
    })
  })

  it("re-addresses the character's vault item pictures once it is live", async () => {
    jest.mocked(readdressRehydratedVault).mockResolvedValue({ itemsUpdated: 2, warning: null })

    const res = await handlePost(rehydrateReq(), ctx as never, CHAR_ID)

    expect(res.status).toBe(200)
    expect(readdressRehydratedVault).toHaveBeenCalledWith(CHAR_ID, ctx.repos, { archiveBundleFileId: 'bundle-1' })
    expect(jest.mocked(rehydrateCharacter).mock.invocationCallOrder[0])
      .toBeLessThan(jest.mocked(readdressRehydratedVault).mock.invocationCallOrder[0])
    expect((await res.json()).warnings).toEqual([])
  })

  it('reports a failed re-address as a warning and still answers the rehydrate', async () => {
    jest.mocked(readdressRehydratedVault).mockResolvedValue({ itemsUpdated: 0, warning: 'pictures could not be re-addressed' })

    const res = await handlePost(rehydrateReq(), ctx as never, CHAR_ID)

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.rehydrated).toBe(true)
    expect(body.warnings).toEqual(['pictures could not be re-addressed'])
  })
})
