/**
 * Equip Inventory Objects Tool Definition
 *
 * `inventory_equip` takes up one to eight objects (or kits) in this chat,
 * through the same chokepoint the operator's dialog uses. A breach of an
 * object's cap fails the whole call with nothing changed. A ref that names
 * only an archetype is taken up as a new instance of the character's own
 * (what `inventory_pick_up` did before it was folded in here). Gated by
 * `canManageInventory`.
 */

import type { ToolEffectSpec } from './effect-types';
import { z } from 'zod'
import { zodToOpenAISchema } from './zod-to-openai-schema'
import { InventoryRefInputSchema } from './inventory-read-tool'
import type { InventoryObjectSummary } from './handlers/inventory-handler-shared'

export const InventoryRefsInputSchema = z
  .array(InventoryRefInputSchema)
  .min(1)
  .max(8)
  .describe('One to eight objects (or kits), each by id, title or name.')

export const inventoryEquipToolInputSchema = z.object({
  refs: InventoryRefsInputSchema,
})

export type InventoryEquipToolInput = z.infer<typeof inventoryEquipToolInputSchema>

export interface InventoryEquipToolOutput {
  success: boolean
  equipped: InventoryObjectSummary[]
  created: InventoryObjectSummary[]
  already_equipped: InventoryObjectSummary[]
  skipped: Array<{ ref: string; reason: string }>
  error?: string
}

export const inventoryEquipToolDefinition = {
  type: 'function',
  function: {
    name: 'inventory_equip',
    description:
      'Take objects (or kits) in hand so you are carrying them in this chat. Use it whenever the story ' +
      'has you pick up, draw or take out something that inventory_list shows; until you do, you are ' +
      'not carrying it. Each ref is an id, title or name. If a ref names an archetype (a kind of ' +
      'object rather than one particular item), an instance of your own is made in your vault and ' +
      'that is what you carry. An object whose carrying limit would be exceeded is not taken up, and ' +
      'the result says so. For something inventory_list does not show at all, use inventory_create.',
    parameters: zodToOpenAISchema(inventoryEquipToolInputSchema),
  },
}

export function validateInventoryEquipInput(input: unknown): InventoryEquipToolInput | null {
  const parsed = inventoryEquipToolInputSchema.safeParse(input)
  return parsed.success ? parsed.data : null
}

/** What this tool does to the world: changes stored state. */
export const inventoryEquipToolEffect: ToolEffectSpec = 'write';
