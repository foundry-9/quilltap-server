import { describe, expect, it, jest, beforeEach } from '@jest/globals'

// Nobody here wears a disguise; the container this suite hands in is not the one the ledger is read from.
jest.mock('@/lib/disguises/ledger-loader', () => ({
  loadDisguiseLedger: async () => jest.requireActual<typeof import('@/lib/disguises/ledger')>('@/lib/disguises/ledger').EMPTY_DISGUISE_LEDGER,
}))
jest.mock('@/lib/logger', () => ({
  logger: (() => { const l: Record<string, unknown> = { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() }; l.child = jest.fn(() => l); return l })(),
}))

jest.mock('@/lib/api/middleware', () => ({
  enrichWithDefaultImage: jest.fn(),
  enrichWithApiKey: jest.fn(),
}))

jest.mock('@/lib/services/host-notifications/writer', () => ({
  postHostAddAnnouncement: jest.fn(),
  postHostStatusChangeAnnouncement: jest.fn(),
  postHostRemoveAnnouncement: jest.fn(),
  postHostSilentModeAnnouncement: jest.fn(),
  postHostJoinScenarioAnnouncement: jest.fn(),
}))

jest.mock('@/lib/services/prospero-notifications/writer', () => ({
  postProsperoConnectionProfileChangeAnnouncement: jest.fn(),
}))

jest.mock('@/lib/services/dangerous-content/manual-flip', () => ({
  applyConciergeFlip: jest.fn(),
}))

const compileAllIdentityStacks = jest.fn()
const compileIdentityStackForParticipant = jest.fn()
jest.mock('@/lib/services/system-prompt-compiler/compiler', () => ({
  compileAllIdentityStacks: (...args: unknown[]) => compileAllIdentityStacks(...args),
  compileIdentityStackForParticipant: (...args: unknown[]) => compileIdentityStackForParticipant(...args),
}))

const { handleParticipantUpdate } = require('@/server/routes/v1/chats/[id]/helpers')

describe('handleParticipantUpdate — controlledBy patch (Bug 23)', () => {
  const chatId = 'chat-1'
  const participantId = 'part-1'

  let repos: any
  let finalChat: any

  beforeEach(() => {
    jest.clearAllMocks()

    const baseChat = {
      id: chatId,
      participants: [
        { id: participantId, type: 'CHARACTER', characterId: 'char-1', controlledBy: 'llm', status: 'active' },
      ],
      impersonatingParticipantIds: [],
      activeTypingParticipantId: null,
    }
    // finalChat is the re-read after all writes — the object the recompile must use.
    finalChat = { ...baseChat, participants: [{ ...baseChat.participants[0], controlledBy: 'user' }] }

    repos = {
      chats: {
        findById: jest.fn()
          .mockResolvedValueOnce(baseChat)   // initial read
          .mockResolvedValue(finalChat),     // re-read(s) after writes
        updateParticipant: jest.fn().mockResolvedValue({ ...baseChat, activeTypingParticipantId: null }),
        update: jest.fn().mockResolvedValue(finalChat),
      },
      characters: { findById: jest.fn().mockResolvedValue({ id: 'char-1', name: 'Echo' }) },
      connections: { findById: jest.fn() },
      imageProfiles: { findById: jest.fn() },
    }
  })

  it('recompiles all identity stacks for a controlledBy patch instead of returning early', async () => {
    const result: any = await handleParticipantUpdate(
      chatId,
      { participantId, controlledBy: 'user' } as any,
      repos,
    )

    // The shared tail runs: the recompile fires (dead before the fix) …
    expect(compileAllIdentityStacks).toHaveBeenCalledTimes(1)
    // … and it is fed the freshly re-read chat, not a stale copy.
    expect(compileAllIdentityStacks).toHaveBeenCalledWith(finalChat)
    // The returned chat is the post-write re-read.
    expect(result.chat).toBe(finalChat)
  })
})

describe('handleParticipantUpdate — a status change (#1004)', () => {
  const host = jest.requireMock('@/lib/services/host-notifications/writer') as Record<string, jest.Mock>
  let repos: any

  beforeEach(() => {
    jest.clearAllMocks()
    const chat = {
      id: 'chat-1',
      participants: [{ id: 'part-1', type: 'CHARACTER', characterId: 'char-1', controlledBy: 'llm', status: 'active', isActive: true }],
      impersonatingParticipantIds: [],
    }
    repos = {
      chats: {
        findById: jest.fn<any>().mockResolvedValue(chat),
        updateParticipant: jest.fn<any>().mockResolvedValue(chat),
        update: jest.fn<any>().mockResolvedValue(chat),
        addMessage: jest.fn(),
      },
      characters: {
        findById: jest.fn<any>().mockResolvedValue({ id: 'char-1', name: 'Echo' }),
        findByIdRaw: jest.fn<any>().mockResolvedValue({ id: 'char-1', name: 'Echo' }),
      },
    }
  })

  const change = (patch: object) => handleParticipantUpdate('chat-1', { participantId: 'part-1', ...patch } as any, repos)

  it('is announced by the Host and writes no row of its own', async () => {
    await change({ status: 'silent' })
    expect(host.postHostStatusChangeAnnouncement).toHaveBeenCalledWith(expect.objectContaining({ oldStatus: 'active', newStatus: 'silent' }))
    expect(host.postHostSilentModeAnnouncement).toHaveBeenCalledWith(expect.objectContaining({ transition: 'enter' }))
    expect(repos.chats.addMessage).not.toHaveBeenCalled()
  })

  it('is so by the older isActive flag too', async () => {
    await change({ isActive: false })
    expect(host.postHostStatusChangeAnnouncement).toHaveBeenCalledWith(expect.objectContaining({ oldStatus: 'active', newStatus: 'absent' }))
    expect(repos.chats.addMessage).not.toHaveBeenCalled()
  })

  it('is so for a removal', async () => {
    await change({ status: 'removed' })
    expect(host.postHostRemoveAnnouncement).toHaveBeenCalledTimes(1)
    expect(repos.chats.addMessage).not.toHaveBeenCalled()
  })
})
