/**
 * The proving bench of Pascal's Workbench without its markup: what it sends,
 * what it can say of a sheet before anything is dealt, and how a dry run is
 * worded. The roll itself is only ever dealt by the server. Shared by both
 * UIs (5.0 port).
 *
 * @module lib/ui/custom-tools/bench
 */

import type { InventoryState } from '@/lib/inventory/refs'
import type { MockInventoryRow } from '@/lib/pascal/bench-inventory'
import {
  isInventoryRef,
  isStateRef,
  scanPlaceholders,
  type CustomToolParameter,
  type FileEffectStore,
  type LlmResearchReach,
} from '@/lib/pascal/custom-tool.types'
import type {
  CustomToolRunResult,
  ResolvedInventoryGesture,
  ResolvedWardrobeGesture,
} from '@/lib/pascal/run-result.types'
import { gateFromConditions, type ToolDraft } from '@/lib/pascal/tool-draft'
import type { ToolGateVerdict } from '@/lib/pascal/tool-gate'
import type { PreviewWardrobeResolution } from '@/lib/pascal/workbench.types'

import type { CustomToolParameterSpec } from './params-form'

/**
 * The bench's oracle: script an answer, script a silence, or — for single
 * rolls only — spend a real consult. The audit never goes live: ten thousand
 * hands must not mean ten thousand LLM calls.
 */
export type BenchOracle = { mode: 'scripted'; answer: string } | { mode: 'fail' } | { mode: 'live' }

/** The oracle input for a single roll; undefined when the tool has no consult. */
export function previewOracleInput(
  llmEnabled: boolean,
  oracle: BenchOracle,
): { output: string } | { fail: true } | { live: true } | undefined {
  if (!llmEnabled) return undefined
  if (oracle.mode === 'live') return { live: true }
  if (oracle.mode === 'scripted' && oracle.answer.trim() !== '') return { output: oracle.answer }
  return { fail: true }
}

/** The audit's oracle: the scripted answer, else silence. Never live. */
export function auditOracleInput(
  llmEnabled: boolean,
  oracle: BenchOracle,
): { output: string } | { fail: true } | undefined {
  if (!llmEnabled) return undefined
  if (oracle.mode === 'scripted' && oracle.answer.trim() !== '') return { output: oracle.answer }
  return { fail: true }
}

/**
 * One mock-inventory row as the bench edits it; `count` is loose text ('' =
 * the default) and `metadata` is JSON object text ('' = `{}`).
 */
export interface MockInventoryDraftRow {
  id: number
  ref: string
  state: InventoryState
  count: string
  metadata: string
}

/** A text parsed as one JSON object, or why it is not one. */
export function parseJsonObject(text: string):
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; reason: 'invalid' | 'not-object' } {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { ok: false, reason: 'invalid' }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, reason: 'not-object' }
  }
  return { ok: true, value: parsed as Record<string, unknown> }
}

/**
 * A row's metadata, parsed — or why it cannot be. Values must be numbers,
 * strings, booleans, or lists of them, as the mock schema demands.
 */
export function parseMockMetadata(text: string): { ok: true; metadata?: MockInventoryRow['metadata'] } | { ok: false; reason: string } {
  if (text.trim() === '') return { ok: true }
  const object = parseJsonObject(text)
  if (!object.ok) {
    return { ok: false, reason: object.reason === 'invalid' ? 'is not valid JSON' : 'must be a JSON object' }
  }
  const parsed = object.value
  const scalar = (v: unknown) =>
    typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))
  for (const [key, value] of Object.entries(parsed)) {
    if (!scalar(value) && !(Array.isArray(value) && value.every(scalar))) {
      return { ok: false, reason: `"${key}" must be a number, text, true/false, or a list of them` }
    }
  }
  return { ok: true, metadata: parsed as MockInventoryRow['metadata'] }
}

/** The rows a request sends: blank refs dropped, counts and metadata parsed. Empty = no bag at all. */
export function mockRowsOf(rows: readonly MockInventoryDraftRow[]): MockInventoryRow[] {
  return rows
    .filter((row) => row.ref.trim() !== '')
    .map((row) => {
      const count = Number(row.count)
      const metadata = parseMockMetadata(row.metadata)
      return {
        ref: row.ref.trim(),
        state: row.state,
        ...(row.count.trim() !== '' && Number.isInteger(count) && count >= 0 ? { count } : {}),
        ...(metadata.ok && metadata.metadata ? { metadata: metadata.metadata } : {}),
      }
    })
}

/** The first mock row whose metadata will not parse — the bench refuses to run until it does. */
export function mockInventoryProblem(rows: readonly MockInventoryDraftRow[]): string | null {
  for (const row of rows) {
    const parsed = parseMockMetadata(row.metadata)
    if (!parsed.ok) return `${row.ref.trim() || 'A mock object'}: metadata ${parsed.reason}`
  }
  return null
}

/**
 * The bench's parameter form, read off the serialized definition so it can
 * never disagree with what the roll is sent. A `$state` default is dropped:
 * the form cannot type one, and the server resolves it against mock state.
 */
export function benchParameterSpecs(definition: Record<string, unknown>): Record<string, CustomToolParameterSpec> {
  const specs: Record<string, CustomToolParameterSpec> = {}
  const declared = (definition.parameters ?? {}) as Record<string, CustomToolParameter>
  for (const [name, spec] of Object.entries(declared)) {
    if (isStateRef(spec.default) || isInventoryRef(spec.default)) continue
    // A half-typed numeric default serializes as NaN (the form is already
    // flagging it); the bench field shows 0 rather than "NaN".
    const fallback = typeof spec.default === 'number' && !Number.isFinite(spec.default) ? 0 : spec.default
    specs[name] = { ...spec, default: fallback }
  }
  return specs
}

