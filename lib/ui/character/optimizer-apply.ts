/**
 * Writing the refinements an operator accepted to the character. Moved from
 * `applyChanges` in
 * `components/characters/optimizer/hooks/useCharacterOptimizer.ts` (5.0 port,
 * L12); shared by both UIs.
 */

import { applyCharacterFieldUpdates } from '@/lib/ui/character/apply-field-updates';
import {
  PHYSICAL_TEXT_FIELDS,
  mergePhysicalDescription,
  type PhysicalTextField,
} from '@/lib/ui/character/autosave-fields';
import type { OptimizerSuggestion } from '@/lib/ui/character/optimizer';
import type { CharacterPhysicalDescription } from '@/lib/ui/character/types';
import { wardrobeCollectionUrl, wardrobeItemUrl } from '@/lib/wardrobe/wardrobe-container';

const isPhysicalTextField = (key: string): key is PhysicalTextField =>
  (PHYSICAL_TEXT_FIELDS as readonly string[]).includes(key);

/** One accepted suggestion: the wording to save, and whether the operator amended it. */
export interface AcceptedRefinement {
  suggestion: OptimizerSuggestion;
  finalValue: string;
  edited: boolean;
}

/**
 * Write the accepted refinements, each through the route its field belongs to.
 * Answers the sentences of the writes that failed (none when all landed);
 * throws when the character could not be read first.
 *
 * Every write but two may be sent again: a new system prompt and a new
 * wardrobe item are made afresh each time. `created` holds the ids of the
 * suggestions whose item was made; a caller that offers another try keeps it
 * between tries, so the ones that landed are not made twice.
 */
