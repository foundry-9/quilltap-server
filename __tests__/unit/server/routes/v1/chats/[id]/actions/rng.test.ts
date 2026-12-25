/**
 * The tool palette's dice: a preview is answered and never written, a real
 * roll is one TOOL line in the chat, and a bad request rolls nothing.
 */

import { handleRng } from '@/server/routes/v1/chats/[id]/actions/rng'

const addMessage = jest.fn(async (_chatId: string, message: { role: string; content: string }) => message)
const ctx = { user: { id: 'u1' }, repos: { chats: { addMessage } } } as never
const roll = (body: object) => handleRng(new Request('http://localhost/api/v1/chats/chat-1?action=rng', { method: 'POST', body: JSON.stringify(body) }), 'chat-1', ctx)

beforeEach(() => addMessage.mockClear())

it('previews without a line in the chat', async () => {
  const { preview, result } = await (await roll({ type: 6, rolls: 3, preview: true })).json()
  expect(preview).toBe(true)
  expect(result.results).toHaveLength(3)
  expect(result.sum).toBe(result.results.reduce((a: number, b: number) => a + b, 0))
  expect(result).toMatchObject({ requestPrompt: 'Roll 3d6', summary: `3d6: ${result.sum}`, arguments: { type: 6, rolls: 3 } })
  expect(addMessage).not.toHaveBeenCalled()
})

it('writes a real roll as one tool line that says what was asked and what came', async () => {
  const { result } = await (await roll({ type: 'flip_coin' })).json()
  expect(['heads', 'tails']).toContain(String(result.results[0]).toLowerCase())
  expect(addMessage).toHaveBeenCalledTimes(1)
  const [chatId, line] = addMessage.mock.calls[0]
  expect(chatId).toBe('chat-1')
  expect(line.role).toBe('TOOL')
  expect(JSON.parse(line.content)).toEqual({
    tool: 'rng', initiatedBy: 'user', success: true, result: result.formattedText, prompt: 'Flip a coin', arguments: { type: 'flip_coin', rolls: 1 },
  })
})

it('refuses a die of one side', async () => {
  await expect(roll({ type: 1 })).rejects.toThrow()
  expect(addMessage).not.toHaveBeenCalled()
})
