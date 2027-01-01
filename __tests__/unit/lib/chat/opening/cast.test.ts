/**
 * Casting (`castChat`, D1/D5 of the opening spec): the quick half of starting a
 * chat. It resolves every default once, creates the row `'pending'` with the
 * operator's outfit choices kept for the opening, applies the Concierge state
 * and the continuation backfill — and calls no model.
 *
 * These cases used to traverse `handleCreate` with nineteen modules mocked
 * (route.concierge-state / route.roleplay-template / route.scenario-seed /
 * route.continuation-autonomous); they now test the module they are about.
 */

jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getInstanceSettings: jest.fn(),
}))

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  logger.child = () => logger
  return { logger }
})
jest.mock('@/lib/services/dangerous-content/manual-flip', () => ({
  applyConciergeFlip: jest.fn(async () => ({ changed: true })),
}))
jest.mock('@/lib/chat/apply-chat-continuation', () => ({
  applyChatContinuation: jest.fn(async () => ({ replayedMessageCount: 0, newChatGone: false })),
  carryDisguises: jest.fn(() => jest.requireActual<typeof import('@/lib/disguises/ledger')>('@/lib/disguises/ledger').EMPTY_DISGUISE_LEDGER),
}))
jest.mock('@/lib/chat/scenario-selection', () => {
  class ScenarioRefRefusedError extends Error {}
  return {
    ScenarioRefRefusedError,
    resolveScenarioSelection: jest.fn(async (fields: Record<string, string | undefined>) => ({
      scenarioText: fields.generalScenarioPath
        ? `body of ${fields.generalScenarioPath}`
        : fields.scenarioId
          ? `body of ${fields.scenarioId}`
          : fields.scenario?.trim() || null,
      scenarioSource: null,
      scenarioNotes: null,
    })),
  }
})
jest.mock('@/lib/scenarios/location', () => ({
  resolveScenarioLocation: jest.fn(async (scope: string) => ({
    list: async () => ({
      scenarios: scope === 'general' ? [{ path: 'Scenarios/salon.md', isDefault: true, archived: false }] : [],
    }),
  })),
}))
jest.mock('@/lib/memory/cheap-llm-tasks/outfit-selection', () => ({
  // The Green Room's chooser: a model call. Casting must never reach it.
  chooseLLMOutfit: jest.fn(() => new Promise(() => {})),
}))

import { castChat } from '@/lib/chat/opening/cast'
import { resolveCastingDefaults } from '@/lib/chat/opening/defaults'
import { createChatSchema } from '@/lib/chat/opening/schema'
import { applyConciergeFlip } from '@/lib/services/dangerous-content/manual-flip'
import { applyChatContinuation, carryDisguises } from '@/lib/chat/apply-chat-continuation'
import { resolveScenarioSelection } from '@/lib/chat/scenario-selection'
import { chooseLLMOutfit } from '@/lib/memory/cheap-llm-tasks/outfit-selection'
import { getRepositories } from '@/lib/repositories/factory'
import { getInstanceSettings } from '@/lib/instance-settings'
import { InvalidSettingError } from '@/lib/instance-settings/errors'
import { readError } from '../../../../helpers/sqlite-fault'

const USER = 'user-1'
const ALICE = '11111111-1111-4111-8111-111111111111'
const BOB = '22222222-2222-4222-8222-222222222222'
const PROFILE = '33333333-3333-4333-8333-333333333333'
const TEMPLATE = '44444444-4444-4444-8444-444444444444'
const PROJECT_TEMPLATE = '55555555-5555-4555-8555-555555555555'
const USER_TEMPLATE = '66666666-6666-4666-8666-666666666666'
const PROJECT = '77777777-7777-4777-8777-777777777777'
const SOURCE = '88888888-8888-4888-8888-888888888888'
const NEW_CHAT = 'new-chat'
const PLAYER = '99999999-9999-4999-8999-999999999999'
const PERSONA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

