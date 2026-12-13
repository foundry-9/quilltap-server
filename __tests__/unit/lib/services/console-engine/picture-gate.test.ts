/**
 * @jest-environment node
 *
 * The console picture gate (#657): a picture a `pictureConsent` persona's model
 * cannot read goes to one describer per Send — the one the composer named —
 * and nothing is stored or sent when the name is stale or the describer fails.
 */

jest.mock('@/lib/chat-files', () => ({
  loadChatFilesForLLM: jest.fn(),
}))
jest.mock('@/lib/chat/file-attachment-fallback', () => ({
  isImageFile: (mime: string) => mime.startsWith('image/'),
  needsFallbackProcessing: jest.fn(),
  resolveNextDescriber: jest.fn(),
  generateImageDescription: jest.fn(),
}))
jest.mock('@/lib/plugins/provider-catalogue', () => ({
  getProviderFacts: (name: string) => ({ displayName: name === 'OLLAMA' ? 'Ollama' : name === 'OPENAI' ? 'OpenAI' : name }),
  isSameProvider: (a: string, b: string) => a.toUpperCase() === b.toUpperCase(),
}))

import { loadChatFilesForLLM } from '@/lib/chat-files'
import {
  generateImageDescription,
  needsFallbackProcessing,
  resolveNextDescriber,
} from '@/lib/chat/file-attachment-fallback'
import { gateConsolePictures, resolveConsolePictureRoute } from '@/lib/services/console-engine/picture-gate'
import type { ConnectionProfile } from '@/lib/schemas/types'

const conversationModel = { id: 'local-1', name: 'Parlour Lamp', provider: 'OLLAMA', modelName: 'local-model' }
const cloudDescriber = { id: 'cloud-1', name: 'Quill Eye', provider: 'OPENAI', modelName: 'vision-a' }
const cloudUnderstudy = { id: 'cloud-2', name: 'Lamplighter', provider: 'OPENAI', modelName: 'vision-b' }
const localDescriber = { id: 'local-2', name: 'Cellar Eye', provider: 'OLLAMA', modelName: 'local-vision' }

const persona = { label: 'Calliope', defaultConnectionProfile: jest.fn(async () => conversationModel as unknown as ConnectionProfile) }
const chat = { id: 'chat-1', consoleConnectionProfileId: conversationModel.id }
const repos = {
  connections: {
    findById: jest.fn(async (id: string) => [conversationModel, cloudDescriber, cloudUnderstudy, localDescriber].find(p => p.id === id) ?? null),
  },
} as never

const screenshot = { id: 'pic-1', filename: 'screen.webp', mimeType: 'image/webp', size: 10, data: 'AAAA' }

/** The order the describer would walk: the mock answers "next" from it. */
let order: Array<typeof cloudDescriber>

beforeEach(() => {
  jest.clearAllMocks()
  order = [cloudDescriber, cloudUnderstudy]
  jest.mocked(needsFallbackProcessing).mockReturnValue(true)
  jest.mocked(loadChatFilesForLLM).mockResolvedValue([screenshot] as never)
  jest.mocked(resolveNextDescriber).mockImplementation(async (_repos, _user, { tried }) =>
    (order.find(p => !tried.includes(p.id)) ?? null) as never)
})

describe('resolveConsolePictureRoute (the composer line, before Send)', () => {
  it('says nothing when the model reads pictures', async () => {
    jest.mocked(needsFallbackProcessing).mockReturnValue(false)
    expect(await resolveConsolePictureRoute(persona, repos, 'u1', { chat, tried: [] })).toEqual({ kind: 'sees' })
  })

  it('names a cloud describer for a local model, before Send, without describing anything', async () => {
    const route = await resolveConsolePictureRoute(persona, repos, 'u1', { chat, tried: [] })
    expect(route).toEqual({
      kind: 'described',
      describer: { profileId: 'cloud-1', name: 'Quill Eye (OpenAI)', sameProviderAsConversation: false },
    })
    expect(generateImageDescription).not.toHaveBeenCalled()
    expect(loadChatFilesForLLM).not.toHaveBeenCalled()
  })

  it('marks a describer on the conversation\'s own provider', async () => {
    order = [localDescriber]
    const route = await resolveConsolePictureRoute(persona, repos, 'u1', { chat: null, tried: [] })
    expect(route).toMatchObject({ kind: 'described', describer: { sameProviderAsConversation: true } })
    expect(persona.defaultConnectionProfile).toHaveBeenCalled()
  })

  it('reports no describer when no model can read pictures', async () => {
    order = []
    expect(await resolveConsolePictureRoute(persona, repos, 'u1', { chat, tried: [] })).toEqual({ kind: 'none' })
  })
})

