/**
 * Importing Inform rows: every reference is checked, and a row that cannot be
 * resolved never lands.
 *
 * An Inform row points at four things — the chat, one of its seats, the Host
 * message that recorded the post, and (once consumed) the assistant message
 * that carried it. Chat ids are remapped; participant and message ids are
 * carried verbatim by `chats.create` / `insertTranscript`, which is precisely why
 * they have to be *verified* rather than trusted: a chat the conflict strategy
 * skipped, or a message whose insert warned and continued, leaves a hole.
 *
 * The rules under test:
 *   - a missing seat drops the row (an inform aimed at nobody sits pending
 *     forever)
 *   - a missing record message drops the row (a transcript pointer into empty
 *     space is a lie)
 *   - a missing `consumedByMessageId` only nulls that field: the row is still
 *     a real historical inform, it simply loses its swipe anchor
 *   - a chat that got new message ids gets new batch ids; one that kept its
 *     ids keeps them
 */

import { createMockExportManifest, generateId } from '../fixtures/test-factories'

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}))

// An overwrite runs in a transaction; the repositories here are stubs.
jest.mock('@/lib/database/manager', () => ({
  ...jest.requireActual('@/lib/database/manager'),
  withTransaction: (work: () => unknown) => work(),
}))

const moduleLoggerWarn = jest.fn()
jest.mock('@/lib/logger', () => ({
  logger: {
    child: jest.fn().mockReturnValue({
      debug: jest.fn(),
      info: jest.fn(),
      warn: (...args: unknown[]) => moduleLoggerWarn(...args),
      error: jest.fn(),
    }),
  },
}))

import { executeImport } from '@/lib/import/quilltap-import-service'
import { remapChatInform, remapDeliveryInforms } from '@/lib/import/quilltap-import/reconcile'
import { writeChatSidecars } from '@/lib/import/quilltap-import/import-chat-sidecars'
import { getRepositories } from '@/lib/repositories/factory'
import { fakeRepositories } from '../../../helpers/fake-repositories'
import { insertTranscriptOver } from '../../../helpers/insert-transcript'
import { plainRepositoryMocks } from '../../../helpers/plain-repository-mocks'

/** Every method you touch exists and resolves to null. */
function repoStub(overrides: Record<string, unknown> = {}) {
  const cache = new Map<string, unknown>()
  return new Proxy(overrides, {
    get(target, prop: string) {
      if (prop in target) return (target as Record<string, unknown>)[prop]
      if (!cache.has(prop)) cache.set(prop, jest.fn().mockResolvedValue(null))
      return cache.get(prop)
    },
  })
}

const OLD_CHAT_ID = 'chat-from-the-other-instance'
const NEW_CHAT_ID = 'chat-freshly-minted-here'
const ALICE = 'participant-alice'
const BOB = 'participant-bob'
const RECORD_MESSAGE_ID = 'msg-host-record'
const ASSISTANT_MESSAGE_ID = 'msg-alice-replied'

function inform(overrides: Record<string, unknown> = {}) {
  return {
    id: generateId(),
    chatId: OLD_CHAT_ID,
    batchId: 'batch-1',
    participantId: ALICE,
    contentMarkdown: 'You notice the clock has stopped.',
    recordMessageId: RECORD_MESSAGE_ID,
    createdAt: '2026-09-19T21:14:00.000Z',
    updatedAt: '2026-09-19T21:14:00.000Z',
    consumedAt: null,
    consumedByMessageId: null,
    ...overrides,
  }
}

