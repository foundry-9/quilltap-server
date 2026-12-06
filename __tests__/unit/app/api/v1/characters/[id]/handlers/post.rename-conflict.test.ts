/**
 * 4.16 bug hunt (character Rename/Replace through the shared doors): a rename
 * that arrives while the Library's global Search & Replace is running is
 * refused by the service with `ReplaceInProgressError`. The route must answer
 * that with 409 and the refusal's own message, not a generic 500.
 */

import { NextRequest } from 'next/server'
import { handlePost } from '@/app/api/v1/characters/[id]/handlers/post'
import { runCharacterRename } from '@/lib/services/character-rename.service'
import { ReplaceInProgressError } from '@/lib/search-replace/run-lock'

jest.mock('@/lib/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() },
}))

jest.mock('@/lib/services/character-rename.service', () => ({
  runCharacterRename: jest.fn(),
}))

const CHAR_ID = '00000000-0000-4000-8000-000000000001'

function renameReq(body: Record<string, unknown>) {
  return new NextRequest(`http://localhost/api/v1/characters/${CHAR_ID}?action=rename`, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  })
}

const BODY = { primaryRename: { oldValue: 'Lorian', newValue: 'Lorien' }, additionalReplacements: [], dryRun: false }

describe('POST /api/v1/characters/[id]?action=rename', () => {
  let ctx: any

  beforeEach(() => {
    jest.clearAllMocks()
    const character = { id: CHAR_ID, name: 'Lorian', archivedAt: null }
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

  it("answers 409 with the refusal's message while the Library's Search & Replace runs", async () => {
    jest.mocked(runCharacterRename).mockRejectedValue(new ReplaceInProgressError())

    const res = await handlePost(renameReq(BODY), ctx as never, CHAR_ID)

    expect(res.status).toBe(409)
    const body = await res.json()
    expect(JSON.stringify(body)).toContain('A search and replace is already running')
  })

  it('still answers 500 for any other failure', async () => {
    jest.mocked(runCharacterRename).mockRejectedValue(new Error('disk on fire'))

    const res = await handlePost(renameReq(BODY), ctx as never, CHAR_ID)

    expect(res.status).toBe(500)
  })

  it('passes a successful result through, errors[] included', async () => {
    const result = { dryRun: false, replacements: [], summary: { total: 2 }, errors: ['One memory could not be embedded.'] }
    jest.mocked(runCharacterRename).mockResolvedValue(result as never)

    const res = await handlePost(renameReq(BODY), ctx as never, CHAR_ID)

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(result)
  })
})