function makeRepos(opts: {
  concierge?: Record<string, unknown>
  project?: Record<string, unknown> | null
  defaultImageProfile?: Record<string, unknown> | null
} = {}) {
  const created: Record<string, unknown>[] = []
  const characters: Record<string, Record<string, unknown>> = {
    [ALICE]: { id: ALICE, name: 'Alice', tags: ['t1'], canChooseOutfit: true, defaultImageProfileId: 'char-img' },
    [BOB]: { id: BOB, name: 'Bob', tags: ['t2'] },
    [PLAYER]: { id: PLAYER, name: 'Pell', tags: [] },
    // "You play this character": a seat that omits controlledBy is played.
    [PERSONA]: { id: PERSONA, name: 'Wren', tags: [], controlledBy: 'user' },
  }
  const repos = {
    disguiseTimeline: { findByChatId: jest.fn(async () => []) },
    characters: { findById: jest.fn(async (id: string) => characters[id] ?? null) },
    connections: { findById: jest.fn(async (id: string) => (id === PROFILE ? { id } : null)) },
    roleplayTemplates: { findById: jest.fn(async (id: string) => ([TEMPLATE, PROJECT_TEMPLATE, USER_TEMPLATE].includes(id) ? { id } : null)) },
    projects: { findById: jest.fn(async (id: string) => (id === PROJECT ? opts.project ?? { id: PROJECT } : null)) },
    imageProfiles: {
      findDefault: jest.fn(async () =>
        opts.defaultImageProfile === undefined ? { id: 'inst-img', apiKeyId: 'key-1' } : opts.defaultImageProfile),
    },
    chats: {
      findById: jest.fn(async (id: string) => {
        if (id === SOURCE) return { id: SOURCE, participants: [], equippedOutfit: {} }
        return created.find((c) => c.id === id) ?? null
      }),
      create: jest.fn(async (data: Record<string, unknown>) => {
        const row = { id: NEW_CHAT, conciergeMode: null, conciergeModeSetBy: null, conciergeModeReason: null, ...data }
        created.push(row)
        return row
      }),
      setOpeningState: jest.fn(async () => true),
      getEquippedOutfit: jest.fn(async () => ({})),
    },
  }
  jest.mocked(getInstanceSettings).mockResolvedValue({
    userId: USER,
    defaultRoleplayTemplateId: USER_TEMPLATE,
    conciergeSettings: opts.concierge ?? { enabled: true },
  } as never)
  jest.mocked(getRepositories).mockReturnValue(repos as never)
  return repos
}

const seat = (characterId: string, extra: Record<string, unknown> = {}) => ({
  type: 'CHARACTER' as const, characterId, connectionProfileId: PROFILE, ...extra,
})

const played = (characterId = PLAYER) => ({ type: 'CHARACTER' as const, characterId, controlledBy: 'user' as const })

/**
 * Cast a chat. An ordinary chat must have a seat the operator plays, so one
 * (Pell) is added after the request's seats unless the body is an autonomous
 * room or says `asIs: true`.
 */
async function cast(body: Record<string, unknown>, repos = makeRepos()) {
  const { asIs, ...rest } = body
  const participants = (rest.participants as unknown[] | undefined) ?? [seat(ALICE)]
  const withPlayer = asIs || rest.chatType === 'autonomous' ? participants : [...participants, played()]
  const input = createChatSchema.parse({ ...rest, participants: withPlayer })
  const result = await castChat(input, { userId: USER, repos: repos as never })
  return { result, repos, row: repos.chats.create.mock.calls[0]?.[0] as Record<string, unknown> | undefined }
}

beforeEach(() => jest.clearAllMocks())

it('leaves no chat behind when the settings cannot be read once the defaults are worked out (S1.P15)', async () => {
  const repos = makeRepos()
  const settings = await getInstanceSettings()
  jest.mocked(getInstanceSettings).mockReset()
  jest.mocked(getInstanceSettings).mockResolvedValueOnce(settings).mockRejectedValue(readError('instance_settings'))
  await expect(cast({}, repos)).rejects.toMatchObject({ code: 'READ_FAILED' })
  expect(repos.chats.create).not.toHaveBeenCalled()
})