describe('executeImport — chat informs', () => {
  const testUserId = generateId()

  let informsCreate: jest.Mock
  let updateMessage: jest.Mock
  /** Messages as `insertTranscript` received them — under their reminted ids. */
  let addedMessages: Array<{ id: string }>
  const landedId = (index: number) => addedMessages[index].id

  /**
   * The destination chat as it exists after `importChats`: Alice and Bob in
   * their seats, the Host record and Alice's reply in the transcript.
   */
  function primeRepos({ chatAlreadyHere = false } = {}) {
    addedMessages = []
    const createdChat = {
      id: NEW_CHAT_ID,
      participants: [{ id: ALICE }, { id: BOB }],
    }
    updateMessage = jest.fn(async (_chatId: string, id: string, patch: object) => ({ id, ...patch }))
    const existing = new Map<string, unknown>([[NEW_CHAT_ID, createdChat]])
    if (chatAlreadyHere) existing.set(OLD_CHAT_ID, { ...createdChat, id: OLD_CHAT_ID })
    const chatsRepo = repoStub({
      findById: jest.fn(async (id: string) => existing.get(id) ?? null),
      create: jest.fn(async (data: Record<string, unknown>, options?: { id?: string }) => {
        const chat = { ...data, id: options?.id ?? NEW_CHAT_ID }
        existing.set(chat.id, chat)
        return chat
      }),
      updateMessage,
      insertTranscript: insertTranscriptOver((_chatId, message) => { addedMessages.push(message) }, { validate: false }),
      getMessages: jest.fn(async () => addedMessages),
    })

    const userRepos = new Proxy({} as Record<string, unknown>, {
      get(_t, prop: string) {
        if (prop === 'chats') return chatsRepo
        return repoStub()
      },
    })

    informsCreate = jest.fn(async (data: Record<string, unknown>) => ({ ...data, id: generateId() }))
    const globalRepos = new Proxy({} as Record<string, unknown>, {
      get(_t, prop: string) {
        if (prop === 'chatInforms') return repoStub({ create: informsCreate })
        return repoStub()
      },
    })

    ;(getRepositories as jest.Mock).mockReturnValue(plainRepositoryMocks(globalRepos, userRepos))
  }

  function archive(chatInforms: unknown[]) {
    return {
      manifest: createMockExportManifest({ exportType: 'chats' }),
      data: {
        chats: [
          {
            id: OLD_CHAT_ID,
            userId: 'someone-else',
            title: 'The Stopped Clock',
            participants: [{ id: ALICE }, { id: BOB }],
            tags: [],
            messages: [
              { id: RECORD_MESSAGE_ID, type: 'message' },
              { id: ASSISTANT_MESSAGE_ID, type: 'message' },
            ],
            createdAt: '2026-09-19T21:00:00.000Z',
            updatedAt: '2026-09-19T21:20:00.000Z',
          },
        ],
        chatInforms,
      },
    }
  }

  async function run(chatInforms: unknown[]) {
    return executeImport(testUserId, archive(chatInforms) as never, {
      conflictStrategy: 'duplicate',
      includeMemories: false,
      includeRelatedEntities: true,
    })
  }

  beforeEach(() => {
    jest.clearAllMocks()
    moduleLoggerWarn.mockClear()
    primeRepos()
  })

  it('creates the row against the remapped chat id', async () => {
    const result = await run([inform({ participantId: ALICE })])

    expect(result.success).toBe(true)
    expect(result.imported.chatInforms).toBe(1)
    expect(informsCreate).toHaveBeenCalledTimes(1)
    expect(informsCreate.mock.calls[0][0]).toMatchObject({
      chatId: NEW_CHAT_ID,
      participantId: ALICE,
      recordMessageId: landedId(0),
      contentMarkdown: 'You notice the clock has stopped.',
    })
    // The chat landed under a fresh id, so its messages were reminted and the
    // record pointer followed (bug 228).
    expect(landedId(0)).not.toBe(RECORD_MESSAGE_ID)
  })

  it('keeps a consumed row with its swipe anchor', async () => {
    await run([
      inform({
        consumedAt: '2026-09-19T21:16:00.000Z',
        consumedByMessageId: ASSISTANT_MESSAGE_ID,
      }),
    ])

    expect(informsCreate.mock.calls[0][0]).toMatchObject({
      consumedAt: '2026-09-19T21:16:00.000Z',
      consumedByMessageId: landedId(1),
    })
  })

  it('drops a row whose participant is not a seat in the chat, with a warning', async () => {
    const result = await run([inform({ participantId: 'participant-who-never-arrived' })])

    expect(informsCreate).not.toHaveBeenCalled()
    expect(result.imported.chatInforms).toBe(0)
    expect(result.warnings.some((w) => w.includes('participant-who-never-arrived'))).toBe(true)
    expect(
      moduleLoggerWarn.mock.calls.some(
        ([message]) => message === 'Dropped imported inform with an unresolvable reference'
      )
    ).toBe(true)
  })

  it('drops a row whose Host record message is gone, with a warning', async () => {
    const result = await run([inform({ recordMessageId: 'msg-that-never-landed' })])

    expect(informsCreate).not.toHaveBeenCalled()
    expect(result.warnings.some((w) => w.includes('msg-that-never-landed'))).toBe(true)
  })

  it('keeps a row whose consumedByMessageId is gone, nulling only that field', async () => {
    const result = await run([
      inform({
        consumedAt: '2026-09-19T21:16:00.000Z',
        consumedByMessageId: 'msg-that-never-landed',
      }),
    ])

    expect(result.imported.chatInforms).toBe(1)
    expect(informsCreate.mock.calls[0][0]).toMatchObject({
      consumedAt: '2026-09-19T21:16:00.000Z',
      consumedByMessageId: null,
    })
  })

  it('imports the good rows of a batch and drops only the bad ones', async () => {
    const result = await run([
      inform({ participantId: ALICE }),
      inform({ participantId: BOB }),
      inform({ participantId: 'participant-who-never-arrived' }),
    ])

    expect(result.imported.chatInforms).toBe(2)
    expect(informsCreate).toHaveBeenCalledTimes(2)
  })

  // #1023: a waiting Courier message records which informs its bundle carried,
  // and every imported inform gets a new id.
  describe('a Courier turn waiting for its reply', () => {
    // A readable row: an overwrite refuses a transcript with none.
    const PARKED_MESSAGE_ID = generateId()
    const mailAlertsOwed = { vaultId: generateId(), paths: ['Mail/letter.md'] }

    function runParked(
      chatInforms: unknown[] | undefined,
      informRowIds: string[],
      options: Record<string, unknown> = {},
      stillParked?: string[]
    ) {
      const bundle = archive(chatInforms ?? [])
      if (!chatInforms) delete (bundle.data as { chatInforms?: unknown }).chatInforms
      bundle.data.chats[0].messages.push({
        id: PARKED_MESSAGE_ID,
        type: 'message',
        role: 'ASSISTANT',
        content: '',
        attachments: [],
        createdAt: '2026-09-19T21:18:00.000Z',
        pendingExternalPrompt: '# The Stopped Clock',
        pendingExternalDelivery: { informRowIds, mailAlertsOwed, ...(stillParked && { stillParked }) },
      } as never)
      return executeImport(testUserId, bundle as never, {
        conflictStrategy: 'duplicate',
        includeMemories: false,
        includeRelatedEntities: true,
        ...options,
      } as never)
    }
    const createdInformId = async (index: number) =>
      ((await informsCreate.mock.results[index].value) as { id: string }).id

    it('names the new informs in a duplicate, and keeps the letters owed', async () => {
      const first = inform()
      const second = inform()
      await runParked([first, second], [second.id, first.id])

      expect(updateMessage.mock.calls).toEqual([
        [
          NEW_CHAT_ID,
          landedId(2),
          {
            pendingExternalDelivery: {
              informRowIds: [await createdInformId(1), await createdInformId(0)],
              mailAlertsOwed,
            },
          },
        ],
      ])
      expect(landedId(2)).not.toBe(PARKED_MESSAGE_ID)
    })

    it("keeps the other seats' waiting turns under the ids they landed with", async () => {
      const row = inform()
      await runParked([row], [row.id], {}, [ASSISTANT_MESSAGE_ID])

      const { stillParked } = updateMessage.mock.calls[0][2].pendingExternalDelivery
      expect(stillParked).toEqual([landedId(1)])
      expect(stillParked).not.toEqual([ASSISTANT_MESSAGE_ID])
    })

    it.each([
      ['preserving ids', false, { preserveIds: true }],
      ['overwriting', true, { conflictStrategy: 'overwrite' }],
    ])('names the new informs in a chat that keeps its id (%s)', async (_label, chatAlreadyHere, options) => {
      primeRepos({ chatAlreadyHere })
      const row = inform()
      await runParked([row], [row.id], options)

      expect(updateMessage.mock.calls).toEqual([
        [
          OLD_CHAT_ID,
          PARKED_MESSAGE_ID,
          { pendingExternalDelivery: { informRowIds: [await createdInformId(0)], mailAlertsOwed } },
        ],
      ])
    })

    it('leaves out an inform that did not land', async () => {
      const lost = inform({ participantId: 'participant-who-never-arrived' })
      const kept = inform()
      await runParked([lost, kept], [lost.id, kept.id])

      expect(updateMessage.mock.calls[0][2].pendingExternalDelivery.informRowIds).toEqual([
        await createdInformId(0),
      ])
    })

    it('drops ids that name nothing when the bundle carries no informs', async () => {
      await runParked(undefined, ['inform-left-behind'])

      expect(updateMessage.mock.calls[0][2]).toEqual({
        pendingExternalDelivery: { informRowIds: [], mailAlertsOwed },
      })
    })

    it('does not touch the messages of a chat the import skipped', async () => {
      primeRepos({ chatAlreadyHere: true })
      const row = inform()
      await runParked([row], [row.id], { conflictStrategy: 'skip' })

      expect(informsCreate).not.toHaveBeenCalled()
      expect(updateMessage).not.toHaveBeenCalled()
    })

    it('warns and carries on when the message cannot be rewritten', async () => {
      updateMessage.mockRejectedValueOnce(new Error('disk on holiday'))
      const row = inform()
      const result = await runParked([row], [row.id])

      expect(result.success).toBe(true)
      expect(result.warnings.some((w) => w.includes('waiting Courier turn'))).toBe(true)
    })
  })
})

