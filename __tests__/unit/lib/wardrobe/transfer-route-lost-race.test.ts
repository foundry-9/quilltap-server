/**
 * 4.16 bug hunt (item-transfer lost race): a wardrobe move that lost to
 * another move of the same item is refused by the transfer kernel with
 * `ItemMovedElsewhereError`. The wardrobe's transfer route must answer 409
 * with the refusal's code and item ids, not the generic 500.
 */

import { handleWardrobeTransfer } from '@/lib/wardrobe/routes/transfer'
import { transferWardrobeItem } from '@/lib/wardrobe/transfers'
import { ItemMovedElsewhereError } from '@/lib/mount-index/item-refusals'

jest.mock('@/lib/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() },
}))

jest.mock('@/lib/wardrobe/transfers', () => {
  const actual = jest.requireActual('@/lib/wardrobe/transfers')
  return { ...actual, transferWardrobeItem: jest.fn() }
})

const ITEM_ID = '00000000-0000-4000-8000-000000000001'
const SRC = '00000000-0000-4000-8000-0000000000c1'
const DEST = '00000000-0000-4000-8000-0000000000c2'

function moveReq() {
  const body = { itemId: ITEM_ID, sourceCharacterId: SRC, destination: { scope: 'character', id: DEST } }
  return { json: async () => body } as never
}

const ctx = { user: { id: 'user-1' }, repos: {} } as never

describe('wardrobe transfer route: a move that lost a race', () => {
  it('answers 409 MOVED_ELSEWHERE with the item ids', async () => {
    jest.mocked(transferWardrobeItem).mockRejectedValue(new ItemMovedElsewhereError([ITEM_ID], 'wardrobe item'))

    const res = await handleWardrobeTransfer('move')(moveReq(), ctx)

    expect(jest.mocked(transferWardrobeItem)).toHaveBeenCalledTimes(1)
    expect(res.status).toBe(409)
    const body = await res.json()
    expect(body.details).toEqual({ code: 'MOVED_ELSEWHERE', itemIds: [ITEM_ID] })
    expect(body.error).toContain('wardrobe item was moved somewhere else')
  })
})