it('while the Concierge settings are damaged, the defaults are still shown and no chat is made (S1.P15)', async () => {
  const repos = makeRepos()
  const sound = await getInstanceSettings()
  jest.mocked(getInstanceSettings).mockImplementation((async (options?: { require?: string[] }) => {
    if (options?.require?.includes('conciergeSettings')) throw new InvalidSettingError('conciergeSettings', 40, ['enabled'])
    return sound
  }) as never)
  const seats = [{ character: { id: ALICE, name: 'Alice', canChooseOutfit: true }, controlledBy: 'llm' }] as never
  await expect(resolveCastingDefaults({ repos: repos as never, userId: USER, seats })).resolves.toMatchObject({ outfitModes: { [ALICE]: 'llm_choose' } })
  await expect(cast({}, repos)).rejects.toMatchObject({ name: 'InvalidSettingError', id: 'conciergeSettings' })
  expect(repos.chats.create).not.toHaveBeenCalled()
})

describe('casting calls no model and leaves the chat to be opened', () => {
  it('returns with the Green Room\'s chooser hanging, and keeps the choice for the opening', async () => {
    const { result, repos } = await cast({ outfitSelections: [{ characterId: ALICE, mode: 'llm_choose' }] })
    expect(result.ok).toBe(true)
    expect(chooseLLMOutfit).not.toHaveBeenCalled()
    expect(repos.chats.setOpeningState).toHaveBeenCalledWith(NEW_CHAT, 'pending', null, {
      outfitSelections: [{ characterId: ALICE, mode: 'llm_choose' }],
      sourceChatId: null,
    })
  })

  it('names the chat from its LLM cast', async () => {
    const { row } = await cast({ participants: [seat(ALICE), seat(BOB)] })
    expect(row?.title).toBe('Chat with Alice and Bob')
  })

  it('refuses a seat that still sends the retired per-seat imageProfileId', () => {
    expect(() => createChatSchema.parse({ participants: [seat(ALICE, { imageProfileId: PROFILE })] })).toThrow()
  })

  it('takes the image profile from the request, then the project, then the character', async () => {
    expect((await cast({ imageProfileId: PROFILE })).row?.imageProfileId).toBe(PROFILE)
    expect((await cast({ projectId: PROJECT }, makeRepos({ project: { id: PROJECT, defaultImageProfileId: 'proj-img' } }))).row?.imageProfileId).toBe('proj-img')
    expect((await cast({})).row?.imageProfileId).toBe('char-img')
  })

  it('falls back to the instance default image profile when nothing nearer names one', async () => {
    const bobOnly = { participants: [seat(BOB)] }
    expect((await cast(bobOnly)).row?.imageProfileId).toBe('inst-img')
    // A default that cannot draw (no API key) is passed over.
    expect((await cast(bobOnly, makeRepos({ defaultImageProfile: { id: 'inst-img', apiKeyId: null } }))).row?.imageProfileId).toBeNull()
    expect((await cast(bobOnly, makeRepos({ defaultImageProfile: null }))).row?.imageProfileId).toBeNull()
  })

  it('honours an explicit null as "No image generation" over every default', async () => {
    expect((await cast({ imageProfileId: null })).row?.imageProfileId).toBeNull()
    // #177: a project default does not override it either.
    expect((await cast(
      { projectId: PROJECT, imageProfileId: null },
      makeRepos({ project: { id: PROJECT, defaultImageProfileId: 'proj-img' } }),
    )).row?.imageProfileId).toBeNull()
  })
})

