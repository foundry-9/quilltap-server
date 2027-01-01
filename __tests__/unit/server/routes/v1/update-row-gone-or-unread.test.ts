/**
 * What a save answers when its row went, or could not be read, between the
 * route's own look at it and the write (refactor 5.1, S1.P11). The update
 * answered null for both, and these routes sent that on as a success: an empty
 * record, or the old one.
 *
 * On a real instance. The read fails because the table is broken once the
 * route has seen the row. A row that has gone is played by the update's own
 * answer for it, null.
 */

jest.unmock('@/lib/auth/session')
// The export and import of API keys.
jest.unmock('@/lib/encryption')
// The route middleware asks whether start-up is over.
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isReady: () => true,
    waitForReady: async () => true,
    areMigrationsComplete: () => true,
    isPepperResolved: () => true,
    getPhase: () => 'complete',
    getPepperState: () => 'resolved',
    getStructuralProblems: () => [],
    getStartupStop: () => null,
  },
}))

// ES modules only, and nothing here renders Markdown.
jest.mock('@/lib/services/markdown-render-html', () => ({ renderMarkdownToHtml: jest.fn(async (text: string) => text) }))

// A room that is resumed or started queues its turn; nothing here runs one.
jest.mock('@/lib/background-jobs/processor', () => ({
  ...jest.requireActual('@/lib/background-jobs/processor'),
  ensureProcessorRunning: jest.fn(),
}))

// The standing-facts proposal: a model to ask, and what it answers.
jest.mock('@/lib/history/route', () => ({
  ...jest.requireActual('@/lib/history/route'),
  resolveHistoryRoute: jest.fn(async () => ({ selection: {}, uncensoredFallback: null, maxTokens: 100 })),
}))
jest.mock('@/lib/memory/cheap-llm-tasks/core-execution', () => ({
  ...jest.requireActual('@/lib/memory/cheap-llm-tasks/core-execution'),
  executeCheapLLMTask: jest.fn(async () => ({ success: true, result: 'The bridge is down.' })),
}))

import '../../../../helpers/real-instance-mocks'

import { createHash } from 'crypto'

import { startRealInstance, type RealInstance } from '../../../../helpers/real-instance'
import { getRepositories } from '@/lib/repositories/factory'
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id'
import { listArchiveBundleIds } from '@/lib/characters/archive-bundles'
import { archiveCharacter, rehydrateCharacter } from '@/lib/characters/archive-service'
import { applyAutoTitle } from '@/lib/chat/auto-title'
import { rewriteContextSummary, storeFoldedSummaryOnHost } from '@/lib/chat/context-summary'
import { updateHistorySweep } from '@/lib/history/manage'
import { acceptStandingProposal } from '@/lib/history/standing'
import { createHistoryDocument, resolveHistoryStore } from '@/lib/history/store'
import { HISTORY_STANDING_PATH } from '@/lib/history/entry'
import { applyCharacterRewrite } from '@/lib/search-replace/character-plan'
import { POST as postCharacter, PUT as putCharacter } from '@/server/routes/v1/characters/[id]/route'
import { DELETE as deleteChat, PATCH as patchChat, POST as postChat, PUT as putChat } from '@/server/routes/v1/chats/[id]/route'
import { POST as postRoom } from '@/server/routes/v1/chats/[id]/autonomous-room/route'
import { POST as postKeys } from '@/server/routes/v1/api-keys/route'
import { POST as postMessage } from '@/server/routes/v1/chats/[id]/messages/[messageId]/route'
import { POST as postConnections } from '@/server/routes/v1/connection-profiles/route'
import { POST as postConnection } from '@/server/routes/v1/connection-profiles/[id]/route'
import { DELETE as deleteGroup, PUT as putGroup } from '@/server/routes/v1/groups/[id]/route'
import { DELETE as deleteProject, POST as postProject, PUT as putProject } from '@/server/routes/v1/projects/[id]/route'
import { PUT as putTemplate } from '@/server/routes/v1/roleplay-templates/[id]/route'
import { PUT as putTag } from '@/server/routes/v1/tags/[id]/route'