export function draftTestsMetadata(draft: ToolDraft): boolean {
  return draft.outcomes.some((o) => o.conditions.some((c) => c.subject.kind === 'metadata'))
}

export function draftTestsInventory(draft: ToolDraft): boolean {
  return (
    draft.outcomes.some((o) =>
      o.conditions.some(
        (c) =>
          c.subject.kind === 'inventory' || c.subject.kind === 'inventoryCount' || c.subject.kind === 'inventoryAggregate'
      )
    ) ||
    draft.gateConditions.some(
      (c) => c.subject === 'inventory' || c.subject === 'inventoryCount' || c.subject === 'inventoryAggregate'
    )
  )
}

export function draftReadsState(draft: ToolDraft): boolean {
  return (
    draft.outcomes.some((o) => o.conditions.some((c) => c.operand.kind === 'state')) ||
    (draft.rollForm === 'range' &&
      (['min', 'max', 'multiplier', 'offset'] as const).some((f) => draft.rollRange[f].kind === 'state')) ||
    draft.parameters.some((p) => isStateRef(p.defaultValue)) ||
    draft.outcomes.some((o) => scanPlaceholders(o.message).some((p) => p.ref.kind === 'state'))
  )
}

/**
 * The draft's availability gate, in the shape `evaluateToolGate` takes. Null
 * while the tool is ungated or the gate is still half-typed — the form is
 * already complaining about the latter, and the bench need not join in.
 */
export function benchGateOf(draft: Pick<ToolDraft, 'gateMode' | 'gateConditions'>) {
  if (draft.gateMode === 'none') return null
  const gate = gateFromConditions(draft.gateConditions)
  if (!gate) return null
  return draft.gateMode === 'available' ? { availableWhen: gate } : { withheldWhen: gate }
}

/**
 * A bench roll, plus the gate verdict the server computed alongside it. The
 * bench always deals — a gate decides whether a character is OFFERED a tool,
 * not whether its author may test one they are holding — so the verdict rides
 * beside the roll rather than replacing it.
 */
export type BenchRoll = CustomToolRunResult & {
  /**
   * The draft the roll was dealt against. A roll names its outcome by index,
   * so its bubble reads the row from this, not the live draft — a row deleted
   * or reordered afterwards must not relabel an old result (#322).
   */
  dealtDraft: ToolDraft
  gate?: ToolGateVerdict
  /** With a character in the chair: what each wardrobe gesture would have found. */
  wardrobeResolution?: PreviewWardrobeResolution[]
  /** The chair's name when the roll was dealt, for "not in Imogen's reach". */
  chairName?: string | null
}

/** Map an outcome state to its `--qt-alert-*` token family. */
export function stateToken(state: string | undefined): 'success' | 'warning' | 'error' | 'info' {
  switch (state) {
    case 'success':
      return 'success'
    case 'partial':
      return 'warning'
    case 'failure':
      return 'error'
    default:
      return 'info'
  }
}

/** A researched consult's reach, as the consult line names it. */
export const RESEARCH_REACH_LABEL: Record<LlmResearchReach, string> = {
  chat: 'in this chat’s stores',
  instance: 'across the instance',
}

/** A filing's store, as the effects list names it. */
export const FILE_STORE_LABEL: Record<FileEffectStore, string> = {
  project: 'the project',
  character: 'the character’s vault',
  general: 'Quilltap General',
}

/** An inventory gesture in the bench's words: `equip "Excalibur"`, `pick up "magic bow" (unequipped)`. */
export function describeBenchInventoryGesture(gesture: ResolvedInventoryGesture): string {
  const items = gesture.items.map((item) => `“${item}”`).join(', ')
  const verb = gesture.action === 'pick_up' ? 'pick up' : gesture.action
  return `${verb} ${items}${gesture.action === 'pick_up' && gesture.equip === false ? ' (unequipped)' : ''}`
}

/** The gesture's verb and mode, in the bench's words: "wear (add to slot top)", "take off … from top". */
export function gestureVerb(gesture: ResolvedWardrobeGesture): { verb: string; suffix: string } {
  switch (gesture.action) {
    case 'wear':
      return {
        verb: 'wear',
        suffix:
          gesture.mode && gesture.mode !== 'wear'
            ? ` (${gesture.mode.replace(/_/g, ' ')}${gesture.slot ? ` ${gesture.slot}` : ''})`
            : '',
      }
    case 'take_off':
      return { verb: 'take off', suffix: gesture.slot ? ` from ${gesture.slot}` : '' }
    case 'clear_slot':
      return { verb: 'clear', suffix: '' }
  }
}

/**
 * A dry-run gesture, in the bench's words. "Would attempt" when nobody sits in
 * the chair — the bench cannot know a garment exists without a wardrobe to
 * look in. With a character in the chair the server resolves each reference
 * through the applier's own lookup, so each item says what it would have
 * found ("would apply") or why it would be skipped ("would skip").
 */
export function describeBenchGesture(gesture: ResolvedWardrobeGesture): string {
  const items = gesture.items.map((item) => `“${item}”`).join(', ')
  const { verb, suffix } = gestureVerb(gesture)
  if (gesture.action === 'clear_slot') return `clear ${gesture.slot ?? 'a slot'}`
  return `${verb} ${items}${suffix}`
}
