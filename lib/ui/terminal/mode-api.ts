/**
 * Thin wrapper around the Terminals + Chats APIs for the salon Terminal Mode,
 * shared by the React and the Angular app.
 * A refusal throws an `ApiFetchError`; read it with `apiErrorMessage`.
 *
 * @module lib/ui/terminal/mode-api
 */

import { patchChat } from '@/lib/chat/patch-chat'
import { apiFetch, ApiFetchError } from '@/lib/query/fetcher'

const JSON_HEADERS = { 'Content-Type': 'application/json' }

export type TerminalMode = 'normal' | 'split' | 'focus'

export interface TerminalSessionMeta {
  id: string
  chatId: string
  shell: string
  cwd: string
  label?: string | null
  startedAt: string
  exitedAt?: string | null
  exitCode?: number | null
  /**
   * From the chat's session list (`GET /api/v1/terminals`, #559): whether the
   * server is running the shell now. A stored row can have no `exitedAt` yet
   * not be live (its shell died with an earlier server). Absent from a single
   * session's GET, which answers the running session's own metadata.
   */
  live?: boolean
}

interface SessionListResponse {
  sessions: TerminalSessionMeta[]
}

interface SessionGetResponse {
  session: TerminalSessionMeta
  ringBuffer: string | null
}

interface SpawnResponse {
  session: TerminalSessionMeta
}

export async function persistChatTerminalState(
  chatId: string,
  updates: Partial<{
    terminalMode: TerminalMode
    activeTerminalSessionId: string | null
    rightPaneVerticalSplit: number
  }>,
): Promise<void> {
  await patchChat(chatId, updates)
}

export async function listTerminalSessions(chatId: string): Promise<TerminalSessionMeta[]> {
  const data = await apiFetch<SessionListResponse>(`/api/v1/terminals?chatId=${encodeURIComponent(chatId)}`)
  return data.sessions ?? []
}

export async function getTerminalSession(sessionId: string): Promise<TerminalSessionMeta | null> {
  try {
    const data = await apiFetch<SessionGetResponse>(`/api/v1/terminals/${sessionId}`)
    return data.session
  } catch (error) {
    if (error instanceof ApiFetchError && error.status === 404) return null
    throw error
  }
}

export async function spawnTerminalSession(chatId: string): Promise<TerminalSessionMeta> {
  const data = await apiFetch<SpawnResponse>('/api/v1/terminals', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ chatId }),
  })
  return data.session
}

/** Where a session is asked to end. */
export function terminalKillUrl(sessionId: string): string {
  return `/api/v1/terminals/${sessionId}?action=kill`
}

export async function killTerminalSessionApi(sessionId: string): Promise<void> {
  await apiFetch(terminalKillUrl(sessionId), {
    method: 'POST',
  })
}

export function isLiveSession(meta: TerminalSessionMeta | null): boolean {
  if (!meta) return false
  if (meta.live === false) return false
  return !meta.exitedAt
}