type Route = (req: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>
type AnyRepo = Record<string, (...args: unknown[]) => Promise<unknown>>

let instance: RealInstance
const repos = () => getRepositories()
beforeAll(async () => {
  instance = await startRealInstance('qt-update-row-gone', { template: true })
}, 240_000)
afterAll(async () => { await instance?.stop() })
afterEach(() => { jest.restoreAllMocks() })

let made = 0
const fresh = (word: string) => `${word} ${++made}`
const newCharacter = async (extra: Record<string, unknown> = {}) =>
  (await repos().characters.create({ name: fresh('Ottoline'), ...extra } as never)).id
const character = () => newCharacter()
const tag = async () => (await repos().tags.create({ name: fresh('Tag'), nameLower: fresh('tag'), quickHide: false } as never)).id
const group = async () => (await repos().groups.create({ name: fresh('Guild') } as never)).id
const project = async () => (await repos().projects.create({ name: fresh('Almanac') } as never)).id
const connection = async () => (await repos().connections.create({
  name: fresh('Profile'), provider: 'OLLAMA', modelName: 'plain', baseUrl: 'http://localhost:9', parameters: {}, tags: [],
} as never)).id

const seat = async (displayOrder: number) => ({
  id: crypto.randomUUID(), type: 'CHARACTER', characterId: await character(), controlledBy: 'llm', displayOrder,
  isActive: true, status: 'active', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
})
/** Two seats; the operator speaks for the second. */
const chat = async () => {
  const seats = [await seat(0), await seat(1)]
  return (await repos().chats.create({
    title: fresh('Chat'), tags: [], participants: seats,
    impersonatingParticipantIds: [seats[1].id], activeTypingParticipantId: seats[1].id,
  } as never)).id
}
/** An autonomous room whose run is paused, or in the state given. */
const room = async (extra: Record<string, unknown> = {}) => (await repos().chats.create({
  title: fresh('Room'), tags: [], participants: [await seat(0), await seat(1)],
  chatType: 'autonomous', runState: 'paused', currentRunId: crypto.randomUUID(), ...extra,
} as never)).id
const seatOf = async (chatId: string, index: number) => (await repos().chats.findById(chatId))!.participants[index].id

interface Save {
  what: string
  repo: 'tags' | 'groups' | 'projects' | 'roleplayTemplates' | 'chats' | 'characters' | 'connections'
  table: string
  method: string
  make: () => Promise<string>
  route: Route
  verb?: 'PUT' | 'POST' | 'PATCH' | 'DELETE'
  action?: string
  body?: Record<string, unknown> | ((id: string) => Promise<Record<string, unknown>>)
  /** Which call of the method is the one that finds nothing, by the last thing it is given. All of them when absent. */
  when?: (patch: Record<string, unknown>) => boolean
  /** What a save that went through answers; 200 when absent. */
  ok?: number
  /** The route has a catch of its own, which answers 500 for every failure. */
  ownCatch?: true
}

const onCharacter = { repo: 'characters', table: 'characters', method: 'update', make: character, route: postCharacter as Route } as const
const onChat = { repo: 'chats', table: 'chats', method: 'update', make: chat, route: postChat as Route } as const
const onProject = { repo: 'projects', table: 'projects', method: 'update', make: project, route: postProject as Route } as const
const onGroup = { repo: 'groups', table: 'groups', method: 'update', make: group, route: putGroup as Route } as const
const onConnection = { repo: 'connections', table: 'connection_profiles', make: connection, route: postConnection as Route } as const
const onRoom = { ...onChat, make: room, route: postRoom as Route, ownCatch: true } as const
const byTag = async () => ({ tagId: await tag() })
const byCharacter = async () => ({ characterId: await character() })
const byChat = async () => ({ chatId: await chat() })
/** A chat that is in the project the request names. */
const byChatIn = async (projectId: string) => {
  const chatId = await chat()
  await repos().chats.update(chatId, { projectId })
  return { chatId }
}

const SAVES: Save[] = [
  { what: 'a tag', repo: 'tags', table: 'tags', method: 'update', route: putTag as Route, body: { quickHide: true }, make: tag },
  { ...onGroup, what: 'a group', body: { description: 'Changed.' } },
  {
    what: 'a roleplay template', repo: 'roleplayTemplates', table: 'roleplay_templates', method: 'update', route: putTemplate as Route, body: { description: 'Changed.' },
    make: async () => (await repos().roleplayTemplates.create({ name: fresh('Marks'), systemPrompt: 'Write.', isBuiltIn: false } as never)).id,
  },

  { ...onCharacter, what: 'a character', route: putCharacter as Route, body: { title: 'Changed' } },
  { ...onCharacter, what: 'a portrait', action: 'avatar', body: { imageId: null } },
  { ...onCharacter, what: 'a favorite', method: 'setFavorite', action: 'favorite' },
  { ...onCharacter, what: 'who controls a character', method: 'setControlledBy', action: 'toggle-controlled-by' },
  { ...onCharacter, what: 'who answers asides', method: 'setCanBeCarina', action: 'toggle-carina' },
  { ...onCharacter, what: 'a tag on a character', method: 'addTag', action: 'add-tag', body: byTag, ok: 201 },
  { ...onCharacter, what: 'a tag taken off a character', method: 'removeTag', action: 'remove-tag', body: byTag },
  { ...onCharacter, what: 'a default partner', action: 'set-default-partner', body: async () => ({ partnerId: await newCharacter({ controlledBy: 'user' }) }) },

  { ...onChat, what: 'a chat', route: putChat as Route, body: { chat: { title: 'Changed' } } },
  { ...onChat, what: 'a tag on a chat', method: 'addTag', action: 'add-tag', body: byTag, ok: 201 },
  { ...onChat, what: 'a tag taken off a chat', method: 'removeTag', action: 'remove-tag', body: byTag },
  { ...onChat, what: 'whose turn was last', route: patchChat as Route, verb: 'PATCH', action: 'turn', body: { lastTurnParticipantId: null } },
  { ...onChat, what: 'a nudge', action: 'turn-nudge', body: async (id) => ({ participantId: await seatOf(id, 0) }) },
  { ...onChat, what: 'the tools of a chat', action: 'update-tool-settings', body: { disabledTools: [], disabledToolGroups: [] } },
  { ...onChat, what: 'the agent mode of a chat', action: 'toggle-agent-mode', body: { enabled: true } },
  { ...onChat, what: 'the avatars of a chat', action: 'toggle-avatar-generation', ownCatch: true },
  { ...onChat, what: 'a classification to be made again', action: 'reclassify-danger', ownCatch: true, make: async () => { await connection(); return chat() } },
  { ...onChat, what: 'the scenario of a chat', action: 'scenario', body: { scenario: 'A ferry at dusk.' } },
  { ...onChat, what: 'the state of a chat', route: putChat as Route, action: 'set-state', verb: 'PUT', body: { state: { lamps: 2 } } },
  { ...onChat, what: 'a chat whose state is cleared', route: deleteChat as Route, action: 'reset-state', verb: 'DELETE', ownCatch: true },
  { ...onChat, what: 'a character taken over', method: 'addImpersonation', action: 'impersonate', body: async (id) => ({ participantId: await seatOf(id, 0) }) },
  {
    ...onChat, what: 'a character handed back', method: 'removeImpersonation', route: deleteChat as Route, verb: 'DELETE', action: 'stop-impersonate',
    body: async (id) => ({ participantId: await seatOf(id, 1) }),
  },
  {
    ...onChat, what: 'the profile of a character handed back', method: 'updateParticipant', route: deleteChat as Route, verb: 'DELETE', action: 'stop-impersonate',
    body: async (id) => ({ participantId: await seatOf(id, 1), newConnectionProfileId: await connection() }),
  },
  {
    ...onChat, what: 'a seat given to the operator', action: 'update-participant', when: (patch) => 'impersonatingParticipantIds' in patch,
    body: async (id) => ({ participantId: await seatOf(id, 0), controlledBy: 'user' }),
  },
  {
    ...onChat, what: 'a seat given back to the model', action: 'update-participant', when: (patch) => 'impersonatingParticipantIds' in patch,
    body: async (id) => ({ participantId: await seatOf(id, 1), controlledBy: 'llm' }),
  },
  {
    ...onChat, what: 'the status of a seat', method: 'updateParticipant', action: 'update-participant', when: (patch) => 'removedAt' in patch,
    body: async (id) => ({ participantId: await seatOf(id, 0), status: 'silent' }),
  },
  {
    ...onChat, what: 'a seat set aside', method: 'updateParticipant', action: 'update-participant', when: (patch) => 'status' in patch,
    body: async (id) => ({ participantId: await seatOf(id, 0), isActive: false }),
  },
  {
    ...onChat, what: 'a newcomer', method: 'addParticipant', action: 'add-participant', ok: 201,
    body: async () => ({ type: 'CHARACTER', characterId: await character(), controlledBy: 'user' }),
  },
  {
    ...onChat, what: 'the tags a newcomer brings', action: 'add-participant', ok: 201, when: (patch) => 'tags' in patch,
    body: async () => ({ type: 'CHARACTER', characterId: await newCharacter({ tags: [await tag()] }), controlledBy: 'user' }),
  },
  {
    ...onChat, what: 'a character taken out who was spoken for', action: 'remove-participant',
    when: (patch) => 'impersonatingParticipantIds' in patch && !('participants' in patch),
    body: async (id) => ({ participantId: await seatOf(id, 1) }),
  },
  {
    ...onChat, what: 'who the operator speaks for, for a seat not taken yet', action: 'set-active-speaker',
    make: async () => (await repos().chats.create({
      title: fresh('Chat'), tags: [], participants: [await seat(0), { ...(await seat(1)), controlledBy: 'user' }],
    } as never)).id,
    body: async (id) => ({ participantId: await seatOf(id, 1) }), when: (patch) => 'impersonatingParticipantIds' in patch,
  },

  { ...onRoom, what: 'a room that is paused', action: 'pause', make: () => room({ runState: 'running' }) },
  { ...onRoom, what: 'a room that is stopped', action: 'stop' },
  { ...onRoom, what: 'a room that is resumed', action: 'resume' },
  { ...onRoom, what: 'a room whose run is started', action: 'start', make: () => room({ runState: 'idle', currentRunId: null }) },
  { ...onRoom, what: 'the settings of a room', action: 'update-settings', body: { budgetMaxTurns: 12 } },

  { ...onProject, what: 'a character in a project', action: 'add-character', body: byCharacter },
  { ...onProject, what: 'a character taken out of a project', route: deleteProject as Route, verb: 'DELETE', action: 'remove-character', body: byCharacter },
  { ...onProject, what: 'the tools of a project', action: 'update-tool-settings', body: { defaultDisabledTools: [], defaultDisabledToolGroups: [] } },
  { ...onProject, what: 'the state of a project', route: putProject as Route, verb: 'PUT', action: 'set-state', body: { state: { lamps: 2 } } },
  { ...onProject, repo: 'chats', table: 'chats', what: 'a chat in a project', action: 'add-chat', body: byChat },
  { ...onProject, repo: 'chats', table: 'chats', what: 'a chat taken out of a project', route: deleteProject as Route, verb: 'DELETE', action: 'remove-chat', body: byChatIn },
  { ...onGroup, what: 'a group whose state is cleared', route: deleteGroup as Route, verb: 'DELETE', action: 'reset-state', ownCatch: true },

  { ...onConnection, what: 'a tag on a connection profile', method: 'addTag', action: 'add-tag', body: byTag, ok: 201 },
  { ...onConnection, what: 'a tag taken off a connection profile', method: 'removeTag', action: 'remove-tag', body: byTag },
]

describe.each(SAVES)('saving $what', ({ repo, table, method, make, route, verb, action, body, when, ok = 200, ownCatch }) => {
  const request = async () => {
    const id = await make()
    const sent = JSON.stringify(typeof body === 'function' ? await body(id) : body ?? {})
    return () => route(
      new Request(`http://localhost/api/v1/x/${id}${action ? `?action=${action}` : ''}`, {
        method: verb ?? (action ? 'POST' : 'PUT'), headers: { 'content-type': 'application/json' }, body: sent,
      }),
      { params: Promise.resolve({ id }) },
    )
  }
  const door = () => repos()[repo] as unknown as AnyRepo
  /** Stand in for the method, at the call the case is about. */
  const instead = (answer: (real: () => Promise<unknown>) => Promise<unknown>) => {
    const real = door()[method].bind(door())
    let met = 0
    jest.spyOn(door(), method).mockImplementation(async (...args) => {
      const through = () => real(...args)
      if (when && !when(args.filter((arg) => arg !== undefined).at(-1) as Record<string, unknown>)) return through()
      met++
      return answer(through)
    })
    return () => met
  }

  it('goes through', async () => {
    expect((await (await request())()).status).toBe(ok)
  })

  it('answers 404 when the row has gone since', async () => {
    const save = await request()
    const met = instead(async () => null)
    expect((await save()).status).toBe(404)
    expect(met()).toBeGreaterThan(0)
  })

  it('is an error when the row can no longer be read', async () => {
    const save = await request()
    let mend: (() => void) | null = null
    instead(async (real) => {
      mend ??= instance.breakTable(table)
      return real()
    })
    try {
      const response = await save()
      expect(response.status).toBe(ownCatch ? 500 : 503)
      if (!ownCatch) expect(await response.json()).toMatchObject({ code: 'READ_FAILED' })
    } finally {
      (mend as (() => void) | null)?.()
    }
  })
})

describe('a room that has gone', () => {
  it.each(['resume', 'start'])('has no turn queued for it by %s', async (action) => {
    const id = action === 'resume' ? await room() : await room({ runState: 'idle', currentRunId: null })
    jest.spyOn(repos().chats, 'update').mockResolvedValue(null)
    const response = await (postRoom as Route)(
      new Request(`http://localhost/api/v1/chats/${id}/autonomous-room?action=${action}`, { method: 'POST' }), { params: Promise.resolve({ id }) },
    )
    expect(response.status).toBe(404)
    expect(await repos().backgroundJobs.findPendingForChat(id)).toEqual([])
  })
})

describe('other callers of an update', () => {
  const post = (handler: unknown, action: string, body: unknown, params: Record<string, string> = {}) =>
    (handler as (req: Request, ctx: unknown) => Promise<Response>)(
      new Request(`http://localhost/api/v1/x?action=${action}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      { params: Promise.resolve(params) },
    )

  it('a character that has gone is not reported as archived, and its bundle is not kept', async () => {
    const id = await character()
    const before = await listArchiveBundleIds()
    const updates = jest.spyOn(repos().characters, 'update').mockResolvedValue(null)
    await expect(archiveCharacter(SINGLE_USER_ID, id)).rejects.toMatchObject({ code: 'ROW_GONE' })
    expect(updates).toHaveBeenCalled()
    expect(await listArchiveBundleIds()).toEqual(before)
  })

  it('a character that has gone is not reported as woken', async () => {
    const id = await character()
    await archiveCharacter(SINGLE_USER_ID, id)
    jest.spyOn(repos().characters, 'update').mockResolvedValue(null)
    await expect(rehydrateCharacter(SINGLE_USER_ID, id)).rejects.toMatchObject({ code: 'ROW_GONE' })
  })

  it('a title is not reported as set on a chat that has gone', async () => {
    const chatId = await chat()
    jest.spyOn(repos().chats, 'update').mockResolvedValue(null)
    const title = { userId: SINGLE_USER_ID, chatId, chatSettings: null, source: 'regenerate' } as const
    expect(await applyAutoTitle({ ...title, title: 'The Night Ferry' } as never)).toBe('missing')
    // A title that is the same, with something else to save beside it.
    const same = (await repos().chats.findById(chatId))!.title
    expect(await applyAutoTitle({ ...title, title: same, clearManualRename: true } as never)).toBe('missing')
  })

  it('a summary is not reported as stored or rewritten on a chat that has gone', async () => {
    const chatId = await chat()
    await repos().chats.update(chatId, { contextSummary: 'The ferry left.', summaryAnchorMessageIds: [crypto.randomUUID()], lastSummaryTurn: 1 } as never)
    const gone = jest.spyOn(repos().chats, 'update').mockResolvedValue(null)
    expect(await storeFoldedSummaryOnHost({
      chatId, summary: 'The ferry came back.', expectedGeneration: 0, summaryAnchorMessageIds: [],
      coveredLinesDigest: createHash('sha256').digest('hex'), lastSummaryTurn: 2,
    })).toEqual({ stored: false, reason: 'chat-gone' })
    expect(await rewriteContextSummary(chatId, (text) => text.replace('ferry', 'barge'))).toBe(false)
    expect(gone).toHaveBeenCalledTimes(2)
  })

  it('a character is not reported as rewritten when it went before its scenario or prompt was', async () => {
    const plan = { update: {}, scenarios: [], systemPrompts: [] }
    const nothing = { id: crypto.randomUUID(), content: 'The barge.' }
    const id = crypto.randomUUID()
    expect(await applyCharacterRewrite(repos(), id, { ...plan, scenarios: [{ ...nothing, title: 'Dusk' }] } as never)).toBe(false)
    expect(await applyCharacterRewrite(repos(), id, { ...plan, systemPrompts: [{ ...nothing, name: 'Main' }] } as never)).toBe(false)
  })

  it('a profile that has gone is not counted as put in order', async () => {
    const [first, second] = [await connection(), await connection()]
    const update = repos().connections.update.bind(repos().connections)
    jest.spyOn(repos().connections, 'update').mockImplementation(async (id, patch) => (id === first ? null : update(id, patch)))
    const order = [{ id: first, sortIndex: 1 }, { id: second, sortIndex: 2 }]
    expect(await (await post(postConnections, 'reorder', { order })).json()).toMatchObject({ updated: 1 })
  })

  it('an API key that has gone is not counted as replaced', async () => {
    await repos().connections.createApiKey({ provider: 'OPENAI', label: 'Lamp room', key_value: 'made-up-value', isActive: true } as never)
    const passphrase = 'the lamps are lit'
    const file = await (await post(postKeys, 'export', { passphrase })).json()
    expect(file).toMatchObject({ format: 'quilltap-apikeys' })
    const replace = async () => (await post(postKeys, 'import', { file, passphrase, duplicateHandling: 'replace' })).json()
    expect(await replace()).toMatchObject({ replaced: 1, errors: [] })
    jest.spyOn(repos().connections, 'updateApiKey').mockResolvedValue(null)
    expect(await replace()).toMatchObject({ replaced: 0, errors: [expect.stringContaining('Lamp room')] })
  })

  it.each(['cancel-external-turn', 'resolve-external-turn'])('%s says so when the chat has gone', async (action) => {
    const id = await chat()
    const messageId = crypto.randomUUID()
    await repos().chats.addMessage(id, {
      id: messageId, type: 'message', role: 'ASSISTANT', content: '', attachments: [], createdAt: '2026-01-01T00:00:00.000Z',
      participantId: await seatOf(id, 0), pendingExternalPrompt: 'What next?',
    } as never)
    jest.spyOn(repos().chats, 'update').mockResolvedValue(null)
    expect((await post(postMessage, action, { replyContent: 'The tide turned.' }, { id, messageId })).status).toBe(404)
  })

  const history = async (groupId: string) => (await repos().histories.upsertForOwner('group', groupId, () => ({
    ownerKind: 'group', ownerId: groupId, sweepEnabled: false, sourceProjectIds: [], sweepFrom: '2026-01-01T00:00:00.000Z', lastSweptAt: null,
  }) as never)).row

  it('a standing-facts proposal that has gone is not reported as proposed again', async () => {
    const row = await history(await group())
    const store = (await resolveHistoryStore(row, { ensure: true }))!
    // The file has been written since the proposal was made for an empty one.
    expect(await createHistoryDocument(store.mountPointId, HISTORY_STANDING_PATH, 'The bridge stands.')).toBe(true)
    const propose = async () => (await repos().historyFilings.create({
      historyId: row.id, kind: 'standing-proposal', origin: 'sweep', leads: [], sources: [], itemCount: 0, facts: ['The bridge is down.'],
      proposedText: 'The bridge is down.', baseMtime: null, status: 'pending', filedAt: '2026-01-02T00:00:00.000Z', settledAt: null,
    } as never)).id
    expect(await acceptStandingProposal(await propose())).toMatchObject({ status: 'reproposed' })

    const gone = await propose()
    jest.spyOn(repos().historyFilings, 'update').mockResolvedValueOnce(null)
    expect(await acceptStandingProposal(gone)).toMatchObject({ status: 'failed' })
  })

  it('the settings of a history that has gone are not reported as saved', async () => {
    const groupId = await group()
    const row = await history(groupId)
    expect(await updateHistorySweep('group', groupId, { sweepEnabled: true })).toMatchObject({ id: row.id, sweepEnabled: true })
    jest.spyOn(repos().histories, 'update').mockResolvedValueOnce(null)
    await expect(updateHistorySweep('group', groupId, { sweepEnabled: false })).rejects.toMatchObject({ status: 404 })
  })
})