describe('remapChatInform', () => {
  const idMaps = { chats: new Map([[OLD_CHAT_ID, NEW_CHAT_ID]]), messages: new Map() } as never

  const known = {
    participantIds: new Set([ALICE]),
    messageIds: new Set([RECORD_MESSAGE_ID, ASSISTANT_MESSAGE_ID]),
    newBatchIds: new Map<string, string>(),
  }

  it('rewrites the chat id and leaves a null record pointer alone', () => {
    const result = remapChatInform(inform({ recordMessageId: null }) as never, idMaps, known)

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.data.chatId).toBe(NEW_CHAT_ID)
    expect(result.data.recordMessageId).toBeNull()
    expect(result.consumedByMessageIdCleared).toBe(false)
  })

  it('falls back to the row-s own chat id when the map has no entry', () => {
    const result = remapChatInform(
      inform({ chatId: 'chat-preserved-ids' }) as never,
      idMaps,
      known
    )

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.data.chatId).toBe('chat-preserved-ids')
  })

  it('carries a standing flag through, and reads a bundle without one as one-shot', () => {
    const standing = remapChatInform(inform({ permanent: true }) as never, idMaps, known)
    const legacy = remapChatInform(inform() as never, idMaps, known)

    expect(standing.ok && standing.data.permanent).toBe(true)
    expect(legacy.ok && legacy.data.permanent).toBe(false)
  })

  it('reports the missing seat rather than guessing one', () => {
    const result = remapChatInform(inform({ participantId: BOB }) as never, idMaps, known)

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.reason).toContain(BOB)
  })
})

