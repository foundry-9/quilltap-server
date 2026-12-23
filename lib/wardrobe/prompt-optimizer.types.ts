/**
 * What the portrait-cue review recommends, as types alone, so browser code can
 * name it without the server-only `prompt-optimizer.ts`, which re-exports it.
 *
 * @module wardrobe/prompt-optimizer.types
 */

import type { WardrobeItemType } from '@/lib/schemas/wardrobe.types';

/** Why an item's cue is recommended for change. */
export type PromptRecommendationKind = 'fill' | 'revise' | 'shorten';

export interface PromptRecommendation {
  itemId: string;
  title: string;
  types: WardrobeItemType[];
  /** The stored cue; null when blank. */
  currentPrompt: string | null;
  /** The recommended cue, already clamped to the cap. */
  proposedPrompt: string;
  kind: PromptRecommendationKind;
  /** The model's one-line reason (or ours, for a mechanical shorten). */
  reason: string;
}
