/**
 * `POST /api/v1/image-profiles/[id]?action=generate` (the Generate Image
 * dialog's call, `handleGenerate` in `lib/profiles/routes/descriptors.ts`).
 *
 * #591: from a chat, the action names the seat the user plays as the caller,
 * so `{{me}}` is the user's own character, the one the dialog's Quick Insert
 * button is labelled with (the seat the user owns; with none, a seat the user
 * is impersonating). Without a user seat it names no caller, and the
 * expansion falls back as before.
 *
 * #630: a refused picture answers the provider's own sentence, with the code
 * beside it, not the bare code. S9.P7: the code is the error body's top-level
 * `code`, and always a machine code.
 *
 * Every name and id here is invented.
 */

import { POST } from '@/server/routes/v1/image-profiles/[id]/route'
import { executeImageGenerationTool } from '@/lib/tools/handlers/image-generation-handler'
import { getServerSession } from '@/lib/auth/session'
import { getRepositories, getRepositoriesSafe } from '@/lib/repositories/factory'
import { createMockRepositoryContainer, setupAuthMocks } from '../fixtures/mock-repositories'
import { __resetOperationProgressForTests, subscribeOperationProgress } from '@/lib/progress/operation-progress'

jest.mock('@/lib/tools/handlers/image-generation-handler', () => ({ executeImageGenerationTool: jest.fn() }))

const mockRepos = createMockRepositoryContainer() as any

const PROFILE_ID = '7d0c1d1e-35a4-4c55-9a59-2f9a1b2c3d4e'
const CHAT_ID = '0b6f0e8a-8e7c-4f0e-9a43-6a1f2b3c4d5e'

function seat(id: string, controlledBy: 'llm' | 'user', extra: Record<string, unknown> = {}) {
  return { id, type: 'CHARACTER', characterId: `char-${id}`, controlledBy, status: 'active', ...extra }
}

function generate(body: Record<string, unknown>) {
  const url = `http://localhost/api/v1/image-profiles/${PROFILE_ID}?action=generate`
  const request = { url, method: 'POST', headers: new Headers(), json: async () => body } as any
  return (POST as any)(request, { params: Promise.resolve({ id: PROFILE_ID }) }) as Promise<Response>
}

/** The caller the action handed the image tool. */
function callerPassed(): string | undefined {
  const [, context] = jest.mocked(executeImageGenerationTool).mock.calls[0]
  return context.callingParticipantId
}

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(getRepositories).mockReturnValue(mockRepos)
  jest.mocked(getRepositoriesSafe).mockResolvedValue(mockRepos)
  setupAuthMocks(getServerSession as unknown as Parameters<typeof setupAuthMocks>[0], mockRepos)
  mockRepos.imageProfiles.findById.mockResolvedValue({ id: PROFILE_ID, name: 'Brass Lens', provider: 'OPENAI', modelName: 'img-a' })
  jest.mocked(executeImageGenerationTool).mockResolvedValue({
    success: true,
    images: [{ id: 'img-1', url: '/x' }] as never,
    expandedPrompt: 'expanded',
    provider: 'OPENAI',
    model: 'img-a',
  })
})