describe('the Concierge at creation', () => {
  it('does nothing when nothing is asked and the default is Moderated', async () => {
    await cast({})
    expect(applyConciergeFlip).not.toHaveBeenCalled()
  })

  it('does nothing for an explicit Moderated', async () => {
    await cast({ conciergeState: 'moderated' })
    expect(applyConciergeFlip).not.toHaveBeenCalled()
  })

  it.each(['unmoderated', 'locked'] as const)('applies %s through the flip chokepoint', async (state) => {
    await cast({ conciergeState: state })
    expect(applyConciergeFlip).toHaveBeenCalledWith(NEW_CHAT, state, expect.objectContaining({ id: NEW_CHAT }))
  })

  it('applies the operator\'s newChatsStartAs when the request names no state', async () => {
    await cast({}, makeRepos({ concierge: { enabled: true, newChatsStartAs: 'unmoderated' } }))
    expect(applyConciergeFlip).toHaveBeenCalledWith(NEW_CHAT, 'unmoderated', expect.anything())
  })

  it('lets an explicit Moderated beat an Unmoderated default', async () => {
    await cast({ conciergeState: 'moderated' }, makeRepos({ concierge: { enabled: true, newChatsStartAs: 'unmoderated' } }))
    expect(applyConciergeFlip).not.toHaveBeenCalled()
  })

  it.each(['unmoderated', 'locked'] as const)('ignores %s while the Concierge is off duty', async (state) => {
    await cast({ conciergeState: state }, makeRepos({ concierge: { enabled: false, newChatsStartAs: 'unmoderated' } }))
    expect(applyConciergeFlip).not.toHaveBeenCalled()
  })

  it('flips before the continuation backfill replays the previous chapter', async () => {
    await cast({ conciergeState: 'unmoderated', continuationFromChatId: SOURCE })
    expect((applyConciergeFlip as jest.Mock).mock.invocationCallOrder[0])
      .toBeLessThan((applyChatContinuation as jest.Mock).mock.invocationCallOrder[0])
  })

  it('rejects a state outside the three', () => {
    expect(() => createChatSchema.parse({ participants: [seat(ALICE)], conciergeState: 'dangerous' })).toThrow()
  })
})

describe('the roleplay template', () => {
  it('falls back to the user default', async () => {
    expect((await cast({})).row?.roleplayTemplateId).toBe(USER_TEMPLATE)
  })
  it('prefers the project default over the user default', async () => {
    const repos = makeRepos({ project: { id: PROJECT, defaultRoleplayTemplateId: PROJECT_TEMPLATE } })
    expect((await cast({ projectId: PROJECT }, repos)).row?.roleplayTemplateId).toBe(PROJECT_TEMPLATE)
  })
  it('honours an explicit choice over both', async () => {
    const repos = makeRepos({ project: { id: PROJECT, defaultRoleplayTemplateId: PROJECT_TEMPLATE } })
    expect((await cast({ projectId: PROJECT, roleplayTemplateId: TEMPLATE }, repos)).row?.roleplayTemplateId).toBe(TEMPLATE)
  })
  it('honours an explicit null as "no template"', async () => {
    expect((await cast({ roleplayTemplateId: null })).row?.roleplayTemplateId).toBeNull()
  })
  it('rejects a template that does not exist', async () => {
    const { result } = await cast({ roleplayTemplateId: '99999999-9999-4999-8999-999999999999' })
    expect(result).toEqual({ ok: false, refusal: { status: 400, message: 'Roleplay template not found' } })
  })
})

describe('the scenario (bug 158: it never becomes the summary)', () => {
  it('stores a chosen scenario in scenarioText and leaves contextSummary null', async () => {
    const { row } = await cast({ scenario: 'A rainy night at the club.' })
    expect(row?.scenarioText).toBe('A rainy night at the club.')
    expect(row?.contextSummary).toBeNull()
  })

  it('applies the default scenario when the request names none', async () => {
    const { row } = await cast({})
    expect(resolveScenarioSelection).toHaveBeenCalledWith(expect.objectContaining({ generalScenarioPath: 'Scenarios/salon.md' }), expect.anything())
    expect(row?.scenarioText).toBe('body of Scenarios/salon.md')
    expect(row?.contextSummary).toBeNull()
  })

  it('treats any scenario key as the whole choice: an empty one means no scenario', async () => {
    const { row } = await cast({ scenario: '' })
    expect(resolveScenarioSelection).toHaveBeenCalledWith(expect.not.objectContaining({ generalScenarioPath: expect.anything() }), expect.anything())
    expect(row?.scenarioText).toBeNull()
  })
})

