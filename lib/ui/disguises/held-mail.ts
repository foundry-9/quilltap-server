/**
 * The letters waiting for a disguise nobody is wearing: how they are read and
 * dated. Shared by the React and the Angular Disguises. Client-safe.
 *
 * @module lib/ui/disguises/held-mail
 */

import { disguiseItemUrl, type DisguiseContainer } from '@/lib/disguises/container'
import { apiFetch } from '@/lib/query/fetcher'

/** One letter waiting for a disguise nobody is wearing. */
export interface HeldLetter {
  id: string
  fromName: string
  sentAt: string
  body: string
}

/** The held-mail URL of one disguise on its shelf. */
export function disguiseHeldMailUrl(container: DisguiseContainer, disguiseId: string, action: 'held-mail' | 'discard-held-mail'): string {
  return `${disguiseItemUrl(container, disguiseId)}?action=${action}`
}

/** Read the letters waiting for one disguise (a plain fetch, for a confirmation's count). */
export async function fetchHeldMail(container: DisguiseContainer, disguiseId: string, signal?: AbortSignal): Promise<HeldLetter[]> {
  const data = await apiFetch<{ letters?: HeldLetter[] }>(disguiseHeldMailUrl(container, disguiseId, 'held-mail'), { signal })
  return data?.letters ?? []
}

/** When a letter was sent, as the reader reads it. */
export function sentLabel(sentAt: string): string {
  const date = new Date(sentAt)
  return Number.isNaN(date.getTime()) ? sentAt : date.toLocaleString()
}
