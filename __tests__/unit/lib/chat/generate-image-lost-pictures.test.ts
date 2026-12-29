/** The tool executor passes on how many pictures of a `generate_image` batch were lost (L094). */

import { executeToolCallWithContext, type ToolExecutionContext } from '@/lib/chat/tool-executor'
import { executeImageGenerationTool } from '@/lib/tools/handlers/image-generation-handler'
import { OPERATOR_TOOL_OFFER } from '@/lib/tools/effects'

jest.mock('@/lib/tools/handlers/image-generation-handler', () => ({
  ...jest.requireActual('@/lib/tools/handlers/image-generation-handler'),
  executeImageGenerationTool: jest.fn(),
}))

const context = {
  chatId: 'chat-1', userId: 'user-1', imageProfileId: 'prof-1', toolOffer: OPERATOR_TOOL_OFFER,
} as ToolExecutionContext

it('hands over the pictures that were stored and the count of the others', async () => {
  const images = [{ id: 'link-1', url: '/x', filename: 'x.webp' }]
  jest.mocked(executeImageGenerationTool).mockResolvedValue({ success: true, images, failed: 2 })

  const outcome = await executeToolCallWithContext({ name: 'generate_image', arguments: { prompt: 'a kite', count: 3 } }, context)

  expect(outcome).toMatchObject({ success: true, result: images, metadata: { failedPictures: 2 } })
})
