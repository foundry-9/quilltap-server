import { runWithTurnControl } from '@/lib/chat/turn-control'
import { describe, expect, it, jest, beforeEach } from '@jest/globals'

jest.mock('@/lib/logger', () => ({
  logger: {
    error: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
    child: jest.fn().mockReturnValue({
      error: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      debug: jest.fn(),
      child: jest.fn(),
    }),
  },
}))

jest.mock('@/lib/sillytavern/chat', () => ({
  exportSTChatAsJSONL: jest.fn(),
}))

jest.mock('@/lib/services/cost-estimation.service', () => ({
  getChatCostBreakdown: jest.fn(),
  getDetailedChatCostBreakdown: jest.fn(),
}))

jest.mock('@/lib/services/chat-enrichment.service', () => ({
  enrichParticipantDetail: jest.fn(async (participant: unknown) => participant),
}))

jest.mock('@/lib/services/chat-message/agent-mode-resolver.service', () => ({
  resolveAgentModeSetting: jest.fn(() => ({
    enabled: false,
    enabledSource: 'global',
  })),
}))

jest.mock('@/server/routes/v1/chats/[id]/actions', () => ({
  handleGetAvatars: jest.fn(),
  handleGetState: jest.fn(),
}))

jest.mock('@/lib/services/markdown-renderer.service', () => ({
  canPreRenderMessage: jest.fn(() => true),
  renderMarkdownToHtml: jest.fn(async (content: string) => {
    const withStrong = content.replace(/\*\*([^*]+)\*\*/g, '<strong class="font-bold">$1</strong>')
    const withEmphasis = withStrong.replace(/\*([^*]+)\*/g, '<em class="italic">$1</em>')
    return `<p>${withEmphasis}</p>`
  }),
}))

const { handleGet } = require('@/server/routes/v1/chats/[id]/handlers/get')

