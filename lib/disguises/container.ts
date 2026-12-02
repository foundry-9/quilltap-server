/**
 * The Disguises' client-side addressing: which shelf a browser is looking at,
 * and the URLs its reads and writes go to. A container is the wardrobe's
 * `{ scope, id }` shape (one encoder, `encodeWardrobeContainer`, names a tier
 * for every item kind), so the dialogs' container selects read the same.
 *
 * Client-safe: pure.
 *
 * @module lib/disguises/container
 */

import {
  GENERAL_CONTAINER,
  decodeWardrobeContainer,
  encodeWardrobeContainer,
  type WardrobeContainer,
} from '@/lib/wardrobe/wardrobe-container'
import type { DisguiseOrigin } from '@/lib/schemas/disguise.types'

export type DisguiseContainer = WardrobeContainer

export const GENERAL_DISGUISE_CONTAINER: DisguiseContainer = GENERAL_CONTAINER
export const GENERAL_DISGUISE_NAME = 'Quilltap General'

export const encodeDisguiseContainer = encodeWardrobeContainer
export const decodeDisguiseContainer = decodeWardrobeContainer

/** The collection URL of a shelf. */
export function disguiseCollectionUrl(container: DisguiseContainer): string {
  switch (container.scope) {
    case 'general':
      return '/api/v1/disguises'
    case 'character':
      return `/api/v1/characters/${container.id}/disguises`
    case 'project':
      return `/api/v1/projects/${container.id}/disguises`
    case 'group':
      return `/api/v1/groups/${container.id}/disguises`
  }
}

/** A collection action URL, with optional extra query parameters. */
export function disguiseActionUrl(
  container: DisguiseContainer,
  action: string,
  params: Record<string, string | null | undefined> = {},
): string {
  const query = new URLSearchParams({ action })
  for (const [key, value] of Object.entries(params)) if (value) query.set(key, value)
  return `${disguiseCollectionUrl(container)}?${query.toString()}`
}

/** The item URL of one disguise on a shelf. */
export function disguiseItemUrl(container: DisguiseContainer, disguiseId: string): string {
  return `${disguiseCollectionUrl(container)}/${disguiseId}`
}

/** The images URL of one disguise, with its container in the query. */
export function disguiseImagesUrl(container: DisguiseContainer, disguiseId: string, action?: string): string {
  const query = new URLSearchParams({ scope: container.scope })
  if (container.id) query.set('id', container.id)
  if (action) query.set('action', action)
  return `/api/v1/disguises/${disguiseId}/images?${query.toString()}`
}

/**
 * The disguises one character can be given: their own vault, their groups',
 * the project's and General (`GET …/characters/[id]/disguises?reach=true`).
 */
export function disguiseReachUrl(characterId: string, opts: { projectId?: string | null; chatId?: string | null } = {}): string {
  const query = new URLSearchParams({ reach: 'true' })
  if (opts.projectId) query.set('projectId', opts.projectId)
  if (opts.chatId) query.set('chatId', opts.chatId)
  return `/api/v1/characters/${characterId}/disguises?${query.toString()}`
}

/** The shelf a disguise lives on, from the origin a read tagged it with. */
export function containerOfDisguiseOrigin(
  origin: DisguiseOrigin | null | undefined,
  fallback: DisguiseContainer,
): DisguiseContainer {
  if (!origin) return fallback
  if (origin.scope === 'general') return GENERAL_DISGUISE_CONTAINER
  return origin.id ? { scope: origin.scope, id: origin.id } : fallback
}

/** A short label for the shelf a disguise lives on. */
export function disguiseOriginLabel(origin: DisguiseOrigin | null | undefined): string | null {
  if (!origin) return null
  if (origin.scope === 'general') return 'General'
  if (origin.scope === 'project') return `Project: ${origin.name}`
  if (origin.scope === 'group') return `Group: ${origin.name}`
  return origin.name
}
