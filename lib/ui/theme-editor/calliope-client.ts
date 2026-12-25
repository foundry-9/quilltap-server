/**
 * Calliope's conversations about a draft, as the editor asks for them
 * (`/api/v1/calliope`, Calliope Live, Spec J Stage 3): the shapes her routes
 * answer with, the reads, and the actions on a conversation and a proposal.
 * Keep and Try return what the editor needs; neither writes the draft.
 *
 * @module lib/ui/theme-editor/calliope-client
 */

import { apiFetch } from '@/lib/query/fetcher'
import type { ProposalView } from '@/lib/calliope/proposals.types'
import type { ConsoleAttachmentView } from '@/lib/console-engine/attachment-view.types'
import type { PictureRoute } from '@/lib/console-engine/picture-consent'
import type { ChangeOperation } from '@/lib/themes/assist/change-set'
import type { ThemeTokensDocument } from '@/lib/themes/engine/client'

export type { ProposalView }

/** Her collection route. */
export const CALLIOPE_API = '/api/v1/calliope'

/** Her picture, as the staff avatars are kept. */
export const CALLIOPE_AVATAR = '/images/avatars/calliope-avatar.webp'

export interface CalliopeChatSummary {
  id: string
  title: string
  themeDraftId: string | null
  createdAt: string
  updatedAt: string
  lastMessageAt: string | null
  messageCount: number
  consoleConnectionProfileId: string | null
  attachmentCount: number
}

/** A stored message as the messages route returns it (attachments resolved). */
export interface CalliopeMessage {
  id: string
  type: string
  role?: string
  content?: string
  createdAt: string
  reasoningContent?: string | null
  provider?: string | null
  modelName?: string | null
  attachments?: Array<ConsoleAttachmentView | string> | null
}

export interface CalliopeMessages {
  messages: CalliopeMessage[]
  proposals: ProposalView[]
  draftMissing: boolean
  /** A reply is being written now, on this page's stream or another's. */
  runOpen?: boolean
}

export interface KeptProposal {
  proposalId: string
  operations: ChangeOperation[]
  draftChanged: boolean
}

export interface TriedProposal {
  proposalId: string
  tokens: ThemeTokensDocument
  custom: string
}

/** Her conversations about a draft, the most recent first. */
export function fetchCalliopeChats(draftId: string, signal?: AbortSignal): Promise<CalliopeChatSummary[]> {
  return apiFetch<{ chats: CalliopeChatSummary[] }>(`${CALLIOPE_API}?draftId=${encodeURIComponent(draftId)}`, { signal }).then((r) => r.chats)
}

/** One conversation's messages and proposals. */
export function fetchCalliopeMessages(chatId: string | null, signal?: AbortSignal): Promise<CalliopeMessages> {
  return apiFetch<CalliopeMessages>(`${CALLIOPE_API}/${chatId}/messages`, { signal })
}

/** Where a waiting picture would go now, past the describers already `tried`. */
export function fetchCalliopePictureRoute(chatId: string | null, tried: readonly string[], signal?: AbortSignal): Promise<PictureRoute> {
  const params = new URLSearchParams({ action: 'picture-route' })
  if (chatId) params.set('chatId', chatId)
  if (tried.length > 0) params.set('tried', tried.join(','))
  return apiFetch<{ route: PictureRoute }>(`${CALLIOPE_API}?${params.toString()}`, { signal }).then((r) => r.route)
}

const json = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})

export function createCalliopeChat(draftId: string): Promise<{ chat: CalliopeChatSummary }> {
  return apiFetch(CALLIOPE_API, json({ draftId }))
}

export function deleteCalliopeChat(chatId: string): Promise<unknown> {
  return apiFetch(`${CALLIOPE_API}/${chatId}`, { method: 'DELETE' })
}

export function setCalliopeModel(chatId: string, connectionProfileId: string): Promise<unknown> {
  return apiFetch(`${CALLIOPE_API}/${chatId}?action=set-model`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ connectionProfileId }),
  })
}

export function keepProposal(chatId: string, proposalId: string): Promise<KeptProposal> {
  return apiFetch(`${CALLIOPE_API}/${chatId}?action=keep`, json({ proposalId }))
}

export function discardProposal(chatId: string, proposalId: string): Promise<unknown> {
  return apiFetch(`${CALLIOPE_API}/${chatId}?action=discard`, json({ proposalId }))
}

export function tryProposal(chatId: string, proposalId: string): Promise<TriedProposal> {
  return apiFetch(`${CALLIOPE_API}/${chatId}?action=try`, json({ proposalId }))
}