describe('chats [id] GET handler', () => {
  const chatId = 'chat-1'

  const chatMetadata = {
    id: chatId,
    userId: 'user-1',
    title: 'Test Chat',
    contextSummary: null,
    roleplayTemplateId: null,
    imageProfileId: null,
    lastTurnParticipantId: null,
    isPaused: false,
    isManuallyRenamed: false,
    updatedAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
    participants: [
      {
        id: 'part-1',
        type: 'CHARACTER',
        characterId: 'char-1',
      },
    ],
    projectId: null,
    disabledTools: [],
    disabledToolGroups: [],
    agentModeEnabled: false,
  }

  const assistantMessage = {
    type: 'message',
    id: 'msg-1',
    role: 'ASSISTANT',
    content: 'This is **important** and *noted*.',
    tokenCount: 12,
    promptTokens: 8,
    completionTokens: 4,
    createdAt: new Date().toISOString(),
    swipeGroupId: null,
    swipeIndex: null,
    participantId: 'part-1',
    debugMemoryLogs: null,
    provider: 'OPENAI',
    modelName: 'gpt-4.1',
    targetParticipantIds: null,
    isSilentMessage: null,
  }

  let ctx: any

  beforeEach(() => {
    jest.clearAllMocks()

    ctx = {
      user: {
        id: 'user-1',
        name: 'Test User',
        image: null,
      },
      repos: {
        chats: {
          findById: jest.fn().mockResolvedValue(chatMetadata),
          getMessages: jest.fn().mockResolvedValue([assistantMessage]),
          // The transcript counter is read off the row, not through the entity
          // schema — see ChatMessagesOps.announceTranscriptChange.
          getTranscriptVersion: jest.fn().mockResolvedValue(0),
          // The Concierge's refusal tally, for the helper text under the state.
          getModerationRefusalLedger: jest.fn().mockResolvedValue({ count: 0, lastAt: null }),
          getOpeningState: jest.fn().mockResolvedValue({ state: 'done', phase: null, plan: null }),
        },
        // No stored file is filed for any message (refactor 4.17 Phase 8).
        docMountLinkMeta: {
          findLinksBySubjects: jest.fn().mockResolvedValue(new Map()),
        },
        roleplayTemplates: {
          findById: jest.fn(),
        },
        projects: {
          findById: jest.fn(),
        },
        characters: {
          findById: jest.fn().mockResolvedValue({
            id: 'char-1',
            name: 'Narrator',
            aliases: [],
          }),
        },
      },
    }
  })

  it('pre-renders assistant markdown with emphasis classes in renderedHtml', async () => {
    const req = {
      url: `http://localhost:3000/api/v1/chats/${chatId}`,
    } as any

    const response = await handleGet(req, ctx, chatId)
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.chat.messages).toHaveLength(1)
    expect(body.chat.messages[0].role).toBe('ASSISTANT')
    expect(body.chat.messages[0].renderedHtml).toContain('<strong class="font-bold">important</strong>')
    expect(body.chat.messages[0].renderedHtml).toContain('<em class="italic">noted</em>')
    expect(body.chat.documentMode).toBe('normal')
    expect(body.chat.dividerPosition).toBe(45)
  })

  it('returns persisted document mode and divider position when set', async () => {
    ctx.repos.chats.findById.mockResolvedValueOnce({
      ...chatMetadata,
      documentMode: 'focus',
      dividerPosition: 30,
    })

    const req = {
      url: `http://localhost:3000/api/v1/chats/${chatId}`,
    } as any

    const response = await handleGet(req, ctx, chatId)
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.chat.documentMode).toBe('focus')
    expect(body.chat.dividerPosition).toBe(30)
  })

  // Bug 22: the four controlled-select fields must round-trip through the GET
  // projection so a reload shows the saved value instead of the default.
  it('projects the four controlled-select fields when set (Bug 22)', async () => {
    ctx.repos.chats.findById.mockResolvedValueOnce({
      ...chatMetadata,
      timelineMode: 'narrative',
      alertCharactersOfLanternImages: false,
      showThinking: true,
      answerConfirmationOverride: 'OFF',
    })

    const req = {
      url: `http://localhost:3000/api/v1/chats/${chatId}`,
    } as any

    const response = await handleGet(req, ctx, chatId)
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.chat.timelineMode).toBe('narrative')
    expect(body.chat.alertCharactersOfLanternImages).toBe(false)
    expect(body.chat.showThinking).toBe(true)
    expect(body.chat.answerConfirmationOverride).toBe('OFF')
  })

  it('defaults the four controlled-select fields to null when unset (Bug 22)', async () => {
    const req = {
      url: `http://localhost:3000/api/v1/chats/${chatId}`,
    } as any

    const response = await handleGet(req, ctx, chatId)
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.chat.timelineMode).toBeNull()
    expect(body.chat.alertCharactersOfLanternImages).toBeNull()
    expect(body.chat.showThinking).toBeNull()
    expect(body.chat.answerConfirmationOverride).toBeNull()
  })

  // Bug 37: the all-LLM pause bookkeeping must be projected so the client can
  // open AllLLMPauseModal instead of the room stopping silently.
  it('projects isPaused and allLLMPauseTurnCount for the pause modal (Bug 37)', async () => {
    ctx.repos.chats.findById.mockResolvedValueOnce({
      ...chatMetadata,
      isPaused: true,
      allLLMPauseTurnCount: 12,
    })

    const req = {
      url: `http://localhost:3000/api/v1/chats/${chatId}`,
    } as any

    const response = await handleGet(req, ctx, chatId)
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.chat.isPaused).toBe(true)
    expect(body.chat.allLLMPauseTurnCount).toBe(12)
  })

  it('defaults allLLMPauseTurnCount to 0 when unset (Bug 37)', async () => {
    const req = {
      url: `http://localhost:3000/api/v1/chats/${chatId}`,
    } as any

    const response = await handleGet(req, ctx, chatId)
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.chat.allLLMPauseTurnCount).toBe(0)
  })

  // Bug 147. The Salon recomputes "whose turn is it" locally from these two
  // columns; omitting them put an empty rotation and an empty spoken-set into
  // `calculateTurnStateFromHistory`, which is indistinguishable from a fresh
  // chat, so the client re-rolled the speaker instead of following the
  // rotation the server had drawn. They must stay on the wire, as the JSON
  // strings the turn manager's parsers expect.
  it('projects the cycle rotation and the spoken-this-cycle set (Bug 147)', async () => {
    ctx.repos.chats.findById.mockResolvedValueOnce({
      ...chatMetadata,
      cycleOrderParticipantIds: '["part-2","part-1"]',
      spokenThisCycleParticipantIds: '["part-3"]',
    })

    const req = {
      url: `http://localhost:3000/api/v1/chats/${chatId}`,
    } as any

    const response = await handleGet(req, ctx, chatId)
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.chat.cycleOrderParticipantIds).toBe('["part-2","part-1"]')
    expect(body.chat.spokenThisCycleParticipantIds).toBe('["part-3"]')
  })

  it('projects the turn queue, so a reload shows who is queued', async () => {
    ctx.repos.chats.findById.mockResolvedValueOnce({ ...chatMetadata, turnQueue: '["part-2","part-1"]' })
    const response = await handleGet({ url: `http://localhost:3000/api/v1/chats/${chatId}` } as any, ctx, chatId)
    expect((await response.json()).chat.turnQueue).toBe('["part-2","part-1"]')
  })

  it('says whether a reply is being written now, read before the transcript', async () => {
    const read = async () =>
      (await (await handleGet({ url: `http://localhost:3000/api/v1/chats/${chatId}` } as any, ctx, chatId)).json()).chat.runOpen
    expect(await read()).toBe(false)
    await runWithTurnControl(chatId, async () => expect(await read()).toBe(true))
    expect(await read()).toBe(false)
  })

  it('defaults the cycle columns to an empty JSON array when unset (Bug 147)', async () => {
    // A legacy row predating the columns must read as "no rotation on file",
    // never as `undefined` — the client parses these, and the parsers take a
    // string.
    const req = {
      url: `http://localhost:3000/api/v1/chats/${chatId}`,
    } as any

    const response = await handleGet(req, ctx, chatId)
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.chat.cycleOrderParticipantIds).toBe('[]')
    expect(body.chat.spokenThisCycleParticipantIds).toBe('[]')
    expect(body.chat.turnQueue).toBe('[]')
  })

  // Concierge phase 3: the chat carries a three-state posture plus its
  // provenance and the refusal tally, and the retired override column is gone.
  it('projects the Concierge state, provenance and refusal tally, and no conciergeOverride', async () => {
    ctx.repos.chats.findById.mockResolvedValueOnce({
      ...chatMetadata,
      conciergeMode: 'unmoderated',
      conciergeModeSetBy: 'concierge',
      conciergeModeReason: 'refusals',
      conciergeOverride: 'UNCENSORED',
    })
    ctx.repos.chats.getModerationRefusalLedger.mockResolvedValueOnce({ count: 2, lastAt: '2026-01-01T00:00:00Z' })

    const req = {
      url: `http://localhost:3000/api/v1/chats/${chatId}`,
    } as any

    const response = await handleGet(req, ctx, chatId)
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(ctx.repos.chats.getModerationRefusalLedger).toHaveBeenCalledWith(chatId)
    expect(body.chat.conciergeState).toBe('unmoderated')
    expect(body.chat.conciergeSetBy).toBe('concierge')
    expect(body.chat.conciergeReason).toBe('refusals')
    expect(body.chat.conciergeRefusalCount).toBe(2)
    expect(body.chat).not.toHaveProperty('conciergeOverride')
  })

  it('reads a chat with no Concierge columns as Moderated with no provenance', async () => {
    const req = {
      url: `http://localhost:3000/api/v1/chats/${chatId}`,
    } as any

    const response = await handleGet(req, ctx, chatId)
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.chat.conciergeState).toBe('moderated')
    expect(body.chat.conciergeSetBy).toBeNull()
    expect(body.chat.conciergeReason).toBeNull()
    expect(body.chat.conciergeRefusalCount).toBe(0)
    expect(body.chat).not.toHaveProperty('conciergeOverride')
  })

  // Refactor 4.17 spec 6, Phase 6: what each Inherit choice gives, with its
  // source, replaces resolvedAgentModeEnabled / agentModeSource.
  it('answers inheritedSettings with the chat rung skipped and the source named', async () => {
    ctx.repos.chats.findById.mockResolvedValueOnce({
      ...chatMetadata,
      projectId: 'project-1',
      agentModeEnabled: false,
      imageProfileId: 'chat-img',
    })
    ctx.repos.projects.findById.mockResolvedValue({
      id: 'project-1',
      name: 'Harbour Lights',
      defaultAgentModeEnabled: true,
      defaultImageProfileId: 'project-img',
    })
    ctx.repos.characters.findById.mockResolvedValue({
      id: 'char-1',
      name: 'Narrator',
      aliases: [],
      coreWhisperEnabled: false,
    })
    ctx.repos.imageProfiles = { findDefault: jest.fn().mockResolvedValue(null) }

    const req = {
      url: `http://localhost:3000/api/v1/chats/${chatId}`,
    } as any

    const response = await handleGet(req, ctx, chatId)
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.chat.projectName).toBe('Harbour Lights')
    expect(body.chat.agentModeEnabled).toBe(false)
    expect(body.chat.inheritedSettings.agentMode).toEqual({ value: true, source: 'project', sourceName: 'Harbour Lights' })
    expect(body.chat.inheritedSettings.coreWhisperEnabled).toEqual({ value: false, source: 'character', sourceName: 'Narrator' })
    expect(body.chat.inheritedSettings.storyBackgroundImageProfile)
      .toEqual({ value: 'project-img', source: 'project', sourceName: 'Harbour Lights' })
    expect(body.chat.inheritedSettings.lanternImageAlerts).toEqual({ value: false, source: 'default' })
    expect(body.chat).not.toHaveProperty('resolvedAgentModeEnabled')
    expect(body.chat).not.toHaveProperty('agentModeSource')
  })

  it('answers a chat with no agent-mode choice of its own as null', async () => {
    ctx.repos.chats.findById.mockResolvedValueOnce({ ...chatMetadata, agentModeEnabled: null })

    const req = {
      url: `http://localhost:3000/api/v1/chats/${chatId}`,
    } as any

    const response = await handleGet(req, ctx, chatId)
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.chat.agentModeEnabled).toBeNull()
    expect(body.chat.inheritedSettings.agentMode.source).not.toBe('chat')
  })

  // #165: a hand-built `filename="…"` header with a name above U+00FF threw
  // inside NextResponse and the catch answered 500.
  it('exports a chat whose character has a non-Latin-1 name', async () => {
    const { exportSTChatAsJSONL } = require('@/lib/sillytavern/chat')
    ;(exportSTChatAsJSONL as jest.Mock).mockReturnValue('{}\n')
    ctx.repos.characters.findByIds = jest.fn().mockResolvedValue([
      { id: 'char-1', name: 'Suparṇā "the Post"', aliases: [] },
    ])
    const req = { url: 'http://localhost/api/v1/chats/chat-1?action=export' }

    const res = await handleGet(req, ctx, chatId)

    expect(res.status).toBe(200)
    const header = res.headers.get('Content-Disposition') as string
    expect(header).toMatch(/^attachment; filename="Supar_?_? \\"the Post\\"_chat_\d+\.jsonl"; filename\*=UTF-8''/)
    expect(header).toContain(encodeURIComponent('Suparṇā'))
  })
})