describe('continuations and autonomous rooms', () => {
  const room = (extra: Record<string, unknown> = {}) => ({
    participants: [seat(ALICE), seat(BOB)], chatType: 'autonomous', ...extra,
  })

  it('accepts a continuation into an autonomous room, and replays the source', async () => {
    const { result, row, repos } = await cast(room({ continuationFromChatId: SOURCE }))
    expect(result.ok).toBe(true)
    expect(row).toMatchObject({ chatType: 'autonomous', avatarGenerationEnabled: false, runState: 'idle' })
    expect(applyChatContinuation).toHaveBeenCalledWith(expect.objectContaining({ newChatId: NEW_CHAT, sourceChatId: SOURCE }))
    expect(repos.chats.setOpeningState).toHaveBeenCalledWith(NEW_CHAT, 'pending', null, expect.objectContaining({ sourceChatId: SOURCE }))
  })

  it.each([
    ['is not made with destructive tools allowed', { runDestructiveToolsAllowed: true }, false],
    ['is made without them', {}, true],
  ])('while the ceiling on destructive tools is damaged, a room %s (S1.P15)', async (_what, extra, made) => {
    const repos = makeRepos()
    const sound = await getInstanceSettings()
    jest.mocked(getInstanceSettings).mockImplementation((async (options?: { require?: string[] }) => {
      if (options?.require?.includes('autonomousRoomSettings')) throw new InvalidSettingError('autonomousRoomSettings', 40, ['dailyTokenBudget'])
      return sound
    }) as never)
    const casting = cast(room(extra), repos)
    if (made) await expect(casting).resolves.toMatchObject({ result: { ok: true } })
    else await expect(casting).rejects.toMatchObject({ name: 'InvalidSettingError', id: 'autonomousRoomSettings' })
    expect(repos.chats.create).toHaveBeenCalledTimes(made ? 1 : 0)
  })

  it('answers a refusal when the new chat was deleted while the history was copied', async () => {
    (applyChatContinuation as jest.Mock).mockResolvedValueOnce({ replayedMessageCount: 0, newChatGone: true })
    const { result } = await cast(room({ continuationFromChatId: SOURCE }))
    expect(result).toMatchObject({ ok: false, refusal: { status: 404 } })
  })

  it('persists budgetExcludeCacheHits=0 when the room counts every token', async () => {
    expect((await cast(room({ budgetExcludeCacheHits: false }))).row?.budgetExcludeCacheHits).toBe(0)
  })

  it('still requires two LLM characters', async () => {
    const { result } = await cast({ participants: [seat(ALICE)], chatType: 'autonomous', continuationFromChatId: SOURCE })
    expect(result).toEqual({ ok: false, refusal: { status: 400, message: 'Autonomous rooms require at least two LLM-controlled characters' } })
  })

  it('refuses a continuation of a chat that is not the operator\'s', async () => {
    const { result } = await cast({ continuationFromChatId: '99999999-9999-4999-8999-999999999999' })
    expect(result).toEqual({ ok: false, refusal: { status: 404, message: 'Source chat not found' } })
  })
})

describe('a continuation whose seat carries its disguise over', () => {
  const snapshot = {
    disguiseId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Captain Ashby Vane', aliases: [], pronouns: null, age: null,
    identity: null, description: null, physicalDescription: null, physicalPrompts: {}, humanoid: true,
    wearerNotes: null, outfit: [], portraitImageId: null, source: null, takenAt: '2026-12-02T10:00:00.000Z',
  }

  function withCarriedDisguise() {
    const repos = makeRepos()
    // Alice's seat in the old chat is disguised, and its copy in the new one goes on so.
    jest.mocked(carryDisguises).mockImplementation(jest.requireActual<typeof import('@/lib/chat/apply-chat-continuation')>('@/lib/chat/apply-chat-continuation').carryDisguises)
    repos.chats.findById.mockImplementation((async (id: string) => (id === SOURCE
      ? { id: SOURCE, participants: [{ id: 'old-alice', type: 'CHARACTER', characterId: ALICE, status: 'active' }], equippedOutfit: {} }
      : null)) as never)
    jest.mocked(getRepositories).mockReturnValue({
      disguiseTimeline: {
        findByChatId: jest.fn(async () => [{
          id: 'row-1', chatId: SOURCE, participantId: 'old-alice', characterId: ALICE, entryIndex: 0,
          effectiveAt: '2026-12-02T10:00:00.000Z', kind: 'on', disguiseId: snapshot.disguiseId, disguiseName: snapshot.name,
          snapshot, announcement: 'arrival', knownTo: [], outfitEntryBefore: null, sourceMountPointId: null,
          sourcePath: null, hostMessageId: null, source: 'chat-start', createdAt: '2026-12-02T10:00:00.000Z',
        }]),
      },
      characters: {
        findByIds: jest.fn(async () => [
          { id: ALICE, name: 'Alice', aliases: [], pronouns: null, physicalDescription: null },
          { id: BOB, name: 'Bob', aliases: [], pronouns: null, physicalDescription: null },
        ]),
      },
    } as never)
    return repos
  }

  it('is created with its disguise, under the name the room knows', async () => {
    const repos = withCarriedDisguise()
    const { row } = await cast({ participants: [seat(ALICE), seat(BOB)], continuationFromChatId: SOURCE }, repos)
    expect(row!.title).toBe('Chat with Captain Ashby Vane and Bob')
    const [[, options]] = repos.chats.create.mock.calls as unknown as [[unknown, { disguises: object[] }]]
    expect(options.disguises).toEqual([expect.objectContaining({
      participantId: (row!.participants as Array<{ id: string }>)[0].id, kind: 'on', disguiseName: 'Captain Ashby Vane', source: 'continuation',
    })])
  })

  it('leaves a title the operator supplied', async () => {
    const repos = withCarriedDisguise()
    const { row } = await cast({ participants: [seat(ALICE), seat(BOB)], continuationFromChatId: SOURCE, title: 'The Customs House' }, repos)
    expect(row!.title).toBe('The Customs House')
  })
})

