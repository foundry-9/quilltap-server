/**
 * Image Prompt Expansion Utilities
 *
 * Handles parsing of placeholders like {{CharacterName}} or {{me}} in image generation prompts
 * and retrieves appropriate physical descriptions from the database.
 */

import { getRepositories } from '@/lib/repositories/factory';
import { PhysicalDescription, ImageProvider } from '@/lib/schemas/types';
import type { Pronouns } from '@/lib/schemas/character.types';
import { figureGender } from '@/lib/characters/pronoun-gender';
import type { ResolvedCharacterAppearance } from '@/lib/image-gen/appearance-resolution';
import { loadOutwardCast, outwardOf, ROOM_VIEWER, type OutwardCast, type OutwardCharacter } from '@/lib/characters/outward';
import type { DepictedFigure } from '@/lib/image-gen/depicted-figure';
import { logger } from '@/lib/logger';
import { isUserDrivenSeat } from '@/lib/schemas/chat.types';
import { imagePromptTargetLength } from '@/lib/image-gen/prompt-length';

/**
 * Placeholder information extracted from a prompt
 */
export interface PlaceholderInfo {
  /** Original placeholder text (e.g., "{{Mirel}}") */
  placeholder: string;
  /** Entity name (e.g., "Mirel") */
  name: string;
  /** Entity type - 'character' for all characters (LLM or user-controlled), 'user' for unknown/default */
  type: 'character' | 'user';
  /** Entity ID if found */
  entityId?: string;
  /** All available physical descriptions for this entity */
  descriptions?: PhysicalDescription[];
  /** Character pronouns (for gender hints in image prompts) */
  pronouns?: Pronouns | null;
  /**
   * What the picture shows of the character (the outward door's view), when
   * the placeholder names one. `entityId` stays the real character, for the
   * mechanics (the outfit, the Inventory, the vault).
   */
  outward?: OutwardCharacter;
}

/**
 * Parse placeholders from an image prompt
 * Supports {{name}} syntax
 *
 * @param prompt - The prompt containing placeholders
 * @returns Array of placeholder information
 */
export function parsePlaceholders(prompt: string): Array<{ placeholder: string; name: string }> {
  const placeholderRegex = /\{\{([^}]+)\}\}/g;
  const placeholders: Array<{ placeholder: string; name: string }> = [];

  let match;
  while ((match = placeholderRegex.exec(prompt)) !== null) {
    placeholders.push({
      placeholder: match[0],  // Full match: {{Mirel}}
      name: match[1].trim(),  // Captured group: Mirel
    });
  }

  return placeholders;
}

/**
 * The placeholder info for one figure: what the room sees of them (name,
 * pronouns, physical description) beside the real character id the
 * mechanics key on (the equipped outfit, the Inventory).
 */
function figurePlaceholder(placeholder: string, figure: DepictedFigure): PlaceholderInfo {
  const { outward } = figure;
  return {
    placeholder,
    name: outward.name,
    type: 'character',
    entityId: figure.characterId,
    descriptions: outward.physicalDescription ? [outward.physicalDescription] : [],
    pronouns: outward.pronouns ?? null,
    outward,
  };
}

/**
 * Resolve placeholders to entity information.
 *
 * Inside a chat, every placeholder resolves against the room cast first (the
 * outward door): `{{me}}` / `{{char}}` / `{{user}}` name seats, and `{{Name}}`
 * matches a seat's outward name or alias. Whatever resolves to a seat draws
 * that seat's outward appearance. A `{{Name}}` no seat answers to falls back
 * to the workspace's characters, as themselves.
 *
 * @param placeholders - Parsed placeholders
 * @param chatId - Optional chat ID for context
 * @param callingParticipantId - The seat asking (for `{{me}}` / `{{I}}` / `{{char}}`): the
 *   character calling `generate_image`, or the user's own seat for the Generate Image
 *   dialog. Without one, those placeholders take the chat's first character, at `warn`.
 * @returns Array of resolved placeholder info
 * @throws when the seats' characters cannot be read, so that a seat is never
 *   taken for one that holds nobody. The chat's own row and the workspace are
 *   read as the scope has it: strictly under `readGuidance`.
 */