describe('gateConsolePictures (at Send)', () => {
  const send = (tried: string[], expected?: Parameters<typeof gateConsolePictures>[3]['expected']) =>
    gateConsolePictures(persona, repos, 'u1', { chat, fileIds: ['pic-1'], tried, expected })

  it('passes a picture the model can read without describing it', async () => {
    jest.mocked(needsFallbackProcessing).mockReturnValue(false)
    const gate = await send([], { kind: 'sees' })
    expect(gate).toEqual({ ok: true, described: new Map() })
    expect(generateImageDescription).not.toHaveBeenCalled()
  })

  it('describes once with the named describer and hands the description to the turn', async () => {
    const description = { type: 'image_description', imageDescription: 'a pale card' }
    jest.mocked(generateImageDescription).mockResolvedValue(description as never)
    const gate = await send([], { kind: 'described', profileId: 'cloud-1' })
    expect(generateImageDescription).toHaveBeenCalledTimes(1)
    expect(generateImageDescription).toHaveBeenCalledWith(screenshot, repos, 'u1', { chatId: 'chat-1', singleAttempt: { tried: [] } })
    expect(gate.ok && gate.described.get('pic-1')).toBe(description)
  })

  it('on failure makes one describe call, sends nothing and names the next provider', async () => {
    jest.mocked(generateImageDescription).mockResolvedValue({
      type: 'unsupported',
      error: 'refused',
      processingMetadata: { originalFilename: 'screen.webp', originalMimeType: 'image/webp', describeStep: { attemptedProfileId: 'cloud-1', nextProfileId: 'cloud-2' } },
    } as never)
    const gate = await send([], { kind: 'described', profileId: 'cloud-1' })
    expect(generateImageDescription).toHaveBeenCalledTimes(1)
    expect(gate).toEqual({
      ok: false,
      refusal: {
        reason: 'not-described',
        tried: ['cloud-1'],
        failed: { profileId: 'cloud-1', name: 'Quill Eye (OpenAI)' },
        route: { kind: 'described', describer: { profileId: 'cloud-2', name: 'Lamplighter (OpenAI)', sameProviderAsConversation: false } },
      },
    })
  })

  it('a second Send goes to that next provider only', async () => {
    jest.mocked(generateImageDescription).mockResolvedValue({ type: 'image_description', imageDescription: 'x' } as never)
    const gate = await send(['cloud-1'], { kind: 'described', profileId: 'cloud-2' })
    expect(gate.ok).toBe(true)
    expect(generateImageDescription).toHaveBeenCalledTimes(1)
    expect(generateImageDescription).toHaveBeenCalledWith(screenshot, repos, 'u1', { chatId: 'chat-1', singleAttempt: { tried: ['cloud-1'] } })
  })

  it('says when no one is left after the last describer fails', async () => {
    jest.mocked(generateImageDescription).mockResolvedValue({
      type: 'unsupported',
      processingMetadata: { originalFilename: 'screen.webp', originalMimeType: 'image/webp', describeStep: { attemptedProfileId: 'cloud-2', nextProfileId: null } },
    } as never)
    const gate = await send(['cloud-1'], { kind: 'described', profileId: 'cloud-2' })
    expect(gate).toMatchObject({ ok: false, refusal: { reason: 'not-described', tried: ['cloud-1', 'cloud-2'], route: { kind: 'none' } } })
  })

  it('refuses a stale name: nothing is described and the new name comes back', async () => {
    // The named describer went away between the composer line and Send.
    order = [cloudUnderstudy]
    const gate = await send([], { kind: 'described', profileId: 'cloud-1' })
    expect(generateImageDescription).not.toHaveBeenCalled()
    expect(gate).toEqual({
      ok: false,
      refusal: {
        reason: 'route-changed',
        tried: [],
        route: { kind: 'described', describer: { profileId: 'cloud-2', name: 'Lamplighter (OpenAI)', sameProviderAsConversation: false } },
      },
    })
  })

  it('a second click made before the next name was shown does not send the picture there', async () => {
    // The first Send failed with cloud-1; the click echoes the old name with the new tried list.
    const gate = await send(['cloud-1'], { kind: 'described', profileId: 'cloud-1' })
    expect(generateImageDescription).not.toHaveBeenCalled()
    expect(gate).toMatchObject({ ok: false, refusal: { reason: 'route-changed', route: { kind: 'described', describer: { profileId: 'cloud-2' } } } })
  })

  it('refuses a Send made before any line was shown', async () => {
    const gate = await send([])
    expect(generateImageDescription).not.toHaveBeenCalled()
    expect(gate).toMatchObject({ ok: false, refusal: { reason: 'route-changed', route: { kind: 'described' } } })
  })

  it('with no model that reads pictures, the turn goes without the picture, with a note', async () => {
    order = []
    const gate = await send([], { kind: 'none' })
    expect(generateImageDescription).not.toHaveBeenCalled()
    expect(gate.ok).toBe(true)
    const note = gate.ok ? gate.described.get('pic-1') : undefined
    expect(note).toMatchObject({ type: 'unsupported', error: expect.stringMatching(/No model here can read pictures/) })
  })

  it('passes a Send with no picture among its attachments', async () => {
    jest.mocked(loadChatFilesForLLM).mockResolvedValue([{ id: 'doc-1', filename: 'notes.txt', mimeType: 'text/plain', size: 3 }] as never)
    const gate = await gateConsolePictures(persona, repos, 'u1', { chat, fileIds: ['doc-1'], tried: [] })
    expect(gate.ok).toBe(true)
    expect(resolveNextDescriber).not.toHaveBeenCalled()
  })
})
