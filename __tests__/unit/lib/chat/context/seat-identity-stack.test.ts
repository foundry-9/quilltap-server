/**
 * The turn builds a seat's identity stack from what is stored now: the
 * character, its chosen prompt, the scene and the operator's first seat. What
 * an earlier turn stored on the chat is not read.
 */

jest.mock('@/lib/subprompts/subprompts', () => ({
  ...jest.requireActual('@/lib/subprompts/subprompts'),
  resolveSelectedSubprompts: jest.fn(async (_id: string, chosen: string[] = []) =>
    chosen.map((id) => ({ title: id, content: `Be ${id} with {{user}}.` }))),
}))

import { useFakeRepositories, type FakeRepositories } from '../../../../helpers/fake-repositories'
import { buildSystemPrompt } from '@/lib/chat/context/system-prompt-builder'
import { resolveStandingInstructionsSection } from '@/lib/chat/context/standing-instructions'
import { buildTurnSystemPrompt } from '@/lib/chat/context/turn-system-prompt'
import { resolveUserIdentity } from '@/lib/services/chat-message/user-identity-resolver.service'
import { compileAllIdentityStacks, getCompiledIdentityStack } from '@/lib/services/system-prompt-compiler/compiler'
import { resolveSelectedSubprompts } from '@/lib/subprompts/subprompts'
import { defineFence } from '../../../../helpers/fence'
import type { Character, ChatMetadataBase, ChatParticipantBase } from '@/lib/schemas/types'

const OPERATOR = 'operator-1'
const TEMPLATE = { systemPrompt: 'Write as {{char}}, for {{user}}.' }
const TOOLS = 'Call a tool when {{user}} asks for one.'

const person = (id: string, more: object = {}) => ({
  id,
  name: id[0].toUpperCase() + id.slice(1),
  description: `${id}, of the company`,
  personality: 'Patient with {{user}}, who is {{persona}}. The scene: {{scenario}}',
  aliases: [],
  pronouns: { subject: 'she', object: 'her', possessive: 'her' },
  kind: 'roleplay',
  scenarios: [],
  systemPrompts: [
    { id: 'plain', name: 'Plain', content: 'Speak plainly to {{user}}.', isDefault: true },
    { id: 'grand', name: 'Grand', content: 'Speak grandly to {{user}}.', isDefault: false },
  ],
  ...more,
}) as unknown as Character

const seat = (characterId: string, controlledBy: 'llm' | 'user' = 'llm', more: object = {}) => ({
  id: `seat-${characterId}`,
  type: 'CHARACTER',
  characterId,
  controlledBy,
  status: 'active',
  isActive: true,
  hasHistoryAccess: true,
  ...more,
}) as unknown as ChatParticipantBase

let cast: Map<string, Character>
let chat: ChatMetadataBase
let repos: FakeRepositories

/** Put a room on the table; what the compiler stores lands on the chat. */
function room(...participants: ChatParticipantBase[]): void {
  participants.forEach((p, i) => { p.displayOrder = i })
  chat = {
    id: 'chat-1',
    projectId: 'project-1',
    scenarioText: 'A lamp-lit pier. {{char}} waits.',
    participants,
    activeTypingParticipantId: null,
    impersonatingParticipantIds: [],
    compiledIdentityStacks: null,
  } as unknown as ChatMetadataBase
}

const seatOf = (characterId: string) => chat.participants.find((p) => p.characterId === characterId)!

/** What a turn of the seat asks for, as the orchestrator does. */
async function turnInput(characterId: string) {
  const who = await resolveUserIdentity(repos.container, OPERATOR, chat, chat.activeTypingParticipantId)
  return {
    provider: 'OPENAI' as const,
    userId: OPERATOR,
    character: cast.get(characterId)!,
    userCharacter: { name: who.name, description: who.description },
    chat,
    respondingParticipant: seatOf(characterId),
    roleplayTemplate: TEMPLATE,
    toolInstructions: TOOLS,
    budgetTokens: 100_000,
    warnings: [] as string[],
  }
}
const nextPrompt = async (characterId: string) => (await buildTurnSystemPrompt(await turnInput(characterId))).prompt

