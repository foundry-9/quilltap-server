/**
 * A change of face as it is asked for and answered: the request and response
 * bodies, the ways the room may hear of it, and its words. Shared by the React
 * and the Angular dialogs. Client-safe: pure.
 *
 * @module lib/ui/disguises/wear
 */

import { apiErrorMessage, ApiFetchError } from '@/lib/query/fetcher'

/** How the room hears of a change. */
export type DisguiseAnnounce = 'swap' | 'reveal' | 'none'

/** The operations a change of face may be. */
export type DisguiseOp = 'put-on' | 'take-off' | 'change' | 'refresh' | 'set-audience'

/** `?action=disguise`'s request body. */
export interface DisguiseRequestBody {
  participantId: string
  op: DisguiseOp
  disguise?: { mountPointId: string; path: string }
  announce?: DisguiseAnnounce
  knownTo?: 'everyone' | string[]
  dress?: boolean
  changeBack?: boolean
}

/** `?action=disguise`'s response body. */
export interface DisguiseActionResult {
  data: {
    hostMessageId: string | null
    impostorOf: string[]
    outfitSkipped: string[]
    mailReleased: number | boolean
  }
}

/** Why no face may change while an autonomous room runs, in the house voice. */
export const DISGUISE_RUN_IN_PROGRESS_MESSAGE = 'The autonomous room is running. Pause it before anyone changes their face.'

/** What is said once a change is made. */
export const DISGUISE_DONE: Record<DisguiseOp, string> = {
  'put-on': 'The disguise is on.',
  change: 'A new face, and nobody the wiser.',
  'take-off': 'The disguise is off.',
  refresh: 'The disguise has been refreshed from its file.',
  'set-audience': 'They are in on it now.',
}

/** How a refusal reads to the operator. */
export function wearRefusalMessage(err: unknown): string {
  if (err instanceof ApiFetchError && err.info && typeof err.info === 'object') {
    const info = err.info as { code?: string; details?: { name?: unknown } }
    if (info.code === 'NAME_IN_ROOM') {
      const name = typeof info.details?.name === 'string' ? info.details.name : 'That name'
      return `${name} already answers to someone in the room. The Host cannot have two of them about.`
    }
    if (info.code === 'RUN_IN_PROGRESS') return DISGUISE_RUN_IN_PROGRESS_MESSAGE
  }
  return apiErrorMessage(err, 'The change of face could not be made.')
}

/** The three ways a change may be announced, as the dialog offers them. */
export const ANNOUNCE_OPTIONS: ReadonlyArray<{ value: DisguiseAnnounce; label: string; title: string }> = [
  { value: 'swap', label: 'Slip out, stroll in', title: 'To the room, one person leaves and a stranger arrives' },
  { value: 'reveal', label: 'Before their very eyes', title: 'Everyone present watches it happen and knows who it is' },
  { value: 'none', label: 'Not a word', title: 'Nothing is said; the name simply changes' },
]
