/** Why Start is off in New Chat, one reason at a time, the first that applies. */

import { newChatBlocker } from '@/lib/ui/new-chat/new-chat-blocker'
import type { ConnectionProfile, SelectedCharacter } from '@/lib/ui/new-chat/types'

const PROFILES = [{ id: 'p-1' }] as ConnectionProfile[]
const seat = (name: string, controlledBy: 'user' | 'llm', connectionProfileId = 'p-1') =>
  ({ character: { name }, controlledBy, connectionProfileId: controlledBy === 'llm' ? connectionProfileId : '' }) as SelectedCharacter
const ada = seat('Ada', 'user')
const bea = seat('Bea', 'llm')
const cy = seat('Cy', 'llm')

it.each<[string, SelectedCharacter[], boolean, ConnectionProfile[], string | null]>([
  ['no provider, before anything else', [], false, [], 'Add an AI provider to start a chat.'],
  ['nobody chosen', [], false, PROFILES, 'Choose the characters for this chat.'],
  ['nobody to chat as', [bea], false, PROFILES, 'Choose at least one character to chat as.'],
  ['nobody for the AI', [ada], false, PROFILES, 'Add at least one character for the AI to play.'],
  ['a room of one', [bea], true, PROFILES, 'An autonomous room needs at least two characters.'],
  ['a room where one of two is played by a person', [ada, bea], true, PROFILES, 'An autonomous room needs at least two characters.'],
  ['seats with no profile, all named', [ada, seat('Bea', 'llm', ''), cy, seat('Dov', 'llm', '')], false, PROFILES, 'Choose a connection profile for Bea, Dov.'],
  ['a chat that can start', [ada, bea], false, PROFILES, null],
  ['a room that can start, with nobody played', [bea, cy], true, PROFILES, null],
])('%s', (_case, cast, autonomous, profiles, says) => {
  expect(newChatBlocker(cast, autonomous, profiles)).toBe(says)
})