export async function resolvePlaceholders(
  placeholders: Array<{ placeholder: string; name: string }>,
  chatId?: string,
  callingParticipantId?: string
): Promise<PlaceholderInfo[]> {
  const repos = getRepositories();
  const resolved: PlaceholderInfo[] = [];

  // Pre-fetch chat data if we have a chatId
  let chat: Awaited<ReturnType<typeof repos.chats.findById>> | null = null;
  if (chatId) {
    chat = await repos.chats.findById(chatId);
  }
  // The room as it sees itself: one batched read of the seats' characters, made
  // here because the cast's own read leaves out whom it could not read.
  const seatedIds = [...new Set((chat?.participants ?? []).map(p => p.characterId).filter((id): id is string => !!id))];
  const seatedCharacters = seatedIds.length > 0 ? await repos.characters.findByIds(seatedIds) : [];
  const cast: OutwardCast | null = chat
    ? await loadOutwardCast(chat, ROOM_VIEWER, { characters: seatedCharacters, charactersOnly: true })
    : null;

  /** The seat's figure, when the seat holds a readable character. */
  const seatFigure = (participantId: string | null | undefined): DepictedFigure | null => {
    const seat = cast?.seat(participantId);
    if (!seat?.participant.characterId) return null;
    return { characterId: seat.participant.characterId, outward: seat.outward };
  };

  // The workspace, read once and only if a placeholder needs it.
  let workspace: Awaited<ReturnType<typeof repos.characters.findAll>> | null = null;

  for (const { placeholder, name } of placeholders) {
    const lowerName = name.toLowerCase();

    // {{me}}, {{I}}, or {{char}} = the caller (character when assistant calls, user-controlled character when user calls)
    if (lowerName === 'me' || lowerName === 'i' || lowerName === 'char') {
      let figure: DepictedFigure | null = null;

      // If we have a calling participant, use that
      if (callingParticipantId && chat) {
        figure = seatFigure(callingParticipantId);
      } else if (chat) {
        // No calling participant: a request from no seat in the chat. Fall
        // back to the first character, and say so, so a caller-less `{{me}}`
        // never draws a stranger silently (#591).
        const characterParticipant = chat.participants.find(p => p.type === 'CHARACTER');
        logger.warn('[PromptExpansion] Placeholder for the caller has no caller; drawing the chat\'s first character', {
          context: 'image-gen.prompt-expansion',
          chatId,
          placeholder,
          participantId: characterParticipant?.id ?? null,
        });
        figure = seatFigure(characterParticipant?.id);
      }

      resolved.push(figure
        ? figurePlaceholder(placeholder, figure)
        : { placeholder, name, type: 'user', entityId: undefined, descriptions: [], pronouns: null });
      continue;
    }

    // {{user}} = the OTHER participant (user-controlled character when LLM calls, LLM character when user calls)
    if (lowerName === 'user') {
      let figure: DepictedFigure | null = null;

      if (chat) {
        // The "other" side from the caller's. Which side a seat is on is who
        // drives it now: the column, or the impersonation overlay
        // (`isUserDrivenSeat`), so an impersonated caller is on the user's
        // side and `{{user}}` is a seat the model plays (#633).
        const impersonating = chat.impersonatingParticipantIds;
        const userDriven = (p: (typeof chat.participants)[number]) => isUserDrivenSeat(p, impersonating);
        let otherParticipant = null;

        if (callingParticipantId) {
          const callerParticipant = chat.participants.find(p => p.id === callingParticipantId);
          if (callerParticipant) {
            const callerIsUserDriven = userDriven(callerParticipant);
            otherParticipant = chat.participants.find(p =>
              p.id !== callingParticipantId && userDriven(p) !== callerIsUserDriven
            );
            logger.debug('[PromptExpansion] {{user}} resolved against the caller\'s side', {
              context: 'image-gen.prompt-expansion',
              chatId,
              callingParticipantId,
              callerIsUserDriven,
              participantId: otherParticipant?.id ?? null,
            });
          }
        }

        // If no caller specified, find the first user-driven participant
        if (!otherParticipant) {
          otherParticipant = chat.participants.find(userDriven);
        }

        figure = seatFigure(otherParticipant?.id);
      }

      resolved.push(figure
        ? figurePlaceholder(placeholder, figure)
        : { placeholder, name, type: 'character', entityId: undefined, descriptions: [], pronouns: null });
      continue;
    }

    // The room first: a seat that answers to this name or alias, as the room
    // knows it — seats still in the chat before removed ones.
    if (cast) {
      const seat = [...cast.seated(), ...(chat?.participants ?? [])
        .filter(p => p.status === 'removed')
        .map(p => cast.seat(p.id))
        .filter((s): s is NonNullable<typeof s> => !!s)]
        .find(s => cast.termsFor(s.participant.id).some(term => term.toLowerCase() === lowerName));
      if (seat?.participant.characterId) {
        logger.debug('[PromptExpansion] Placeholder resolved to a seat in the room', {
          context: 'image-gen.prompt-expansion',
          chatId,
          placeholder,
          participantId: seat.participant.id,
        });
        resolved.push(figurePlaceholder(placeholder, { characterId: seat.participant.characterId, outward: seat.outward }));
        continue;
      }
    }

    // Then the workspace: a character by name or alias (includes former personas which are now characters with controlledBy: 'user')
    workspace ??= await repos.characters.findAll();
    const character = workspace.find(c =>
      c.name.toLowerCase() === lowerName ||
      (c.aliases && c.aliases.some(alias => alias.toLowerCase() === lowerName))
    );

    if (character) {
      resolved.push(figurePlaceholder(placeholder, {
        characterId: character.id,
        outward: outwardOf(character, ROOM_VIEWER),
      }));
      continue;
    }

    // Placeholder not found - include with no descriptions
    resolved.push({
      placeholder,
      name,
      type: 'character', // Default to character type
      descriptions: [],
    });
  }

  return resolved;
}

/**
 * Get all available description tiers for an entity
 *
 * @param descriptions - Available physical descriptions for an entity
 * @returns Object with all available description tiers
 */
