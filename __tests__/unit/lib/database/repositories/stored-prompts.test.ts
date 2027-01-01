/**
 * What of a chat's stored identity stacks goes with a change of the seats or
 * the scene, in the same write.
 */

import { stacksAfter } from '@/lib/database/repositories/stored-prompts'

const seat = (id: string, more: object = {}) =>
  ({ id, type: 'CHARACTER', characterId: `c-${id}`, controlledBy: 'llm', status: 'active', displayOrder: 0, ...more }) as never
const olive = (more: object = {}) => seat('olive', { controlledBy: 'user', ...more })
const all = { version: 4, stacks: { hesper: 'You are Hesper.', tobiah: 'You are Tobiah.' } }
const chat = (participants: unknown[], more: object = {}) =>
  ({ participants, scenarioText: 'A cellar.', compiledIdentityStacks: all, ...more }) as never
const before = chat([seat('hesper'), seat('tobiah'), olive()])
const only = (id: 'hesper' | 'tobiah') => ({ version: 4, stacks: { [id]: all.stacks[id] } })

it.each([
  ['leaves', [seat('hesper'), seat('tobiah'), olive({ status: 'removed' })]],
  ['steps away', [seat('hesper'), seat('tobiah'), olive({ status: 'absent' })]],
  ['arrives', [seat('hesper'), seat('tobiah'), olive(), seat('pell', { controlledBy: 'user' })]],
  ['is handed to a model', [seat('hesper'), seat('tobiah'), olive({ controlledBy: 'llm' })]],
  ['is another character', [seat('hesper'), seat('tobiah'), olive({ characterId: 'c-pell' })]],
])('every stack goes when a seat the operator plays %s', (_what, participants) => {
  expect(stacksAfter(before, { participants } as never)).toBeNull()
})

it.each([
  ['its system prompt', { selectedSystemPromptId: 'p-1' }],
  ['its subprompts', { selectedSubpromptIds: ['s-1'] }],
  ['whether it is in the chat', { status: 'removed' }],
  ['its character', { characterId: 'c-other' }],
])("a seat's own stack goes with %s, and no other", (_what, change) => {
  expect(stacksAfter(before, { participants: [seat('hesper', change), seat('tobiah'), olive()] } as never)).toEqual(only('tobiah'))
})

it('every stack goes with the scene, and none when it is written as it was', () => {
  expect(stacksAfter(before, { scenarioText: 'A pier.' })).toBeNull()
  expect(stacksAfter(before, { scenarioText: null })).toBeNull()
  expect(stacksAfter(before, { scenarioText: 'A cellar.' })).toBeUndefined()
})

it('nothing goes for a change they were not built from, or for no change at all', () => {
  const quiet = [seat('hesper', { status: 'silent', connectionProfileId: 'x' }), seat('tobiah', { displayOrder: 4 }), olive({ status: 'silent' }), seat('wick')]
  expect(stacksAfter(before, { participants: quiet } as never)).toBeUndefined()
  expect(stacksAfter(before, {})).toBeUndefined()
  expect(stacksAfter(chat([], { compiledIdentityStacks: null }), {})).toBeUndefined()
})

it('a change is told also when none is stored: one may be in the making', () => {
  expect(stacksAfter(chat([], { compiledIdentityStacks: null }), { scenarioText: 'A pier.' })).toBeNull()
})

it('a shape it does not know goes whole', () => {
  const participants = [seat('hesper', { status: 'removed' }), seat('tobiah'), olive()]
  expect(stacksAfter(chat([seat('hesper'), seat('tobiah'), olive()], { compiledIdentityStacks: { hesper: 'You are Hesper.' } }), { participants } as never)).toBeNull()
  expect(stacksAfter(chat(null as never), { participants } as never)).toBeNull()
})
