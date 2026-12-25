/**
 * Writing what the AI Wizard generated against a character's id: the physical
 * description, the scenarios and the wardrobe, each through its own route.
 * Nothing here throws or toasts; the caller says what happened. Moved from
 * `app/aurora/shared/save-generated-*.ts` (5.0 port, L12); shared by both UIs.
 */

import { errorSentence } from '@/lib/api/contract/errors'
import type { CharacterScenarioResponse } from '@/lib/api/contract/responses/characters'
import { getErrorMessage } from '@/lib/error-utils'
import type { CharacterScenario } from '@/lib/schemas/character.types'
import type { GeneratedPhysicalDescription, GeneratedWardrobeItem } from '@/lib/ui/character/ai-wizard'
import { orderGeneratedItemsLeafFirst } from '@/lib/wardrobe/generated-items'
import { wardrobeCollectionUrl } from '@/lib/wardrobe/wardrobe-container'

/**
 * PUT a generated physical description onto the character: one record on the
 * row, which the repository's write overlay routes into the vault. Answers
 * null when it saved, else the sentence to show.
 */
export async function putGeneratedPhysicalDescription(
  characterId: string,
  pd: GeneratedPhysicalDescription,
  failureMessage: string,
): Promise<string | null> {
  try {
    const res = await fetch(`/api/v1/characters/${characterId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        physicalDescription: {
          headAndShouldersPrompt: pd.headAndShouldersPrompt,
          shortPrompt: pd.shortPrompt,
          mediumPrompt: pd.mediumPrompt,
          longPrompt: pd.longPrompt,
          completePrompt: pd.completePrompt,
          fullDescription: pd.fullDescription,
        },
      }),
    })

    if (res.ok) {
      return null
    }
    const errorData = await res.json().catch(() => ({}))
    console.error('Failed to save physical description', errorData.error || 'Unknown error')
    return errorSentence(errorData) ?? failureMessage
  } catch (err) {
    console.error('Failed to save physical description', {
      error: getErrorMessage(err),
    })
    return failureMessage
  }
}

/** The error-toast text for scenarios that did not save. */
export function scenarioFailureMessage(failed: number): string {
  return `${failed} scenario${failed === 1 ? '' : 's'} could not be saved.`
}

export async function saveGeneratedScenarios(
  characterId: string,
  scenarios: Array<{ title: string; content: string }>
): Promise<{ saved: number; failed: number; scenarios: CharacterScenario[] }> {
  let saved = 0
  let failed = 0
  const savedScenarios: CharacterScenario[] = []

  for (const scenario of scenarios) {
    try {
      const res = await fetch(`/api/v1/characters/${characterId}/scenarios`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: scenario.title, content: scenario.content }),
      })
      if (res.ok) {
        const resData = (await res.json()) as CharacterScenarioResponse
        saved++
        // Collect saved scenario with its server-assigned ID
        if (resData.scenario) {
          savedScenarios.push({
            id: resData.scenario.id,
            title: resData.scenario.title,
            content: resData.scenario.content,
            createdAt: resData.scenario.createdAt,
            updatedAt: resData.scenario.updatedAt,
          })
        }
      } else {
        failed++
        const errorData = await res.json().catch(() => ({}))
        console.error('Failed to create scenario', {
          characterId,
          title: scenario.title,
          status: res.status,
          error: (errorData as { error?: string }).error ?? 'Unknown error',
        })
      }
    } catch (err) {
      failed++
      console.error('Failed to create scenario', {
        characterId,
        title: scenario.title,
        error: getErrorMessage(err),
      })
    }
  }

  return { saved, failed, scenarios: savedScenarios }
}

/**
 * Create generated wardrobe items. Generated composites reference their
 * components by title; this creates leaf garments first, collects the ids the
 * API mints, then creates composites with the resolved `componentItemIds`.
 */
export async function createGeneratedWardrobeItems(
  characterId: string,
  items: GeneratedWardrobeItem[],
): Promise<{ saved: number; outfits: number; failed: number }> {
  const ordered = orderGeneratedItemsLeafFirst(items)
  const idByTitle = new Map<string, string>()
  let saved = 0
  let outfits = 0
  let failed = 0

  for (const item of ordered) {
    const componentItemIds = (item.components ?? [])
      .map((title) => idByTitle.get(title.trim().toLowerCase()))
      .filter((id): id is string => Boolean(id))

    try {
      const res = await fetch(wardrobeCollectionUrl({ scope: 'character', id: characterId }), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: item.title,
          description: item.description || null,
          imagePrompt: item.imagePrompt || null,
          types: item.types,
          appropriateness: item.appropriateness || null,
          isDefault: item.isDefault === true,
          componentItemIds,
          replace: item.replace === true,
        }),
      })
      if (res.ok) {
        saved++
        if (componentItemIds.length > 0) outfits++
        const data = await res.json().catch(() => null)
        const createdId = data?.wardrobeItem?.id
        if (typeof createdId === 'string') {
          idByTitle.set(item.title.trim().toLowerCase(), createdId)
        }
      } else {
        failed++
        console.error('Failed to save generated wardrobe item', { title: item.title, status: res.status })
      }
    } catch (err) {
      failed++
      console.error('Error saving generated wardrobe item', getErrorMessage(err))
    }
  }

  return { saved, outfits, failed }
}

/** The error-toast text for wardrobe items that did not save. */
export function wardrobeFailureMessage(failed: number): string {
  return `${failed} wardrobe item${failed === 1 ? '' : 's'} could not be saved.`
}

/** The success-toast text for wardrobe items that saved. */
export function wardrobeCreatedMessage({ saved, outfits }: { saved: number; outfits: number }): string {
  const outfitText = outfits > 0 ? ` (including ${outfits} outfit${outfits > 1 ? 's' : ''})` : ''
  return `${saved} wardrobe item${saved > 1 ? 's' : ''} created${outfitText}`
}
