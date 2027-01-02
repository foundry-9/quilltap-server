/**
 * An imported SillyTavern chat as the import wizard reads it: who sat in it and
 * how many turns there are to analyse for memories.
 */

/** The imported chat the dialog analyses: the fields it reads. */
export interface MemoryCreationChat {
  id: string
  title: string
  participants: Array<{
    type: 'CHARACTER'
    characterId?: string | null
    connectionProfileId?: string | null
    character?: { id: string; name: string } | null
  }>
  messages: Array<{
    id: string
    role: string
    content: string
    rawResponse?: { speakerName?: string } | null
  }>
}

/** What `POST /api/v1/chats?action=import` answers with: the chat plus the import's tallies. */
export interface ImportedChat extends MemoryCreationChat {
  _count?: { messages: number }
  createdEntities?: { characters: Array<{ id: string; name: string }> }
  memoryJobCount?: number
  /** What could not be done for the chat, which is imported all the same. */
  warning?: string
}

/** Every character seated in the chat, once each: the analysis covers them all. */
export function seatedCharacterNames(chat: Pick<MemoryCreationChat, 'participants'>): string[] {
  const names = chat.participants
    .map(p => (p.type === 'CHARACTER' ? p.character?.name?.trim() : undefined))
    .filter((n): n is string => !!n)
  return Array.from(new Set(names))
}

/**
 * Turns, as the server counts them (`listExtractionTurns`): one per USER
 * message, plus a greeting-only turn when a reply comes before the first.
 */
export function countImportedTurns(chat: Pick<MemoryCreationChat, 'messages'>): number {
  const spoken = chat.messages.filter(m => m.role === 'USER' || m.role === 'ASSISTANT')
  const openers = spoken.filter(m => m.role === 'USER').length
  const firstOpener = spoken.findIndex(m => m.role === 'USER')
  const greeting = (firstOpener === -1 ? spoken : spoken.slice(0, firstOpener)).some(m => m.role === 'ASSISTANT')
  return openers + (greeting ? 1 : 0)
}

/** The sentence the wizard's last step says what was imported in. */
export function importedChatSummary(chat: ImportedChat | null): string {
  const parts: string[] = []
  parts.push(`Imported ${chat?._count?.messages || 0} messages`)
  const createdCharacters = chat?.createdEntities?.characters?.length ?? 0
  if (createdCharacters > 0) {
    parts.push(`created ${createdCharacters} new character(s)`)
  }
  if ((chat?.memoryJobCount ?? 0) > 0) {
    parts.push(`queued ${chat?.memoryJobCount} messages for memory analysis`)
  }
  return parts.join(', ')
}
