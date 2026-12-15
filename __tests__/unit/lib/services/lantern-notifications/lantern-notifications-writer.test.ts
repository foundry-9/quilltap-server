/**
 * Unit tests for postLanternImageNotification — the writer that injects a
 * synthetic ASSISTANT message into a chat when an image is generated.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals'
import { getRepositories } from '@/lib/repositories/factory'
import { postLanternImageNotification, postLanternRefusalNotification, readLanternImageAlert } from '@/lib/services/lantern-notifications/writer'

jest.mock('@/lib/repositories/factory')
jest.mock('@/lib/logger', () => ({
  logger: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}))

const mockGetRepositories = jest.mocked(getRepositories)

function makeRepos(opts: {
  chat?: Record<string, unknown> | null
  project?: Record<string, unknown> | null
  file?: Record<string, unknown> | null
  addMessage?: jest.Mock
  addLink?: jest.Mock
  addSubject?: jest.Mock
}) {
  return {
    chats: {
      findById: jest.fn().mockResolvedValue(opts.chat ?? null),
      addMessage: opts.addMessage ?? jest.fn().mockResolvedValue(undefined),
    },
    projects: {
      findById: jest.fn().mockResolvedValue(opts.project ?? null),
    },
    files: {
      findById: jest.fn().mockResolvedValue(opts.file ?? null),
      addLink: opts.addLink ?? jest.fn().mockResolvedValue(undefined),
    },
    // The message as a subject of the picture's link (refactor 4.17 Phase 7).
    docMountLinkMeta: {
      addSubject: opts.addSubject ?? jest.fn().mockResolvedValue(true),
    },
  } as unknown as ReturnType<typeof getRepositories>
}

describe('postLanternImageNotification', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('does nothing when chat is missing', async () => {
    const addMessage = jest.fn()
    mockGetRepositories.mockReturnValue(makeRepos({ chat: null, addMessage }))
    await postLanternImageNotification({
      chatId: 'c1',
      linkId: 'f1',
      kind: { kind: 'background' },
    })
    expect(addMessage).not.toHaveBeenCalled()
  })

  it('does nothing when both chat and project say disabled', async () => {
    const addMessage = jest.fn()
    mockGetRepositories.mockReturnValue(makeRepos({
      chat: { id: 'c1', projectId: null, alertCharactersOfLanternImages: null },
      project: null,
      addMessage,
    }))
    await postLanternImageNotification({
      chatId: 'c1',
      linkId: 'f1',
      kind: { kind: 'background' },
    })
    expect(addMessage).not.toHaveBeenCalled()
  })

  it('writes an ASSISTANT message with the file attached when enabled on the chat', async () => {
    const addMessage = jest.fn()
    const addLink = jest.fn()
    mockGetRepositories.mockReturnValue(makeRepos({
      chat: { id: 'c1', projectId: null, alertCharactersOfLanternImages: true },
      project: null,
      addMessage,
      addLink,
    }))

    await postLanternImageNotification({
      chatId: 'c1',
      linkId: 'f1',
      kind: { kind: 'avatar', characterName: 'Algernon' },
    })

    expect(addMessage).toHaveBeenCalledTimes(1)
    const [chatIdArg, message] = addMessage.mock.calls[0] as [string, Record<string, unknown>]
    expect(chatIdArg).toBe('c1')
    expect(message.type).toBe('message')
    expect(message.role).toBe('ASSISTANT')
    expect(message.participantId).toBeNull()
    expect(message.attachments).toEqual(['f1'])
    expect(typeof message.content).toBe('string')
    expect(message.content as string).toContain('Algernon')
    // Spec: every image announcement must carry the file UUID inline so any
    // character reading the message in chat history has the handle required
    // to call keep_image / show_image on it.
    expect(message.content as string).toContain('f1')
    // Filed for the message on the link only (refactor 4.17 Phase 8 part 2: no `files` row edit).
    expect(addLink).not.toHaveBeenCalled()
  })

  it('files the announcing message as a subject of the picture\'s link, and edits no files row (refactor 4.17 Phases 7 and 8)', async () => {
    const addMessage = jest.fn()
    const addLink = jest.fn()
    const addSubject = jest.fn()
    mockGetRepositories.mockReturnValue(makeRepos({
      chat: { id: 'c1', projectId: null, alertCharactersOfLanternImages: true },
      project: null,
      addMessage,
      addLink,
      addSubject,
    }))

    await postLanternImageNotification({
      chatId: 'c1',
      linkId: 'f1',
      kind: { kind: 'background' },
    })

    const [, message] = addMessage.mock.calls[0] as [string, Record<string, unknown>]
    expect(addLink).not.toHaveBeenCalled()
    expect(addSubject).toHaveBeenCalledTimes(1)
    expect(addSubject).toHaveBeenCalledWith('f1', message.id)
  })

  it('inherits from project default when chat setting is null', async () => {
    const addMessage = jest.fn()
    mockGetRepositories.mockReturnValue(makeRepos({
      chat: { id: 'c1', projectId: 'p1', alertCharactersOfLanternImages: null },
      project: { id: 'p1', defaultAlertCharactersOfLanternImages: true },
      addMessage,
    }))

    await postLanternImageNotification({
      chatId: 'c1',
      linkId: 'f1',
      kind: { kind: 'background' },
    })

    expect(addMessage).toHaveBeenCalledTimes(1)
  })

  it('character-image kind includes the requester name in content', async () => {
    const addMessage = jest.fn()
    mockGetRepositories.mockReturnValue(makeRepos({
      chat: { id: 'c1', projectId: null, alertCharactersOfLanternImages: true },
      project: null,
      addMessage,
    }))

    await postLanternImageNotification({
      chatId: 'c1',
      linkId: 'f1',
      kind: { kind: 'character-image', requesterName: 'Bertie Wooster' },
    })

    const [, message] = addMessage.mock.calls[0] as [string, Record<string, unknown>]
    expect(message.content as string).toContain('Bertie Wooster')
  })

  it('includes the generation prompt in avatar announcements when passed in', async () => {
    const addMessage = jest.fn()
    mockGetRepositories.mockReturnValue(makeRepos({
      chat: { id: 'c1', projectId: null, alertCharactersOfLanternImages: true },
      project: null,
      addMessage,
    }))

    await postLanternImageNotification({
      chatId: 'c1',
      linkId: 'f1',
      kind: { kind: 'avatar', characterName: 'Algernon' },
      prompt: 'Algernon in a velvet smoking jacket',
    })

    const [, message] = addMessage.mock.calls[0] as [string, Record<string, unknown>]
    expect(message.content as string).toContain('is requesting a new portrait be commissioned')
    expect(message.content as string).toContain('omits unnecessary detail')
    expect(message.content as string).toContain('velvet smoking jacket')
  })

  it('includes the generation prompt in background announcements when passed in', async () => {
    const addMessage = jest.fn()
    mockGetRepositories.mockReturnValue(makeRepos({
      chat: { id: 'c1', projectId: null, alertCharactersOfLanternImages: true },
      project: null,
      addMessage,
    }))

    await postLanternImageNotification({
      chatId: 'c1',
      linkId: 'f1',
      kind: { kind: 'background' },
      prompt: 'a moonlit conservatory in bloom',
    })

    const [, message] = addMessage.mock.calls[0] as [string, Record<string, unknown>]
    expect(message.content as string).toContain('aiming for')
    expect(message.content as string).toContain('moonlit conservatory')
  })

  it('falls back to the plain wording when no prompt is passed', async () => {
    const addMessage = jest.fn()
    mockGetRepositories.mockReturnValue(makeRepos({
      chat: { id: 'c1', projectId: null, alertCharactersOfLanternImages: true },
      project: null,
      addMessage,
    }))

    await postLanternImageNotification({
      chatId: 'c1',
      linkId: 'f1',
      kind: { kind: 'background' },
    })

    const [, message] = addMessage.mock.calls[0] as [string, Record<string, unknown>]
    expect(message.content as string).not.toContain('aiming for')
    expect(message.content as string).toContain('projected a new backdrop')
    expect(message.content as string).toContain('f1')
  })

  it('includes the file UUID in every announcement variant', async () => {
    const cases: Array<{ kind: Parameters<typeof postLanternImageNotification>[0]['kind']; prompt?: string }> = [
      { kind: { kind: 'avatar', characterName: 'Algernon' } },
      { kind: { kind: 'avatar', characterName: 'Algernon' }, prompt: 'velvet jacket' },
      { kind: { kind: 'background' } },
      { kind: { kind: 'background' }, prompt: 'moonlit conservatory' },
      { kind: { kind: 'character-image', requesterName: 'Bertie' } },
    ]
    for (const c of cases) {
      const addMessage = jest.fn()
      mockGetRepositories.mockReturnValue(makeRepos({
        chat: { id: 'c1', projectId: null, alertCharactersOfLanternImages: true },
        project: null,
        addMessage,
      }))
      await postLanternImageNotification({
        chatId: 'c1',
        linkId: 'photo-uuid-xyz',
        kind: c.kind,
        prompt: c.prompt,
      })
      const [, message] = addMessage.mock.calls[0] as [string, Record<string, unknown>]
      expect(message.content as string).toContain('photo-uuid-xyz')
    }
  })

  it('does not throw when addMessage fails', async () => {
    const addMessage = jest.fn().mockRejectedValue(new Error('DB offline'))
    mockGetRepositories.mockReturnValue(makeRepos({
      chat: { id: 'c1', projectId: null, alertCharactersOfLanternImages: true },
      project: null,
      addMessage,
    }))

    await expect(
      postLanternImageNotification({
        chatId: 'c1',
        linkId: 'f1',
        kind: { kind: 'background' },
      })
    ).resolves.toBeUndefined()
  })
})

describe('postLanternRefusalNotification', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('posts a background-refused Lantern bubble with no attachment, whatever the image-alert setting says', async () => {
    const addMessage = jest.fn<(...args: unknown[]) => Promise<unknown>>().mockResolvedValue(undefined)
    // Alerts off at both levels: the refusal is for the operator, not the cast.
    mockGetRepositories.mockReturnValue(makeRepos({
      chat: { id: 'chat-1', alertCharactersOfLanternImages: false, projectId: null },
      addMessage: addMessage as never,
    }) as never)

    const trail = [{ profileId: 'p', profileName: 'Gemini', provider: 'GOOGLE', modelName: 'imagen-4', via: 'primary', outcome: 'refused', profileKind: 'image' }]
    const posted = await postLanternRefusalNotification({
      chatId: 'chat-1',
      refusal: { kind: 'background-refused', provider: 'GOOGLE', modelName: 'imagen-4' },
      routeTrail: trail as never,
    })

    expect(posted).not.toBeNull()
    const message = addMessage.mock.calls[0][1] as Record<string, unknown>
    expect(message).toMatchObject({
      role: 'ASSISTANT',
      systemSender: 'lantern',
      systemKind: 'background-refused',
      attachments: [],
      routeTrail: trail,
    })
    expect(message.content).toContain('would not take the scene')
    expect(message.content).toContain('GOOGLE imagen-4')
    expect(message.opaqueContent).toBe('Story background refused by GOOGLE imagen-4 on content grounds; the previous backdrop is unchanged.')
  })

  it('never throws', async () => {
    mockGetRepositories.mockReturnValue(makeRepos({
      chat: { id: 'chat-1' },
      addMessage: jest.fn<(...args: unknown[]) => Promise<unknown>>().mockRejectedValue(new Error('db down')) as never,
    }) as never)
    await expect(postLanternRefusalNotification({
      chatId: 'chat-1',
      refusal: { kind: 'background-refused', provider: 'GOOGLE', modelName: 'imagen-4' },
    })).resolves.toBeNull()
  })
})

describe('read-ahead for job handlers (#693): no chats or projects read after the job writes', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('readLanternImageAlert resolves the chat → project ladder from the chat it is given', async () => {
    const repos = makeRepos({ project: { id: 'p1', defaultAlertCharactersOfLanternImages: true } })
    mockGetRepositories.mockReturnValue(repos)
    await expect(readLanternImageAlert({ id: 'c1', projectId: 'p1', alertCharactersOfLanternImages: null } as never)).resolves.toBe(true)
    await expect(readLanternImageAlert({ id: 'c1', projectId: null, alertCharactersOfLanternImages: null } as never)).resolves.toBe(false)
    expect((repos as unknown as { chats: { findById: jest.Mock } }).chats.findById).not.toHaveBeenCalled()
  })

  it('posts on a pre-read "on" without reading the chat or its project', async () => {
    const addMessage = jest.fn<(...args: unknown[]) => Promise<unknown>>().mockResolvedValue(undefined)
    const repos = makeRepos({ chat: null, addMessage: addMessage as never })
    mockGetRepositories.mockReturnValue(repos)
    await postLanternImageNotification({ chatId: 'c1', linkId: 'f1', kind: { kind: 'background' }, alertEnabled: true })
    expect(addMessage).toHaveBeenCalledTimes(1)
    const r = repos as unknown as { chats: { findById: jest.Mock }; projects: { findById: jest.Mock } }
    expect(r.chats.findById).not.toHaveBeenCalled()
    expect(r.projects.findById).not.toHaveBeenCalled()
  })

  it('stays silent on a pre-read "off" without reading the chat', async () => {
    const addMessage = jest.fn()
    const repos = makeRepos({ chat: { id: 'c1', alertCharactersOfLanternImages: true }, addMessage })
    mockGetRepositories.mockReturnValue(repos)
    await postLanternImageNotification({ chatId: 'c1', linkId: 'f1', kind: { kind: 'background' }, alertEnabled: false })
    expect(addMessage).not.toHaveBeenCalled()
    expect((repos as unknown as { chats: { findById: jest.Mock } }).chats.findById).not.toHaveBeenCalled()
  })

  it('the refusal writer skips its chat read when the caller holds the chat', async () => {
    const addMessage = jest.fn<(...args: unknown[]) => Promise<unknown>>().mockResolvedValue(undefined)
    const repos = makeRepos({ chat: null, addMessage: addMessage as never })
    mockGetRepositories.mockReturnValue(repos)
    const posted = await postLanternRefusalNotification({
      chatId: 'chat-1',
      refusal: { kind: 'background-refused', provider: 'GOOGLE', modelName: 'imagen-4' },
      chatLoaded: true,
    })
    expect(posted).not.toBeNull()
    expect((repos as unknown as { chats: { findById: jest.Mock } }).chats.findById).not.toHaveBeenCalled()
  })
})