describe('the batch ids of imported informs', () => {
  const OTHER_CHAT_ID = 'another-chat-in-the-file'

  /** Write the informs of chats that are in already; `copies` got new ids, chat and messages. */
  async function batchIdsWritten(rows: Array<Record<string, unknown>>, copies: string[]) {
    const repos = fakeRepositories({
      chats: {
        findById: jest.fn(async (id: string) => ({ id, participants: [{ id: ALICE }, { id: BOB }] }) as never),
        getMessages: jest.fn(async () => []),
      },
      chatInforms: { create: jest.fn(async (data: object) => ({ ...data, id: generateId() }) as never) },
    })
    const chatIds = [...new Set(rows.map((row) => row.chatId as string))]
    await writeChatSidecars({
      data: { chatInforms: rows } as never,
      chats: chatIds.map((id) => ({ id, messages: [] })) as never,
      idMaps: {
        chats: new Map(chatIds.map((id) => [id, copies.includes(id) ? `copy-of-${id}` : id])),
        messages: new Map(copies.map((id) => [id, new Map()])),
      } as never,
      repos: repos.container,
      warnings: [],
      replacing: false,
    }, ['chatInforms'])
    return repos.mocks.chatInforms.create.mock.calls.map(([data]) => data.batchId)
  }
  const pending = (overrides: Record<string, unknown>) => inform({ recordMessageId: null, ...overrides })

  it('gives the rows of a duplicate one new batch id for each batch', async () => {
    const [alice, other, bob] = await batchIdsWritten([
      pending({ participantId: ALICE }),
      pending({ participantId: ALICE, batchId: 'batch-2' }),
      pending({ participantId: BOB }),
    ], [OLD_CHAT_ID])

    expect(alice).toBe(bob)
    expect(other).not.toBe(alice)
    expect(['batch-1', 'batch-2']).not.toContain(alice)
    expect(['batch-1', 'batch-2']).not.toContain(other)
  })

  it('keeps the batch id of an overwritten chat', async () => {
    expect(await batchIdsWritten([
      pending({ participantId: ALICE }),
      pending({ participantId: BOB }),
    ], [])).toEqual(['batch-1', 'batch-1'])
  })

  it('parts two chats of one file that hold the same batch id', async () => {
    const [first, second] = await batchIdsWritten([
      pending({}),
      pending({ chatId: OTHER_CHAT_ID }),
    ], [OLD_CHAT_ID, OTHER_CHAT_ID])

    expect(first).not.toBe(second)
  })

  it('leaves a damaged batch id for the schema to refuse', async () => {
    expect(await batchIdsWritten([
      pending({ batchId: undefined }),
      pending({ batchId: 7 }),
    ], [OLD_CHAT_ID])).toEqual([undefined, 7])
  })
})

describe('remapDeliveryInforms', () => {
  it('has nothing to rewrite when no inform was carried', () => {
    const informIds = new Map([['old', 'new']])
    const mailAlertsOwed = { vaultId: 'vault-alice', paths: ['Mail/letter.md'] }

    expect(remapDeliveryInforms(null, informIds)).toBeNull()
    expect(remapDeliveryInforms(undefined, informIds)).toBeNull()
    expect(remapDeliveryInforms({ informRowIds: [], mailAlertsOwed }, informIds)).toBeNull()
  })
})
