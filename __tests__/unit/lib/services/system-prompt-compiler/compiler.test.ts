/**
 * Unit tests for lib/services/system-prompt-compiler/compiler.ts
 *
 * Covers:
 * - getCompiledIdentityStack — pure cache-read helper
 * - compileAllIdentityStacks — fan-out compile for all eligible participants
 * - compileIdentityStackForParticipant — single-participant compile + merge
 */

jest.mock('@/lib/logger', () => ({
  logger: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn().mockReturnValue({
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    }),
  },
}))

import {
  getCompiledIdentityStack,
  compileAllIdentityStacks,
  compileIdentityStackForParticipant,
} from '@/lib/services/system-prompt-compiler/compiler'
import { IDENTITY_STACK_BUILDER_VERSION } from '@/lib/chat/context/system-prompt-builder'
import type { ChatsRepository } from '@/lib/database/repositories/chats.repository'
import type { ChatMetadataBase, ChatParticipantBase } from '@/lib/schemas/types'
import { useFakeRepositories } from '../../../../helpers/fake-repositories'

/** Wrap a bare participantId→stack map in the current stamped envelope. */
function stamped(stacks: Record<string, string>, version = IDENTITY_STACK_BUILDER_VERSION) {
  return { version, stacks }
}

// ---------------------------------------------------------------------------
// Test data helpers
// ---------------------------------------------------------------------------

function makeParticipant(overrides: Partial<ChatParticipantBase> = {}): ChatParticipantBase {
  return {
    id: 'part-1',
    type: 'CHARACTER',
    characterId: 'char-1',
    controlledBy: 'llm',
    status: 'active',
    selectedSystemPromptId: null,
    ...overrides,
  } as ChatParticipantBase
}

function makeChat(overrides: Partial<ChatMetadataBase> = {}): ChatMetadataBase {
  return {
    id: 'chat-1',
    participants: [],
    compiledIdentityStacks: null,
    scenarioText: null,
    ...overrides,
  } as unknown as ChatMetadataBase
}

// ---------------------------------------------------------------------------
// getCompiledIdentityStack
// ---------------------------------------------------------------------------