/** The prompt as it was while turns read the stored stack. */
async function promptFromStored(characterId: string): Promise<string> {
  const { character, userCharacter } = await turnInput(characterId)
  const stored = getCompiledIdentityStack(chat, seatOf(characterId).id)
  if (!stored) throw new Error(`nothing is stored for ${characterId}`)
  return buildSystemPrompt({
    character,
    userCharacter,
    roleplayTemplate: TEMPLATE,
    toolInstructions: TOOLS,
    selectedSystemPromptId: seatOf(characterId).selectedSystemPromptId,
    scenarioText: chat.scenarioText,
    precompiledIdentityStack: stored,
    tabooPhrases: [],
    standingInstructions: await resolveStandingInstructionsSection({ projectId: chat.projectId, characterId }),
  })
}

beforeEach(() => {
  cast = new Map(['hesper', 'tobiah', 'olive', 'pell'].map((id) => [id, person(id)]))
  repos = useFakeRepositories({
    characters: {
      findById: async (id) => cast.get(id) ?? null,
      findByIds: async (ids) => ids.flatMap((id) => cast.get(id) ?? []),
      findUserControlled: async () => [],
    },
    chats: {
      findById: async () => structuredClone(chat) as never,
      storeIdentityStacks: async (_id, version, stacks) => {
        chat.compiledIdentityStacks = { version, stacks } as never
        return 'stored'
      },
    },
    disguiseTimeline: { findByChatId: async () => [] },
    groupCharacterMembers: { findByCharacterId: async () => [] },
    histories: { findByOwner: async () => null },
    projects: { findById: async () => ({ id: 'project-1', name: 'The Pier', instructions: 'Keep {{user}} dry.' }) as never },
    users: { findById: async () => ({ id: OPERATOR, name: 'The Proprietor' }) as never },
  })
})

describe('an edit reaches a chat that holds a stored stack', () => {
  it("the character's own personality and prompt", async () => {
    room(seat('hesper'), seat('olive', 'user'))
    await compileAllIdentityStacks(chat)
    cast.set('hesper', person('hesper', {
      personality: 'Impatient at last.',
      systemPrompts: [{ id: 'plain', name: 'Plain', content: 'Speak in riddles.', isDefault: true }],
    }))
    const prompt = await nextPrompt('hesper')
    expect(prompt).toContain('Impatient at last.')
    expect(prompt).toContain('Speak in riddles.')
    expect(prompt).not.toContain('Patient with')
    expect(prompt).not.toContain('Speak plainly')
  })

  it("the name and the description of the operator's character, in every other seat's prompt", async () => {
    room(seat('hesper'), seat('tobiah'), seat('olive', 'user'))
    await compileAllIdentityStacks(chat)
    cast.set('olive', person('olive', { name: 'Olivia', description: 'a retired diver' }))
    for (const id of ['hesper', 'tobiah']) {
      const prompt = await nextPrompt(id)
      expect(prompt).toContain('Patient with Olivia, who is a retired diver.')
      expect(prompt).not.toMatch(/Olive\b/)
    }
  })
})

it("a stored stack that says 'User' does not outlive the arrival of an operator seat", async () => {
  room(seat('hesper'), seat('tobiah'))
  await compileAllIdentityStacks(chat)
  expect(getCompiledIdentityStack(chat, 'seat-tobiah')).toContain('Patient with User')
  chat.participants.push(seat('olive', 'user'))
  for (const id of ['hesper', 'tobiah']) {
    const prompt = await nextPrompt(id)
    expect(prompt).toContain('Patient with Olive, who is olive, of the company.')
    expect(prompt).not.toContain('Patient with User')
  }
})

describe('switching who the operator speaks as leaves the prompt byte-identical', () => {
  it.each([
    ['to another seat of their own', () => [seat('hesper'), seat('olive', 'user'), seat('pell', 'user')], { activeTypingParticipantId: 'seat-pell' }],
    ['to a seat they take over', () => [seat('hesper'), seat('tobiah'), seat('olive', 'user')],
      { activeTypingParticipantId: 'seat-tobiah', impersonatingParticipantIds: ['seat-tobiah'] }],
    ['to a seat they take over in a room where they play nobody', () => [seat('hesper'), seat('tobiah')],
      { activeTypingParticipantId: 'seat-tobiah', impersonatingParticipantIds: ['seat-tobiah'] }],
  ])('%s', async (_what, seats, speakingAs) => {
    room(...seats())
    await compileAllIdentityStacks(chat)
    const before = await nextPrompt('hesper')
    Object.assign(chat, speakingAs)
    expect((await turnInput('hesper')).userCharacter.name).not.toBe('Olive')
    expect(await nextPrompt('hesper')).toBe(before)
  })
})

