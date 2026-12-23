import { inject } from '@angular/core';
import { QueryClient } from '@tanstack/angular-query';

import type { CharacterPromptResponse } from '@/lib/api/contract/responses/characters';
import { queryKeys } from '@/lib/query/keys';
import {
  FIELD_LABELS,
  normalizeGeneratedScenarios,
  type GeneratableField,
  type GeneratedCharacterData,
} from '@/lib/ui/character/ai-wizard';
import { applyCharacterFieldUpdates } from '@/lib/ui/character/apply-field-updates';
import { PHYSICAL_TEXT_FIELDS } from '@/lib/ui/character/autosave-fields';
import { FIRST_SYSTEM_PROMPT_NAME, generatedSystemPrompt, getGeneratedCharacterTextEntries } from '@/lib/ui/character/generated-fields';
import { saveGeneratedScenarios, scenarioFailureMessage } from '@/lib/ui/character/save-generated';
import type { Character } from '@/lib/ui/character/types';

import { DialogService } from '../../ui/dialog.service';
import { ToastService } from '../../ui/toast.service';
import { injectGeneratedWrites } from '../character-new/generated-writes';
import { characterRequest } from './character-request';
import { CharacterPageContext } from './page-context';

/** The fields that hold something now and that `data` would write over. */
export function overwrittenFields(data: GeneratedCharacterData, character: Character): GeneratableField[] {
  const fields: GeneratableField[] = getGeneratedCharacterTextEntries(data)
    .filter(({ field, value }) => {
      const held = character[field]?.trim();
      return !!held && held !== value.trim();
    })
    .map(({ field }) => field);
  const looks = character.physicalDescription;
  if (data.physicalDescription && looks && PHYSICAL_TEXT_FIELDS.some((field) => looks[field]?.trim())) fields.push('physicalDescription');
  return fields;
}

/**
 * Write what the AI Wizard made to the character whose page this is: the port
 * of `applyWizard` in `app/aurora/[id]/CharacterPage.tsx`. The text fields and
 * the properties go in one PUT, a system prompt becomes a new named prompt
 * beside the others (#146), then the physical description, the wardrobe and
 * the scenarios through their own routes; the page reads itself again after.
 *
 * Unlike React's it asks before writing over anything the character already
 * holds: the physical description may be asked for whatever is there, and a
 * field that was empty when the wizard opened may have been filled since.
 *
 * Call it in an injection context, inside the character page.
 */
export function injectApplyWizard(refreshLists: () => void): (data: GeneratedCharacterData) => Promise<void> {
  const page = inject(CharacterPageContext);
  const queryClient = inject(QueryClient);
  const toasts = inject(ToastService);
  const dialogs = inject(DialogService);
  const writes = injectGeneratedWrites();

  const withoutWhatIsKept = async (data: GeneratedCharacterData): Promise<GeneratedCharacterData> => {
    const fields = overwrittenFields(data, page.latest());
    if (fields.length === 0) return data;
    const replace = await dialogs.confirm({
      body: `${page.name()} already has something written under ${fields.map((field) => FIELD_LABELS[field]).join(', ')}. Shall the Wizard’s version take its place? What is there now will not be kept.`,
      confirmLabel: 'Write over it',
      cancelLabel: 'Keep what is there',
      tone: 'danger',
    });
    return replace ? data : { ...data, ...Object.fromEntries(fields.map((field) => [field, undefined])) };
  };

  const addSystemPrompt = async (characterId: string, content: string): Promise<void> => {
    const failure = 'The generated system prompt could not be saved.';
    // The server makes a character's first prompt the default; the name is the
    // only thing the page chooses.
    const isFirst = (page.latest().systemPrompts?.length ?? 0) === 0;
    const answer = await page.autosave.run(
      () =>
        characterRequest<CharacterPromptResponse>(
          `/api/v1/characters/${characterId}/prompts`,
          { method: 'POST', body: { name: isFirst ? FIRST_SYSTEM_PROMPT_NAME : 'AI Wizard', content } },
          failure,
        ),
      failure,
    );
    if (answer) toasts.success(answer.prompt.isDefault ? 'System prompt created' : 'Generated system prompt added beside the others');
  };

  return async (generated) => {
    const characterId = page.characterId();
    await page.autosave.flush();
    const data = await withoutWhatIsKept(generated);
    const character = page.latest();
    const errors: string[] = [];

    const mainUpdates: Record<string, unknown> = {};
    for (const { field, value } of getGeneratedCharacterTextEntries(data)) mainUpdates[field] = value;
    const { pronouns, aliases = [] } = data.properties ?? {};
    if (pronouns && !character.pronouns) mainUpdates['pronouns'] = pronouns;
    // They join the existing ones; the server drops duplicates.
    if (aliases.length > 0) mainUpdates['aliases'] = (character.aliases ?? []).concat(aliases);
    if (Object.keys(mainUpdates).length > 0) {
      const result = await page.autosave.run(
        () => applyCharacterFieldUpdates(characterId, { mainUpdates }),
        'The generated fields could not be saved.',
      );
      if (result) errors.push(...result.errors);
    }

    const systemPrompt = generatedSystemPrompt(data);
    if (systemPrompt) await addSystemPrompt(characterId, systemPrompt);

    if (data.physicalDescription) {
      await writes.physicalDescription(characterId, data.physicalDescription, 'The generated physical description could not be saved.');
    }
    if (data.wardrobeItems && data.wardrobeItems.length > 0) await writes.wardrobe(characterId, data.wardrobeItems);
    const scenarios = normalizeGeneratedScenarios(data.scenarios);
    if (scenarios.length > 0) {
      const { saved, failed } = await saveGeneratedScenarios(characterId, scenarios);
      if (saved > 0) toasts.success(`${saved} scenario${saved > 1 ? 's' : ''} created`);
      if (failed > 0) errors.push(scenarioFailureMessage(failed));
    }

    if (errors.length > 0) toasts.error(errors.join(' '));
    await queryClient.invalidateQueries({ queryKey: queryKeys.characters.prompts(characterId) });
    await page.reload();
    refreshLists();
  };
}