describe('getCompiledIdentityStack', () => {
  it('returns null when compiledIdentityStacks is null', () => {
    const chat = makeChat({ compiledIdentityStacks: null })
    expect(getCompiledIdentityStack(chat, 'part-1')).toBeNull()
  })

  it('returns null when compiledIdentityStacks is undefined', () => {
    const chat = makeChat({ compiledIdentityStacks: undefined as unknown as null })
    expect(getCompiledIdentityStack(chat, 'part-1')).toBeNull()
  })

  it('returns null when the participant key is absent', () => {
    const chat = makeChat({ compiledIdentityStacks: stamped({ 'part-99': 'some stack' }) })
    expect(getCompiledIdentityStack(chat, 'part-1')).toBeNull()
  })

  it('returns null when the stored value is an empty string', () => {
    const chat = makeChat({ compiledIdentityStacks: stamped({ 'part-1': '' }) })
    expect(getCompiledIdentityStack(chat, 'part-1')).toBeNull()
  })

  it('returns the cached stack string when present', () => {
    const stack = '## System Prompt\nYou are Friday.'
    const chat = makeChat({ compiledIdentityStacks: stamped({ 'part-1': stack }) })
    expect(getCompiledIdentityStack(chat, 'part-1')).toBe(stack)
  })

  it('returns the correct stack when multiple participants are cached', () => {
    const stackA = 'Stack for A'
    const stackB = 'Stack for B'
    const chat = makeChat({
      compiledIdentityStacks: stamped({ 'part-A': stackA, 'part-B': stackB }),
    })
    expect(getCompiledIdentityStack(chat, 'part-A')).toBe(stackA)
    expect(getCompiledIdentityStack(chat, 'part-B')).toBe(stackB)
  })

  it('reads a legacy bare map as null, not as a stack', () => {
    // Rows written before the version stamp are bare participantId→stack maps.
    // They must read as stale so the read-through fallback rebuilds them.
    const chat = makeChat({ compiledIdentityStacks: { 'part-1': '## Legacy stack' } })
    expect(getCompiledIdentityStack(chat, 'part-1')).toBeNull()
  })

  it('reads a version mismatch as null, in both directions', () => {
    const older = makeChat({
      compiledIdentityStacks: stamped({ 'part-1': 'old' }, IDENTITY_STACK_BUILDER_VERSION - 1),
    })
    expect(getCompiledIdentityStack(older, 'part-1')).toBeNull()

    // Newer matters on a downgrade: a rolled-back build must not consume
    // stacks a later build wrote.
    const newer = makeChat({
      compiledIdentityStacks: stamped({ 'part-1': 'future' }, IDENTITY_STACK_BUILDER_VERSION + 1),
    })
    expect(getCompiledIdentityStack(newer, 'part-1')).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// Compiling. What the repository does with what it is handed (the merge, the
// stamp, a map of another version) is in seats-and-stored-prompts.integration.test.ts.
// ---------------------------------------------------------------------------

type Stored = Parameters<ChatsRepository['storeIdentityStacks']>

/** The repositories of one chat, whose characters are all there but for those `broken`. */
function withChat(chat: ChatMetadataBase | null, { broken = [] as string[], missing = [] as string[], store = async () => 'stored' as const } = {} as {
  broken?: string[]; missing?: string[]; store?: ChatsRepository['storeIdentityStacks']
}) {
  const repos = useFakeRepositories({
    characters: {
      findById: async (id) => {
        if (broken.includes(id)) throw new Error('disk I/O error')
        return (missing.includes(id) ? null : { id, name: 'Maud', controlledBy: 'llm', description: 'Brisk.' }) as never
      },
      findByIds: async () => [],
    },
    disguiseTimeline: { findByChatId: async () => [] },
    chats: { findById: async () => chat as never, storeIdentityStacks: store },
  })
  return { repos, calls: () => repos.mocks.chats.storeIdentityStacks.mock.calls as unknown as Stored[] }
}
const llm = (n: number, more: Partial<ChatParticipantBase> = {}) => makeParticipant({ id: `part-${n}`, characterId: `char-${n}`, ...more })

describe('compileAllIdentityStacks', () => {
  it('hands over a stack for every seat a model plays, and none for the others', async () => {
    const chat = makeChat({ participants: [
      llm(1), llm(2), llm(3, { controlledBy: 'user' }), llm(4, { status: 'removed' }), llm(5, { characterId: undefined }), llm(6),
    ] })
    const { calls } = withChat(chat, { missing: ['char-6'] })
    await compileAllIdentityStacks(chat)
    expect(calls()).toEqual([['chat-1', IDENTITY_STACK_BUILDER_VERSION, {
      'part-1': expect.stringContaining('You are Maud'), 'part-2': expect.stringContaining('You are Maud'),
      'part-3': null, 'part-4': null, 'part-5': null, 'part-6': null,
    }, { since: expect.any(Number), whole: true }]])
  })

  it('throws when the stacks cannot be stored', async () => {
    const chat = makeChat({ participants: [llm(1)] })
    withChat(chat, { store: async () => { throw new Error('DB error') } })
    await expect(compileAllIdentityStacks(chat)).rejects.toThrow('DB error')
  })

  it('throws the first failure once the other seats are stored', async () => {
    const chat = makeChat({ participants: [llm(1), llm(2)] })
    const { calls } = withChat(chat, { broken: ['char-1'] })
    await expect(compileAllIdentityStacks(chat)).rejects.toThrow('disk I/O error')
    expect(calls()[0][2]).toEqual({ 'part-1': null, 'part-2': expect.stringContaining('You are Maud') })
  })
})

describe('compileIdentityStackForParticipant', () => {
  const chat = makeChat({ participants: [llm(1), llm(2, { controlledBy: 'user' })] })

  it('hands over the one seat, to be merged', async () => {
    const { calls } = withChat(chat)
    await compileIdentityStackForParticipant(chat, 'part-1')
    expect(calls()).toEqual([['chat-1', IDENTITY_STACK_BUILDER_VERSION, { 'part-1': expect.stringContaining('You are Maud') }, { since: expect.any(Number), whole: false }]])
  })

  it.each([['a seat the operator plays', 'part-2', {}, false], ['a seat that cannot be compiled', 'part-1', { broken: ['char-1'] }, true]])('keeps none for %s', async (_what, id, how, fails) => {
    const { calls } = withChat(chat, how)
    const compiling = compileIdentityStackForParticipant(chat, id)
    if (fails) await expect(compiling).rejects.toThrow('disk I/O error')
    else await compiling
    expect(calls()[0][2]).toEqual({ [id]: null })
  })

  it('does nothing for a seat or a chat that is not there', async () => {
    const { calls } = withChat(chat)
    await compileIdentityStackForParticipant(chat, 'ghost-participant')
    const gone = withChat(null)
    await compileIdentityStackForParticipant(chat, 'part-1')
    expect([...calls(), ...gone.calls()]).toEqual([])
  })

  it('keeps none when the chat cannot be read', async () => {
    const { repos, calls } = withChat(chat)
    repos.failReads('chats', 'findById')
    await expect(compileIdentityStackForParticipant(chat, 'part-1')).rejects.toThrow()
    expect(calls()[0].slice(2)).toEqual([{ 'part-1': null }, { since: null, whole: false }])
  })
})

describe('a compile that is overtaken', () => {
  const chat = makeChat({ participants: [llm(1)] })

  it('reads the chat and starts again', async () => {
    let times = 0
    const { repos, calls } = withChat(chat, { store: async () => (++times === 1 ? 'overtaken' : 'stored') })
    await compileAllIdentityStacks(chat)
    expect(calls()).toHaveLength(2)
    expect(repos.mocks.chats.findById).toHaveBeenCalledTimes(2)
  })

  it('gives up after three, and drops only the stack it was asked for', async () => {
    const overtaken: ChatsRepository['storeIdentityStacks'] = async (_id, _version, _seats, { since }) => (since === null ? 'stored' : 'overtaken')
    const all = withChat(chat, { store: overtaken })
    await compileAllIdentityStacks(chat)
    expect(all.calls()).toHaveLength(3)
    const one = withChat(chat, { store: overtaken })
    await compileIdentityStackForParticipant(chat, 'part-1')
    expect(one.calls().map(([, , seats, { since }]) => [seats['part-1'] === null, since === null])).toEqual([[false, false], [false, false], [false, false], [true, true]])
  })
})