export function getAllDescriptionTiers(
  descriptions: PhysicalDescription[]
): {
  short?: string;
  medium?: string;
  long?: string;
  complete?: string;
} | null {
  if (!descriptions || descriptions.length === 0) {
    return null;
  }

  // Use the first/primary description
  const primary = descriptions[0];

  return {
    short: primary.shortPrompt || undefined,
    medium: primary.mediumPrompt || undefined,
    long: primary.longPrompt || undefined,
    complete: primary.completePrompt || undefined,
  };
}

/**
 * Build context for cheap LLM prompt crafting
 *
 * @param originalPrompt - Original prompt with placeholders
 * @param resolvedPlaceholders - Resolved placeholder information
 * @param provider - Target image generation provider
 * @param resolvedAppearances - Optional context-aware resolved appearances that override raw descriptions
 * @returns Context object for cheap LLM
 */
export function buildExpansionContext(
  originalPrompt: string,
  resolvedPlaceholders: PlaceholderInfo[],
  provider: ImageProvider,
  resolvedAppearances?: ResolvedCharacterAppearance[]
): {
  originalPrompt: string;
  placeholders: Array<{
    placeholder: string;
    name: string;
    gender?: string;
    nonHumanoid?: boolean;
    tiers: {
      short?: string;
      medium?: string;
      long?: string;
      complete?: string;
    };
    clothing?: Array<{
      name: string;
      usageContext?: string | null;
      description?: string | null;
    }>;
  }>;
  targetLength: number;
  provider: string;
} {
  const placeholderData = resolvedPlaceholders.map(placeholder => {
    // Check if we have a resolved appearance for this character
    const resolved = resolvedAppearances?.find(
      a => a.characterId === placeholder.entityId
    );

    // A character with no humanoid body takes no gender hint — its pronouns
    // don't give it a man's or a woman's body — and is flagged instead.
    const figure = {
      pronouns: placeholder.pronouns,
      physicalDescription: resolved
        ? (resolved.humanoid === false ? { humanoid: false } : null)
        : placeholder.descriptions?.[0],
    };
    const nonHumanoid = figure.physicalDescription?.humanoid === false ? true : undefined;

    // Derive gender hint from standard pronouns
    const gender: string | undefined = figureGender(figure) ?? undefined;

    if (resolved) {
      // Use the single resolved appearance instead of all tiers/clothing
      return {
        placeholder: placeholder.placeholder,
        name: placeholder.name,
        gender,
        ...(nonHumanoid ? { nonHumanoid } : {}),
        tiers: {
          // Put the resolved description in the 'complete' tier so the
          // prompt crafter uses it directly
          complete: resolved.physicalDescription,
        },
        ...(resolved.clothingDescription || resolved.carryingDescription ? {
          clothing: [
            ...(resolved.clothingDescription ? [{
              name: resolved.clothingSource === 'narrative' ? 'Current outfit (from story)' : 'Current outfit',
              usageContext: null as string | null,
              description: resolved.clothingDescription as string | null,
            }] : []),
            // What the character carries (the Inventory), beside the outfit.
            ...(resolved.carryingDescription ? [{
              name: 'Carried',
              usageContext: null as string | null,
              description: resolved.carryingDescription as string | null,
            }] : []),
          ],
        } : {}),
      };
    }

    // No resolved appearance — fall back to raw description data
    const tiers = getAllDescriptionTiers(placeholder.descriptions || []);

    return {
      placeholder: placeholder.placeholder,
      name: placeholder.name,
      gender,
      ...(nonHumanoid ? { nonHumanoid } : {}),
      tiers: {
        short: tiers?.short,
        medium: tiers?.medium,
        long: tiers?.long,
        complete: tiers?.complete,
      },
    };
  });

  return {
    originalPrompt,
    placeholders: placeholderData,
    targetLength: imagePromptTargetLength(provider),
    provider,
  };
}

/**
 * Main function to expand a prompt with placeholders
 * This prepares the data needed for the cheap LLM to craft the final prompt
 *
 * @param prompt - Original prompt with placeholders
 * @param provider - Target image generation provider
 * @param chatId - Optional chat ID for context
 * @param callingParticipantId - Optional participant ID of who's calling the tool
 * @returns Expansion context for cheap LLM
 */
export async function preparePromptExpansion(
  prompt: string,
  provider: ImageProvider,
  chatId?: string,
  callingParticipantId?: string
): Promise<{
  hasPlaceholders: boolean;
  originalPrompt: string;
  placeholders?: Array<{
    placeholder: string;
    name: string;
    tiers: {
      short?: string;
      medium?: string;
      long?: string;
      complete?: string;
    };
  }>;
  targetLength: number;
  provider: string;
}> {
  const placeholders = parsePlaceholders(prompt);

  if (placeholders.length === 0) {
    return {
      hasPlaceholders: false,
      originalPrompt: prompt,
      targetLength: imagePromptTargetLength(provider),
      provider,
    };
  }

  const resolved = await resolvePlaceholders(placeholders, chatId, callingParticipantId);
  const context = buildExpansionContext(prompt, resolved, provider);

  return {
    hasPlaceholders: true,
    ...context,
  };
}
