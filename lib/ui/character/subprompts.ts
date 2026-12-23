/**
 * A character's subprompts as the client reads them: the row, the addresses
 * and the words for a refusal. Moved as it was from
 * `components/subprompts/useCharacterSubprompts.ts` and `SubpromptPicker.tsx`
 * (5.0 port, L11), which import it; shared by both UIs.
 *
 * @module lib/ui/character/subprompts
 */

import { errorSentence } from '@/lib/api/contract/errors'
import { ApiFetchError } from '@/lib/query/fetcher'

/** Wire shape of one subprompt, as served by `/api/v1/characters/[id]/subprompts`. */
export interface SubpromptRecord {
  id: string
  path: string
  title: string
  content: string
  updatedAt: string
}

export interface SubpromptInput {
  title: string
  content: string
}

export function subpromptsUrl(characterId: string): string {
  return `/api/v1/characters/${characterId}/subprompts`
}

export function subpromptUrl(characterId: string, subpromptId: string): string {
  return `${subpromptsUrl(characterId)}/${encodeURIComponent(subpromptId)}`
}

/** A readable message from a failed subprompt request. */
export function subpromptErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiFetchError) {
    const sentence = errorSentence(err.info)
    if (sentence) return sentence
  }
  return err instanceof Error && err.message ? err.message : fallback
}

/** The comparison key for a subprompt id: the server matches ids case-insensitively. */
export function subpromptIdKey(id: string): string {
  return id.toLowerCase()
}