describe('with nothing changed, the prompt is the one built from the stored stack', () => {
  it.each([
    ['one character and no operator seat', () => [seat('hesper')]],
    ['one character and the operator', () => [seat('hesper'), seat('olive', 'user')]],
    ['several characters and no operator seat', () => [seat('hesper'), seat('tobiah')]],
    ['several characters and the operator', () => [seat('hesper'), seat('tobiah'), seat('olive', 'user')]],
    ['two seats of the operator, the first away', () => [seat('olive', 'user', { status: 'absent' }), seat('hesper'), seat('pell', 'user')]],
    ['the only seat of the operator away', () => [seat('hesper'), seat('olive', 'user', { status: 'absent' })]],
    ['a silent seat with a prompt of its own and subprompts', () =>
      [seat('hesper', 'llm', { status: 'silent', selectedSystemPromptId: 'grand', selectedSubpromptIds: ['terse', 'kind'] }), seat('olive', 'user')]],
    ['a prompt chosen once and deleted since', () => [seat('hesper', 'llm', { selectedSystemPromptId: 'gone' }), seat('olive', 'user')]],
  ])('%s', async (_what, seats) => {
    room(...seats())
    await compileAllIdentityStacks(chat)
    for (const p of chat.participants.filter((one) => one.controlledBy === 'llm')) {
      expect(await nextPrompt(p.characterId!)).toBe(await promptFromStored(p.characterId!))
    }
  })
})

it('a turn reads only what it does not hold: no character of the room again, and no subprompts when none are ticked', async () => {
  room(seat('hesper'), seat('olive', 'user'))
  const input = await turnInput('hesper')
  jest.mocked(resolveSelectedSubprompts).mockClear()
  repos.mocks.characters.findByIds.mockClear()
  await buildTurnSystemPrompt({ ...input, cast: { allParticipants: chat.participants, participantCharacters: cast } })
  expect(repos.mocks.characters.findByIds).not.toHaveBeenCalled()
  await buildTurnSystemPrompt(input)
  expect(repos.mocks.characters.findByIds.mock.calls).toEqual([[['olive']]])
})

it("the operator's character keeps its name when its vault cannot be read", async () => {
  room(seat('hesper'), seat('olive', 'user'))
  repos.mocks.characters.findByIds.mockResolvedValue([])
  repos.mocks.characters.findByIdRaw.mockImplementation(async (id) => cast.get(id) ?? null)
  expect(await nextPrompt('hesper')).toContain('Patient with Olive, who is .')
})

it('a room that cannot be read fails the turn, and no prompt names the wrong person', async () => {
  room(seat('hesper'), seat('olive', 'user'))
  const input = await turnInput('hesper')
  repos.failReads('disguiseTimeline', 'findByChatId')
  await expect(buildTurnSystemPrompt(input)).rejects.toMatchObject({ code: 'READ_FAILED' })
})

defineFence({
  name: 'reads of a stored identity stack',
  door: 'seatIdentityStack (lib/chat/context/seat-identity-stack.ts), which builds it',
  roots: ['lib', 'server'],
  sees: ['lib/chat/context/turn-system-prompt.ts', 'lib/services/announcer/in-scene-voiced.ts', 'server/main.ts'],
  find: [
    /\bgetCompiledIdentityStack\b/,
    /\.compiledIdentityStacks\b/,
    /\[\s*['"`]compiledIdentityStacks['"`]\s*\]/,
    // Taken apart: `const { compiledIdentityStacks } = chat`.
    /\{[^{}]*\bcompiledIdentityStacks\b[^{}]*\}\s*=(?!=)/,
  ],
  allowed: {
    'lib/services/system-prompt-compiler/compiler.ts': 'keeps the stored copy, and holds its one reader',
    'lib/database/repositories/stored-prompts.ts': 'says what of the stored copy still holds after a change',
    'lib/database/repositories/chats.repository.ts': 'merges into the stored copy',
  },
  catches: [
    'const stack = getCompiledIdentityStack(chat, seat.id)',
    'const held = chat.compiledIdentityStacks',
    'const { compiledIdentityStacks } = chat',
    'const { id, compiledIdentityStacks: held = null } = chat',
    "const held = chat['compiledIdentityStacks']",
  ],
  passes: ['const stack = await seatIdentityStack(chat, seat, { character })', '{ compiledIdentityStacks: null }'],
})
