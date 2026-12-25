/**
 * The Workbench's vantage, in a module with no server import, so the browser
 * apps can read the type (`tool-draft.ts`, which re-exports it, reads types of
 * `workbench.ts`, and that is server code).
 *
 * @module lib/pascal/wardrobe-vantage.types
 */

import type { WardrobeContainer } from '@/lib/wardrobe/wardrobe-container';

/**
 * Whose reach the Workbench shows when it displays or picks a wardrobe
 * reference: a character, or one shared wardrobe. Editor state, like the
 * roll form — never saved, never on `ToolDraft`, so `serializeDraft`
 * cannot see it. A tool has no character until it is run; the vantage is a
 * lens for the author, not a binding.
 */
export type WardrobeVantage =
  | { kind: 'character'; characterId: string }
  | { kind: 'container'; container: WardrobeContainer }
  | { kind: 'none' };
