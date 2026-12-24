/**
 * The side-effect rows of Pascal's Workbench without their markup: the choices
 * each select offers, and what a choice makes of the row.
 *
 * @module lib/ui/custom-tools/effects
 */

import type {
  FileEffectStore,
  InventoryEffectAction,
  OutcomeState,
  WardrobeEffectAction,
  WardrobeEffectMode,
} from '@/lib/pascal/custom-tool.types'
import type { DraftEffect, DraftWardrobeGesture } from '@/lib/pascal/tool-draft'

import { literalFrom } from './intervention'

export const OUTCOME_STATES: readonly OutcomeState[] = ['success', 'partial', 'failure', 'info'] as const

/** The When select's flat values; 'verbatim' never appears as an option. */
export type WhenChoice = 'always' | OutcomeState

export function whenChoiceOf(effect: DraftEffect): WhenChoice | 'verbatim' {
  if (effect.when.kind === 'always') return 'always'
  if (effect.when.kind === 'outcome-state') return effect.when.state
  return 'verbatim'
}

/**
 * The value a written effect keeps when its kind changes: a number typed as an
 * expression stays one, a truth keeps its answer, and an expression takes
 * whatever was there. What the new kind cannot hold is left behind.
 */
export function valueOfKind(kind: DraftEffect['valueKind'], value: string): string {
  if (kind === 'expression') return value
  if (kind === 'literal-boolean') return value.trim() === 'false' ? 'false' : 'true'
  const literal = literalFrom(value.trim())
  return typeof literal === 'number' ? String(literal) : ''
}

/** The prefixes offered while a write's target is blank, with what each one writes. */
export const EFFECT_TARGET_PREFIXES: ReadonlyArray<{ prefix: string; title: string }> = [
  { prefix: 'state.', title: 'Write into tiered persistent state, at the tier where the key already lives' },
  { prefix: 'metadata.', title: "Write onto the rolling character's own fact sheet (metadata.json)" },
  {
    prefix: 'progress.',
    title:
      'Adjust one of the rolling character\u2019s timed progressions — progress.<id>.<field>. An id nobody authored is created; write true to progress.<id>.remove to delete one.',
  },
]

export const WARDROBE_ACTIONS: ReadonlyArray<{ value: WardrobeEffectAction; label: string }> = [
  { value: 'wear', label: 'wear' },
  { value: 'take_off', label: 'take off' },
  { value: 'clear_slot', label: 'clear a slot' },
]

export const WARDROBE_MODES: ReadonlyArray<{ value: WardrobeEffectMode; label: string; title: string }> = [
  { value: 'wear', label: 'as the item says', title: "Honour each item's own replace flag" },
  { value: 'replace', label: 'replace', title: 'Swap out whatever is in the slots the item covers' },
  { value: 'add_to_slot', label: 'layer into one slot', title: 'Add the item to one named slot' },
]

/**
 * True when the gesture's slot and its items must agree: `add_to_slot` layers
 * into the one slot, and a `take_off` may be restricted to one.
 */
export function slotIsCoupled(gesture: DraftWardrobeGesture): boolean {
  return (gesture.action === 'wear' && gesture.mode === 'add_to_slot') || gesture.action === 'take_off'
}

export const INVENTORY_ACTIONS: ReadonlyArray<{ value: InventoryEffectAction; label: string; title: string }> = [
  { value: 'equip', label: 'equip', title: 'The rolling character takes up these objects (or kits)' },
  { value: 'unequip', label: 'unequip', title: 'The rolling character sets these objects down' },
  { value: 'pick_up', label: 'pick up', title: 'Make an instance of each archetype in the rolling character’s vault' },
]

/** The store choices, in the order the select offers them. */
export const FILE_STORES: ReadonlyArray<{ value: FileEffectStore; label: string }> = [
  { value: 'project', label: 'The chat’s project' },
  { value: 'character', label: 'The rolling character’s vault' },
  { value: 'general', label: 'Quilltap General' },
]

/** A filing field an issue can land on. */
export type FileEffectField = 'folder' | 'title' | 'content'

/** `refs` with row `index` set to `value` — an empty list is one blank row. */
export function withRefAt(refs: readonly string[], index: number, value: string): string[] {
  const rows = refs.length > 0 ? refs : ['']
  return rows.map((ref, i) => (i === index ? value : ref))
}
