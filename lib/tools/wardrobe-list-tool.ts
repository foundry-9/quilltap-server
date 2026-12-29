/**
 * List Wardrobe Tool Definition
 *
 * Provides a tool interface for LLMs to browse a character's wardrobe items.
 * Supports filtering by type and appropriateness, and shows equipped status.
 * Pronoun-aware by default: items whose pronoun guidance names other pronouns
 * than the caller's are held back unless `pronoun_aware: false`.
 */

import type { ToolEffectSpec } from './effect-types';
import { z } from 'zod'
import { zodToOpenAISchema } from './zod-to-openai-schema'
import type { WardrobeItemType } from '@/lib/schemas/wardrobe.types'
import { pronounAwareToolParam } from './wardrobe-pronoun-params'

/**
 * Zod schema for the wardrobe list tool's input.
 */
export const wardrobeListToolInputSchema = z.object({
  type_filter: z
    .array(z.string())
    .describe(
      'Filter items by slot type. Possible values include "top", "bottom", "footwear", "accessories", "hair". ' +
      'Only items matching at least one of the specified types will be returned.'
    )
    .optional(),
  appropriateness_filter: z
    .string()
    .describe(
      'Filter items by appropriateness context, such as "casual", "formal", "athletic", etc. ' +
      'Only items matching the specified context will be returned.'
    )
    .optional(),
  include_equipped: z
    .boolean()
    .describe(
      'Whether to include currently equipped items in the results. Defaults to true.'
    )
    .optional(),
  pronoun_aware: pronounAwareToolParam,
})

/**
 * Input parameters for the wardrobe_list tool
 */
export type WardrobeListToolInput = z.infer<typeof wardrobeListToolInputSchema>

/**
 * A single wardrobe item in the result list
 */
export interface WardrobeListItemResult {
  item_id: string;
  title: string;
  description: string | null;
  /** Portrait Cue — the visual phrase steering image generation (null = falls back to title). */
  image_prompt: string | null;
  /**
   * The item's current picture: an image file uuid that `describe_image`
   * looks at and `keep_image` files. null = no picture yet.
   */
  image_file_id: string | null;
  types: string[];
  appropriateness: string | null;
  /** Pronoun guidance: the pronouns (by subject) the item is meant for. Empty = everyone. */
  pronoun_guidance: string[];
  /** Whether the item belongs to THIS character (true) or is a shared archetype (false). */
  is_own: boolean;
  /**
   * The operator's folder for the item under its wardrobe (e.g. `Formal/Evening`),
   * null at the root. Filing only — it says nothing about when to wear it.
   */
  folder: string | null;
  is_equipped: boolean;
  /**
   * Which slot the item is currently equipped in (the first if multi-slot
   * coverage). With arrays-per-slot this is the simplest single-value
   * back-compat field; consumers that need the full set should consult
   * `equippedOutfit` directly.
   */
  equipped_slot: string | null;
  /** True when this item is a composite (has `componentItemIds`). */
  is_composite?: boolean;
  /** Component item IDs (only populated for composites). */
  component_item_ids?: string[];
  /** Resolved component titles (best-effort; missing components are dropped). */
  component_titles?: string[];
  /**
   * Times worn by the whole household — every wearer, the calling character
   * included. Context, not the caller's own record: that is `worn_by_you`.
   * 0 = nobody has worn it.
   */
  wear_count: number;
  /** When anyone last put it on (ISO), or null when nobody has. */
  last_worn_at: string | null;
  /** Times the calling character has worn it. 0 = never by them. */
  worn_by_you: number;
  /** When the calling character last put it on (ISO), or null when never. */
  last_worn_by_you_at: string | null;
}

/**
 * A preset summary in the result list
 */
export interface WardrobeListPresetResult {
  preset_id: string;
  name: string;
  description: string | null;
  slots: Record<WardrobeItemType, string | null>;
}

/**
 * Output from the wardrobe_list tool
 */
export interface WardrobeListToolOutput {
  success: boolean;
  items: WardrobeListItemResult[];
  total_count: number;
  /**
   * How many items the pronoun-aware filter held back (0 when it was off, or
   * the caller has no standard pronouns). `pronoun_aware: false` lists them.
   */
  hidden_by_pronoun_guidance?: number;
  /** How many wardrobes in reach could not be read; what they hold is not listed. */
  unread_places?: number;
  /** Outfit presets available for this character */
  presets?: WardrobeListPresetResult[];
  /** Error message if operation failed */
  error?: string;
}

/**
 * Tool definition compatible with OpenAI's tool_calls format
 */
export const wardrobeListToolDefinition = {
  type: 'function',
  function: {
    name: 'wardrobe_list',
    description:
      'Retrieve wardrobe items available to the current character — from their ' +
      'own wardrobe plus shared items in the project and Quilltap General. ' +
      'Supports optional filtering by item type and appropriateness context. ' +
      'Pronoun-aware by default: items whose pronoun guidance names other pronouns than ' +
      'yours are left out (the result says how many) — pass pronoun_aware: false to see them. ' +
      'Each item includes its equipped status (which slot[s] it occupies, if any), ' +
      'a composite flag indicating whether it bundles other items, and an is_own ' +
      'flag (shared archetypes can be worn but not edited), how often YOU have ' +
      'worn it and when you last did (worn_by_you / last_worn_by_you_at), with ' +
      'the whole household\'s total beside it as context (wear_count / ' +
      'last_worn_at — other characters\' wears included, so not your own), and, ' +
      'when the item has a picture, its ' +
      'image_file_id — pass that to describe_image to see what the item looks like. ' +
      'Use wardrobe_wear to put on / layer items, wardrobe_take_off to remove them, ' +
      'and wardrobe_read for the full detail (including the Portrait Cue) of one item. ' +
      'An item\'s folder is how the operator has filed it for their own browsing; it ' +
      'carries no meaning for when or how to wear it. ' +
      'Archived items are excluded from results.',
    parameters: zodToOpenAISchema(wardrobeListToolInputSchema),
  },
};

/**
 * Helper to validate tool input parameters
 */
export function validateWardrobeListInput(input: unknown): WardrobeListToolInput | null {
  const parsed = wardrobeListToolInputSchema.safeParse(input);
  return parsed.success ? parsed.data : null;
}

/** What this tool does to the world: reads, changes nothing. */
export const wardrobeListToolEffect: ToolEffectSpec = 'read';