describe('the generate action names the user\'s own seat as the caller (#591)', () => {
  it('a chat whose first seat is a character and whose second is the user\'s: the user\'s seat', async () => {
    mockRepos.chats.findById.mockResolvedValue({
      id: CHAT_ID,
      participants: [seat('seat-llm', 'llm'), seat('seat-user', 'user')],
      impersonatingParticipantIds: [],
    })

    const response = await generate({ prompt: '{{me}} waving', chatId: CHAT_ID })

    expect(response.status).toBe(201)
    expect(callerPassed()).toBe('seat-user')
  })

  it('says the user asked, so the Lantern\'s notice still credits the storyteller', async () => {
    mockRepos.chats.findById.mockResolvedValue({
      id: CHAT_ID,
      participants: [seat('seat-llm', 'llm'), seat('seat-user', 'user')],
      impersonatingParticipantIds: [],
    })

    await generate({ prompt: '{{me}} waving', chatId: CHAT_ID })

    const [, context] = jest.mocked(executeImageGenerationTool).mock.calls[0]
    expect(context.userRequested).toBe(true)
  })

  it('the user owns a seat and impersonates another: the owned seat, the one the dialog labels {{me}}', async () => {
    mockRepos.chats.findById.mockResolvedValue({
      id: CHAT_ID,
      participants: [seat('seat-borrowed', 'llm'), seat('seat-user', 'user')],
      impersonatingParticipantIds: ['seat-borrowed'],
      activeTypingParticipantId: 'seat-borrowed',
    })

    await generate({ prompt: '{{me}} waving', chatId: CHAT_ID })

    expect(callerPassed()).toBe('seat-user')
  })

  it('the user owns no seat and impersonates one: the impersonated seat', async () => {
    mockRepos.chats.findById.mockResolvedValue({
      id: CHAT_ID,
      participants: [seat('seat-llm', 'llm'), seat('seat-borrowed', 'llm')],
      impersonatingParticipantIds: ['seat-borrowed'],
    })

    await generate({ prompt: '{{me}} waving', chatId: CHAT_ID })

    expect(callerPassed()).toBe('seat-borrowed')
  })

  it('two seats the user owns: the first, as the dialog labels it', async () => {
    mockRepos.chats.findById.mockResolvedValue({
      id: CHAT_ID,
      participants: [seat('seat-llm', 'llm'), seat('seat-user-a', 'user'), seat('seat-user-b', 'user')],
      impersonatingParticipantIds: [],
    })

    await generate({ prompt: '{{me}} waving', chatId: CHAT_ID })

    expect(callerPassed()).toBe('seat-user-a')
  })

  it('a chat the user drives no seat in: no caller', async () => {
    mockRepos.chats.findById.mockResolvedValue({
      id: CHAT_ID,
      participants: [seat('seat-a', 'llm'), seat('seat-b', 'llm')],
      impersonatingParticipantIds: [],
    })

    await generate({ prompt: '{{me}} waving', chatId: CHAT_ID })

    expect(callerPassed()).toBeUndefined()
  })

  it('a removed seat the user owned is not the caller', async () => {
    mockRepos.chats.findById.mockResolvedValue({
      id: CHAT_ID,
      participants: [seat('seat-llm', 'llm'), seat('seat-gone', 'user', { status: 'removed' })],
      impersonatingParticipantIds: [],
    })

    await generate({ prompt: '{{me}} waving', chatId: CHAT_ID })

    expect(callerPassed()).toBeUndefined()
  })

  it('no chat named, or a chat that is gone: no caller', async () => {
    await generate({ prompt: 'a lighthouse at dusk' })
    expect(callerPassed()).toBeUndefined()
    expect(mockRepos.chats.findById).not.toHaveBeenCalled()

    jest.mocked(executeImageGenerationTool).mockClear()
    mockRepos.chats.findById.mockResolvedValue(null)
    await generate({ prompt: '{{me}} waving', chatId: CHAT_ID })
    expect(callerPassed()).toBeUndefined()
  })
})

describe('a refused picture says why (#630)', () => {
  it('answers the provider\'s sentence, with the code beside it', async () => {
    jest.mocked(executeImageGenerationTool).mockResolvedValue({
      success: false,
      error: 'PROVIDER_ERROR',
      code: 'PROVIDER_ERROR',
      message: 'Image generation failed: models/imagen-old is not found for API version v1beta',
      provider: 'GOOGLE',
      model: 'imagen-old',
    })

    const response = await generate({ prompt: 'a lighthouse at dusk' })

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({
      error: 'Image generation failed: models/imagen-old is not found for API version v1beta',
      code: 'PROVIDER_ERROR',
      // The attempt record's profile facts ride beside the sentence (#595).
      provider: 'GOOGLE',
      model: 'imagen-old',
    })
  })

  it('an early refusal answers its sentence, with a machine code rather than a second sentence', async () => {
    jest.mocked(executeImageGenerationTool).mockResolvedValue({
      success: false,
      error: 'No API key configured',
      code: 'NO_API_KEY',
      message: 'Image profile "Night Painter" does not have a valid API key configured',
    })

    const response = await generate({ prompt: 'a lighthouse at dusk' })

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({
      error: 'Image profile "Night Painter" does not have a valid API key configured',
      code: 'NO_API_KEY',
    })
  })

  it('a failure with no sentence still answers its code', async () => {
    jest.mocked(executeImageGenerationTool).mockResolvedValue({ success: false, error: 'No API key configured' })

    const response = await generate({ prompt: 'a lighthouse at dusk' })

    expect(response.status).toBe(400)
    expect((await response.json()).error).toBe('No API key configured')
  })
})

