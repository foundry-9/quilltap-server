/**
 * `?action=disguise`: each operation reaches its own function with what it was
 * sent, a refusal keeps its status and code, and a request that lacks what its
 * operation needs changes nothing. The ledger read resolves each portrait once.
 */

import * as wear from '@/lib/disguises/wear'
import { resolveStoredFileImage } from '@/lib/files/stored-file-ref'
import { handleDisguise, handleGetDisguiseLedger } from '@/server/routes/v1/chats/[id]/actions/disguise'

jest.mock('@/lib/disguises/wear', () => ({
  WearRefusal: jest.requireActual('@/lib/disguises/wear-room').WearRefusal,
  putOnDisguise: jest.fn(), changeDisguise: jest.fn(), takeOffDisguise: jest.fn(), refreshDisguise: jest.fn(), setDisguiseAudience: jest.fn(),
}))
jest.mock('@/lib/files/stored-file-ref', () => ({ resolveStoredFileImage: jest.fn() }))

const door = jest.mocked(wear)
const OPS = [door.putOnDisguise, door.changeDisguise, door.takeOffDisguise, door.refreshDisguise, door.setDisguiseAudience]
const repos = { chats: { findById: jest.fn() }, disguiseTimeline: { findByChatId: jest.fn() } }
const ctx = { user: { id: 'u1' }, repos } as never
const send = (body: unknown) =>
  handleDisguise(new Request('http://localhost/api/v1/chats/chat-1?action=disguise', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }), 'chat-1', ctx)

beforeEach(() => {
  jest.resetAllMocks()
  for (const op of OPS) (op as unknown as jest.Mock).mockResolvedValue({ done: true })
})

it.each([
  ['take-off', { changeBack: true }, door.takeOffDisguise],
  ['refresh', {}, door.refreshDisguise],
] as const)('%s reaches its own function alone', async (op, extra, called) => {
  expect(await (await send({ participantId: 'seat-1', op, ...extra })).json()).toEqual({ data: { done: true } })
  expect(called).toHaveBeenCalledWith(expect.objectContaining({ userId: 'u1', chatId: 'chat-1', participantId: 'seat-1', ...extra }))
  for (const other of OPS) if (other !== called) expect(other).not.toHaveBeenCalled()
})

it.each([
  ['no disguise to put on', { participantId: 'seat-1', op: 'put-on' }],
  ['no disguise to change to', { participantId: 'seat-1', op: 'change' }],
  ['nobody named to be let in', { participantId: 'seat-1', op: 'set-audience' }],
  ['an unknown operation', { participantId: 'seat-1', op: 'burn' }],
  ['a body that is not an object', 'null'],
])('refuses %s', async (_case, body) => {
  expect((await send(body)).status).toBe(400)
  for (const op of OPS) expect(op).not.toHaveBeenCalled()
})

it('answers a refusal with its own status and code, and any other failure as a 500', async () => {
  door.takeOffDisguise.mockRejectedValueOnce(new wear.WearRefusal('NOT_DISGUISED', 'No mask is worn.', 409, { seat: 'seat-1' }))
  const refused = await send({ participantId: 'seat-1', op: 'take-off' })
  expect(refused.status).toBe(409)
  expect(await refused.json()).toMatchObject({ error: 'No mask is worn.', code: 'NOT_DISGUISED' })
  door.takeOffDisguise.mockRejectedValueOnce(new Error('disk'))
  expect((await send({ participantId: 'seat-1', op: 'take-off' })).status).toBe(500)
})

it('reads the ledger with each portrait once, and null for one that cannot be resolved', async () => {
  repos.chats.findById.mockResolvedValue({ id: 'chat-1' })
  const rows = ['p-1', 'p-1', 'p-2', null].map((portraitImageId, i) => ({ id: `row-${i}`, snapshot: { portraitImageId } }))
  repos.disguiseTimeline.findByChatId.mockResolvedValue(rows)
  jest.mocked(resolveStoredFileImage).mockImplementation((async (id: string) => {
    if (id === 'p-2') throw new Error('gone')
    return { url: `/pictures/${id}` }
  }) as never)
  expect(await (await handleGetDisguiseLedger('chat-1', ctx)).json()).toEqual({ data: { rows, portraitUrls: { 'p-1': '/pictures/p-1', 'p-2': null } } })
  expect(resolveStoredFileImage).toHaveBeenCalledTimes(2)
})
