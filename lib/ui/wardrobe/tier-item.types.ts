/**
 * An item as the wardrobe UI lists it. Shared by both UIs.
 *
 * @module lib/ui/wardrobe/tier-item.types
 */

import type { WardrobeItemWithOrigin } from '@/lib/wardrobe/wardrobe-container'
import type { WearAnnotated } from '@/lib/wardrobe/wear-display'

/** An item as a wardrobe collection read returns it. */
export type TierItem = WardrobeItemWithOrigin & WearAnnotated