describe('the Generate Image dialog\'s session (#592–#595)', () => {
  const PROGRESS_ID = '5f0b7a2c-1d3e-4f5a-8b6c-7d8e9f0a1b2c'

  afterEach(() => __resetOperationProgressForTests())

  it('passes the options, the unfiled flag and "Use the scene" through to the image tool', async () => {
    mockRepos.chats.findById.mockResolvedValue({ id: CHAT_ID, participants: [], impersonatingParticipantIds: [] })

    await generate({
      prompt: 'the two of them at the window',
      chatId: CHAT_ID,
      parameters: { quality: 'hd', style: null },
      fileForChat: false,
      useScene: true,
    })

    const [, context] = jest.mocked(executeImageGenerationTool).mock.calls[0]
    expect(context.parameterOverrides).toEqual({ quality: 'hd', style: null })
    expect(context.fileForChat).toBe(false)
    expect(context.useScene).toBe(true)
  })

  it('leaves them out when the caller does not send them, so an agent\'s call is as before', async () => {
    await generate({ prompt: 'a lighthouse at dusk' })

    const [, context] = jest.mocked(executeImageGenerationTool).mock.calls[0]
    expect(context).not.toHaveProperty('parameterOverrides')
    expect(context).not.toHaveProperty('fileForChat')
    expect(context).not.toHaveProperty('useScene')
  })

  it('refuses "Use the scene" without a chat', async () => {
    const response = await generate({ prompt: 'at the window', useScene: true })

    expect(response.status).toBe(400)
    expect(executeImageGenerationTool).not.toHaveBeenCalled()
  })

  it('relays each stage on the progress bus under the progressId, then done', async () => {
    jest.mocked(executeImageGenerationTool).mockImplementation((async (_input: unknown, context: { onStage?: (s: string) => void }) => {
      context.onStage?.('preparing')
      context.onStage?.('painting')
      return { success: true, images: [], provider: 'OPENAI', model: 'img-a', durationMs: 12 }
    }) as never)

    await generate({ prompt: 'a lighthouse at dusk', progressId: PROGRESS_ID })

    const { replay, unsubscribe } = subscribeOperationProgress<{ kind: string; ts: number; stage?: string; label?: string }>(PROGRESS_ID, () => {})
    unsubscribe()
    expect(replay.map((e) => [e.kind, e.stage, e.label])).toEqual([
      ['stage', 'preparing', 'Checking the profile'],
      ['stage', 'painting', 'Waiting on the provider'],
      ['done', undefined, undefined],
    ])
  })

  it('answers a failure\'s record beside the sentence, and ends the progress channel with an error', async () => {
    const failure = {
      stage: 'painting',
      kind: 'timeout',
      summary: 'The provider did not answer in time.',
      detail: 'Request timed out.',
      durationMs: 33_000,
      profilesTried: 1,
    }
    jest.mocked(executeImageGenerationTool).mockResolvedValue({
      success: false,
      error: 'PROVIDER_ERROR',
      code: 'PROVIDER_ERROR',
      message: 'Image generation failed: Request timed out.',
      provider: 'OPENAI',
      model: 'img-a',
      profileName: 'Brass Lens',
      failure: failure as never,
    })

    const response = await generate({ prompt: 'a lighthouse at dusk', progressId: PROGRESS_ID })

    expect(response.status).toBe(400)
    const body = await response.json()
    expect(body).toMatchObject({ code: 'PROVIDER_ERROR', profileName: 'Brass Lens', failure })
    const { replay, unsubscribe } = subscribeOperationProgress<{ kind: string; ts: number }>(PROGRESS_ID, () => {})
    unsubscribe()
    expect(replay[replay.length - 1].kind).toBe('error')
  })
})

describe('the generate action answers how many pictures of a batch were lost (L094)', () => {
  it.each([[2, 2], [0, 0], [undefined, 0]])('the tool\'s count %j is answered as %j', async (failed, answered) => {
    jest.mocked(executeImageGenerationTool).mockResolvedValue({
      success: true,
      images: [{ id: 'img-1', url: '/x' }] as never,
      ...(failed === undefined ? {} : { failed }),
      provider: 'OPENAI',
      model: 'img-a',
    })

    const response = await generate({ prompt: 'a lighthouse', count: 3 })

    expect(response.status).toBe(201)
    expect((await response.json()).failed).toBe(answered)
  })
})
