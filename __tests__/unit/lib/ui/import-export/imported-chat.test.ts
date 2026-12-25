/**
 * An imported chat as the wizard reads it: who sat in it, how many turns there
 * are to analyse, and the sentence that says what came in.
 */

import {
  countImportedTurns,
  importedChatSummary,
  seatedCharacterNames,
  type ImportedChat,
  type MemoryCreationChat,
} from '@/lib/ui/import-export/imported-chat'

const seat = (name: string | null | undefined, type = 'CHARACTER') =>
  ({ type, character: name === null ? null : { id: 'c', name } }) as MemoryCreationChat['participants'][number]

const turns = (...roles: string[]) =>
  countImportedTurns({ messages: roles.map((role, i) => ({ id: `${i}`, role, content: '' })) })

describe('seatedCharacterNames', () => {
  it('names every seated character once, trimmed', () => {
    expect(
      seatedCharacterNames({
        participants: [seat('Imogen'), seat(' Imogen '), seat('Barnaby'), seat(null), seat('  '), seat('Ghost', 'OTHER')],
      }),
    ).toEqual(['Imogen', 'Barnaby'])
  })
})

describe('countImportedTurns', () => {
  it('counts one turn per user message', () => {
    expect(turns('USER', 'ASSISTANT', 'ASSISTANT', 'USER')).toBe(2)
  })

  it('adds one for a greeting before the first user message', () => {
    expect(turns('ASSISTANT', 'ASSISTANT', 'USER', 'ASSISTANT')).toBe(2)
  })

  it('counts a chat of replies alone as one turn', () => {
    expect(turns('ASSISTANT', 'ASSISTANT')).toBe(1)
    expect(turns('ASSISTANT')).toBe(1)
  })

  it('ignores other rows', () => {
    expect(turns('SYSTEM', 'TOOL', 'USER')).toBe(1)
    expect(turns()).toBe(0)
  })
})

describe('importedChatSummary', () => {
  const chat = (over: Partial<ImportedChat>) => over as ImportedChat

  it('says only the message count when nothing else happened', () => {
    expect(importedChatSummary(null)).toBe('Imported 0 messages')
    expect(
      importedChatSummary(chat({ _count: { messages: 4 }, createdEntities: { characters: [] }, memoryJobCount: 0 })),
    ).toBe('Imported 4 messages')
  })

  it('adds the characters made and the analysis queued', () => {
    expect(
      importedChatSummary(
        chat({ _count: { messages: 4 }, createdEntities: { characters: [{ id: 'c', name: 'Imogen' }] }, memoryJobCount: 3 }),
      ),
    ).toBe('Imported 4 messages, created 1 new character(s), queued 3 messages for memory analysis')
  })
})
