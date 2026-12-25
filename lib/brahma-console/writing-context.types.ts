/**
 * A Writing Assistant conversation's sources as the item route answers with
 * them, as types only (`./writing-context.ts` resolves them; the Writing
 * Assistant draws them as chips).
 *
 * @module lib/brahma-console/writing-context.types
 */

import type { ConsoleContextRef } from '@/lib/schemas/chat.types'

export interface ResolvedContextConversation {
  ref: { kind: 'chat'; id: string }
  title: string
  chatType: 'salon' | 'autonomous'
  messageCount: number
  firstMessageAt: string | null
  lastMessageAt: string | null
  cast: Array<{ characterId: string; name: string; archived: boolean; vaultStoreName: string | null }>
}

export interface ResolvedConsoleContext {
  conversations: ResolvedContextConversation[]
  /** Every linked store, official first. */
  projects: Array<{ ref: { kind: 'project'; id: string }; name: string; storeNames: string[] }>
  /**
   * Stores named directly. `listedElsewhere` marks one the manifest already
   * lists through a conversation's vault or a project, so it appears once.
   */
  stores: Array<{ ref: { kind: 'store'; id: string }; name: string; listedElsewhere?: boolean }>
  general: { storeName: string } | null
  /** Character vaults derived from the conversations, de-duplicated by character. */
  characterVaults: Array<{ characterId: string; name: string; storeName: string; via: string[] }>
  /** Refs whose target no longer exists. */
  missing: ConsoleContextRef[]
}
