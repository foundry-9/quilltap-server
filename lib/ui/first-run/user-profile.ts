/**
 * The operator's own profile, as first-run setup creates it: a
 * user-controlled character, the account's display name, and that character
 * as the default partner of every character already installed.
 *
 * Both first-run paths — the profile screen of the full tour and Quick Setup —
 * create it here, so the two cannot drift.
 *
 * @module lib/ui/first-run/user-profile
 */

import { errorSentence } from '@/lib/api/contract/errors'
import type { CharacterCreatedResponse, CharacterListResponse } from '@/lib/api/contract/responses/characters'

export interface Archetype {
  id: string
  label: string
  description: string
  personality: string
}

export const ARCHETYPES: Archetype[] = [
  {
    id: 'proprietor',
    label: 'The Proprietor',
    description: 'The owner and operator of this workspace, focused on getting things done efficiently.',
    personality: 'Direct, professional, and detail-oriented. Prefers clear communication and practical solutions.',
  },
  {
    id: 'resident',
    label: 'The Resident',
    description: 'A regular presence in this space, here to connect and converse with the characters who live here.',
    personality: 'Curious, engaged, and sociable. Enjoys getting to know people and building relationships.',
  },
  {
    id: 'author',
    label: 'The Author',
    description: 'A creative mind who shapes worlds and breathes life into characters.',
    personality: 'Imaginative, thoughtful, and expressive. Approaches characters with a storyteller\'s eye.',
  },
]

/** The archetype both first-run paths start on. */
export const DEFAULT_ARCHETYPE_ID = 'resident'

/** Whether a user-controlled character exists. Throws when the server will not say. */
export async function hasUserCharacter(): Promise<boolean> {
  const res = await fetch('/api/v1/characters?controlledBy=user&limit=1')
  if (!res.ok) throw new Error('Failed to check for an existing profile')
  const data = (await res.json()) as CharacterListResponse
  return (data.characters || []).length > 0
}

/**
 * Create the operator's character and wire it in. Throws, with the server's
 * sentence when it gave one, only if the character itself cannot be created;
 * the display name and the default-partner links are best-effort.
 */
export async function createUserProfile(name: string, archetype: Archetype): Promise<void> {
  const createRes = await fetch('/api/v1/characters', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name,
      description: archetype.description,
      personality: archetype.personality,
      controlledBy: 'user',
    }),
  })

  if (!createRes.ok) {
    const data = await createRes.json().catch(() => ({}))
    throw new Error(errorSentence(data) ?? 'Failed to create your profile.')
  }

  const { character } = (await createRes.json()) as CharacterCreatedResponse
  const userCharacterId = character.id

  // The account's display name is what the home page greets; without this
  // a brand-new instance says "Welcome back, Local User". Non-critical:
  // the character above is what matters, and the name can be fixed later.
  await fetch('/api/v1/user/profile', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  }).catch(() => undefined)

  // Set this user character as the default partner for all existing
  // LLM-controlled characters. Failures are non-critical.
  const charsRes = await fetch('/api/v1/characters?controlledBy=llm').catch(() => null)
  if (charsRes?.ok) {
    const charsData = (await charsRes.json().catch(() => null)) as CharacterListResponse | null
    const llmCharacters = charsData?.characters || []
    await Promise.allSettled(
      llmCharacters.map((c) =>
        fetch(`/api/v1/characters/${c.id}?action=set-default-partner`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ partnerId: userCharacterId }),
        })
      )
    )
  }
}