export async function applyAcceptedRefinements(
  characterId: string,
  accepted: readonly AcceptedRefinement[],
  created?: Set<string>,
): Promise<string[]> {
  // Fetch current character so array/object fields can be merged rather
  // than clobbered (the PUT body replaces scenarios / physicalDescription
  // wholesale, so we must send the full, merged value).
  const fetchResponse = await fetch(`/api/v1/characters/${characterId}`);
  if (!fetchResponse.ok) {
    throw new Error('Could not retrieve the character dossier for amendment.');
  }
  const characterData = await fetchResponse.json();
  const character =
    (characterData.character ?? characterData.data ?? characterData) as Record<
      string,
      unknown
    >;

  // Fields that map 1:1 onto the PUT body.
  const simpleFields = [
    'identity',
    'description',
    'manifesto',
    'personality',
    'exampleDialogues',
  ];

  // PUT-body payload (simple fields, talkativeness, scenarios, physicalDescription).
  const updatePayload: Record<string, unknown> = {};
  // System prompts persist through their own dedicated endpoints — the
  // PUT body strips `systemPrompts`, so collect them separately.
  const scenarioUpdates: Array<{ subId: string; finalValue: string }> = [];
  const physicalUpdates: Partial<Record<PhysicalTextField, string>> = {};
  const promptUpdates: Array<{ subId: string; finalValue: string }> = [];
  const promptCreates: Array<{ id: string; name: string; finalValue: string }> = [];
  const wardrobeUpdates: Array<{ subId: string; finalValue: string }> = [];
  const wardrobeCreates: AcceptedRefinement[] = [];
  const aliasAdditions: string[] = [];

  for (const change of accepted) {
    const { suggestion, finalValue } = change;
    if (created?.has(suggestion.id)) continue;
    const field = suggestion.field;
    if (simpleFields.includes(field)) {
      updatePayload[field] = finalValue;
    } else if (field === 'talkativeness') {
      const n = parseFloat(finalValue);
      if (!Number.isNaN(n)) {
        updatePayload.talkativeness = Math.min(1, Math.max(0.1, n));
      }
    } else if (field === 'scenarios') {
      // New scenarios are no longer proposed; only refinements (with a subId) apply.
      if (suggestion.subId) {
        scenarioUpdates.push({ subId: suggestion.subId, finalValue });
      }
    } else if (field === 'physicalDescription') {
      // The sub-field rides on suggestion.subId; anything else is ignored.
      const key = suggestion.subId;
      if (key && isPhysicalTextField(key)) {
        physicalUpdates[key] = finalValue;
      }
    } else if (field === 'systemPrompt') {
      if (suggestion.subId) {
        promptUpdates.push({ subId: suggestion.subId, finalValue });
      } else {
        const name =
          suggestion.name?.trim() || suggestion.title?.trim() || 'Refined Prompt';
        promptCreates.push({ id: suggestion.id, name, finalValue });
      }
    } else if (field === 'wardrobeItems') {
      if (suggestion.subId) {
        wardrobeUpdates.push({ subId: suggestion.subId, finalValue });
      } else if (suggestion.wardrobeItem) {
        wardrobeCreates.push(change);
      }
    } else if (field === 'aliases') {
      const alias = finalValue.trim();
      if (alias) aliasAdditions.push(alias);
    }
  }

  // Alias additions join the existing aliases; the server drops duplicates.
  if (aliasAdditions.length > 0) {
    updatePayload.aliases = [...((character['aliases'] as string[] | undefined) ?? []), ...aliasAdditions];
  }

  // Physical-description refinements: the text fields of the one record,
  // changed ones replaced. The id and timestamps are the server's.
  if (Object.keys(physicalUpdates).length > 0) {
    updatePayload.physicalDescription = mergePhysicalDescription(
      (character['physicalDescription'] as CharacterPhysicalDescription | null | undefined) ?? null,
      physicalUpdates,
    );
  }

  // Fan the updates out: the main PUT, then the per-item prompt and
  // scenario routes. Keep the optimizer's voiced fallback strings for
  // partial failures.
  const messages = {
    promptUpdateFailed: 'A system prompt refinement could not be saved.',
    promptCreateFailed: (name: string) => `The new system prompt "${name}" could not be saved.`,
    mainPutFailed: 'The amendments could not be inscribed into the character record.',
  };
  const { errors } = await applyCharacterFieldUpdates(characterId, {
    mainUpdates: updatePayload,
    promptUpdates: promptUpdates.map(({ subId, finalValue }) => ({
      id: subId,
      content: finalValue,
    })),
    messages,
  });
  for (const { id, name, finalValue } of promptCreates) {
    const { errors: refused } = await applyCharacterFieldUpdates(characterId, {
      mainUpdates: {},
      promptCreates: [{ name, content: finalValue }],
      messages,
    });
    if (refused.length === 0) created?.add(id);
    errors.push(...refused);
  }
  // Scenario refinements go through the per-item route: an archived
  // scenario stays archived and a description stays put (#150).
  const { errors: scenarioErrors } = await applyCharacterFieldUpdates(characterId, {
    mainUpdates: {},
    scenarioUpdates: scenarioUpdates.map(({ subId, finalValue }) => ({ id: subId, content: finalValue })),
    messages,
  });
  errors.push(...scenarioErrors);

  // Wardrobe changes go through the dedicated wardrobe endpoints.
  const wardrobeErrors: string[] = [];
  for (const { subId, finalValue } of wardrobeUpdates) {
    try {
      const res = await fetch(wardrobeItemUrl({ scope: 'character', id: characterId }, subId), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ description: finalValue }),
      });
      if (!res.ok) {
        wardrobeErrors.push('A wardrobe item refinement could not be saved.');
      }
    } catch {
      wardrobeErrors.push('A wardrobe item refinement could not be saved.');
    }
  }
  for (const { suggestion, finalValue, edited } of wardrobeCreates) {
    const item = suggestion.wardrobeItem;
    if (!item) continue;
    // If the operator amended the suggestion, their text becomes the
    // item's description; the structured payload supplies the rest.
    const description = edited ? finalValue : item.description;
    try {
      const res = await fetch(wardrobeCollectionUrl({ scope: 'character', id: characterId }), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: item.title,
          description: description || null,
          imagePrompt: item.imagePrompt || null,
          types: item.types,
          appropriateness: item.appropriateness || null,
          isDefault: item.isDefault === true,
        }),
      });
      if (res.ok) {
        created?.add(suggestion.id);
      } else {
        wardrobeErrors.push(`The new wardrobe item "${item.title}" could not be saved.`);
      }
    } catch {
      wardrobeErrors.push(`The new wardrobe item "${item.title}" could not be saved.`);
    }
  }

  return [...errors, ...wardrobeErrors];
}