describe('the seat rules, checked on the resolved seats', () => {
  it('refuses an ordinary chat with no played seat', async () => {
    const { result, repos } = await cast({ participants: [seat(ALICE), seat(BOB)], asIs: true })
    expect(result).toEqual({ ok: false, refusal: { status: 400, message: 'An ordinary chat needs at least one character you play' } })
    expect(repos.chats.create).not.toHaveBeenCalled()
  })

  it('refuses when the only would-be played seat is a request seat that is not there', async () => {
    const { result } = await cast({ participants: [seat(ALICE)], asIs: true })
    expect(result.ok).toBe(false)
  })

  it('accepts an ordinary chat with two played seats', async () => {
    const { result, row } = await cast({ participants: [seat(ALICE), played(PLAYER), played(PERSONA)], asIs: true })
    expect(result.ok).toBe(true)
    const seats = (row?.participants as Array<{ characterId: string; controlledBy: string }>)
    expect(seats.filter((p) => p.controlledBy === 'user').map((p) => p.characterId)).toEqual([PLAYER, PERSONA])
  })

  it('counts a seat played through the character\'s own flag', async () => {
    const { result } = await cast({ participants: [seat(ALICE), { type: 'CHARACTER', characterId: PERSONA }], asIs: true })
    expect(result.ok).toBe(true)
  })

  it('refuses an autonomous room whose seat resolves to played through the character\'s own flag', async () => {
    const { result, repos } = await cast({
      participants: [seat(ALICE), seat(BOB), { type: 'CHARACTER', characterId: PERSONA }],
      chatType: 'autonomous',
    })
    expect(result).toEqual({ ok: false, refusal: { status: 400, message: 'Autonomous rooms cannot include a character you play' } })
    expect(repos.chats.create).not.toHaveBeenCalled()
  })

  it('still requires an LLM seat in an ordinary chat', async () => {
    const { result } = await cast({ participants: [played()], asIs: true })
    expect(result).toEqual({ ok: false, refusal: { status: 400, message: 'At least one LLM-controlled CHARACTER participant is required' } })
  })
})

describe('one seat per character (#689)', () => {
  it('refuses an ordinary chat where the operator and the model both play one character', async () => {
    const { result, repos } = await cast({ participants: [played(ALICE), seat(ALICE)], asIs: true })
    expect(result).toEqual({ ok: false, refusal: { status: 400, message: 'A character can take only one seat in a chat' } })
    expect(repos.chats.create).not.toHaveBeenCalled()
  })

  it('refuses an autonomous room that lists one character twice to make up its two', async () => {
    const { result, repos } = await cast({ participants: [seat(ALICE), seat(ALICE)], chatType: 'autonomous' })
    expect(result).toEqual({ ok: false, refusal: { status: 400, message: 'A character can take only one seat in a chat' } })
    expect(repos.chats.create).not.toHaveBeenCalled()
  })
})
