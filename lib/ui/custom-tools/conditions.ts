/**
 * The condition chips of Pascal's Workbench without their markup: what each
 * subject may be asked, how a chip is re-seated on a new one, and the rule
 * that a line tests each thing once. Shared by both UIs (5.0 port).
 *
 * @module lib/ui/custom-tools/conditions
 */

import {
  COMPARATOR_KEYS,
  CONTAINMENT_KEYS,
  ORDERING_KEYS,
  valueTypeOf,
  type ComparatorKey,
  type OutcomeState,
  type ValueType,
} from '@/lib/pascal/custom-tool.types'
import { AGGREGATE_FOLDS, AGGREGATE_SCOPES } from '@/lib/pascal/inventory-aggregate'
import {
  EQUALITY_COMPARATORS,
  comparatorsForType,
  conditionSlotKey,
  gateConditionSlotKey,
  groupsOf,
  legalInventoryStateTest,
  legalNumberTest,
  nextDraftId,
  subjectValueType,
  type ConditionJoiner,
  type ConditionOperand,
  type ConditionSubject,
  type DraftCondition,
  type DraftGateCondition,
  type DraftParameter,
  type GateMode,
  type LiteralOperand,
  type ToolDraft,
} from '@/lib/pascal/tool-draft'

import { COMPARATOR_LABELS } from './comparator-labels'

// ---------------------------------------------------------------------------
// Key boxes
// ---------------------------------------------------------------------------

/** The derived fields a `progress` key may name, as the key boxes' titles list them. */
export const PROGRESS_KEY_FIELDS =
  'percent, complete, remainingMs, state, started, elapsedMs, startTime, endTime, name, elapsed, remaining, quantity, public, openEnded (an open-ended one has no percent, remainingMs, endTime or remaining)'

/** A progress key box's title; `ending` says what a progression the character lacks does to the test. */
export function progressKeyTitle(ending: string): string {
  return `A progression of the invoking character, keyed "<id>.<field>" — ${PROGRESS_KEY_FIELDS}. A progression they do not carry ${ending}.`
}

/** Every skeleton the Insert-key helper offers, in reading order. */
export const AGGREGATE_KEY_SKELETONS: string[] = AGGREGATE_SCOPES.flatMap((scope) => [
  `${scope}.count`,
  `${scope}.names`,
  `${scope}.titles`,
  `${scope}.metadata.`,
  ...AGGREGATE_FOLDS.map((fold) => `${scope}.metadata.<key>.${fold}`),
])

/** What the aggregate key box says of itself. */
export const AGGREGATE_KEY_TITLE =
  'One attribute across everything in a scope. Scopes: equipped (in this chat), owned (in their own vault, ' +
  'equipped or not), reachable (everything they can see). Fields: count, names, titles, metadata.<key> (a list ' +
  'of the objects’ values), or metadata.<key>.min / .max / .sum / .count (a number). A list matches = when any ' +
  'entry does; ordering needs a fold.'

/** The key a skeleton makes. A fold skeleton keeps whatever key is already typed, if any. */
export function aggregateKeyFromSkeleton(skeleton: string, current: string): string {
  const typedKey = /^[a-z]+\.metadata\.(.+?)(?:\.(?:min|max|sum|count))?$/.exec(current.trim())?.[1]
  return skeleton.replace('<key>', typedKey ?? 'key')
}

// ---------------------------------------------------------------------------
// Literal operands
// ---------------------------------------------------------------------------

/** The operand a picker choice produces from the one being replaced. */
export function literalOfKind(kind: LiteralOperand['kind'], current: LiteralOperand): LiteralOperand {
  if (kind === 'number') return { kind: 'number', text: current.kind === 'string' ? current.text : '' }
  if (kind === 'string') return { kind: 'string', text: current.kind === 'number' ? current.text : '' }
  return { kind: 'boolean', value: true }
}

// ---------------------------------------------------------------------------
// One test of a thing per line
// ---------------------------------------------------------------------------

/**
 * What a change to one chip comes to under the one-key-per-line rule. One
 * comparator object carries each key once, so an edit that would put a chip on
 * the same slot as another chip of its line `collides`; another line is
 * another object, and may repeat it.
 *
 * Typing is the exception (#266). A key is typed a character at a time, and
 * on the way to `hp_max` it passes through `hp` — refusing that keystroke
 * would make the key untypeable. So an edit `isKeyEdit` says only changes the
 * typed key is always applied; while it collides the notice stays up (and
 * `validateDraft` refuses the save), and it clears once the key moves on. An
 * edit that leaves a colliding chip's slot alone (its operand) is applied
 * too. Only a discrete change that *lands* on a taken slot — a subject or
 * comparator picked from a list — is `refused`.
 */
export function judgeLineSlotEdit<C extends { id: string; joiner?: ConditionJoiner }>(
  conditions: readonly C[],
  next: C,
  sameSlot: (a: C, b: C) => boolean,
  isKeyEdit: (prev: C, next: C) => boolean,
): { collides: boolean; refused: boolean } {
  const { id } = next
  const prev = conditions.find((c) => c.id === id)
  const line = groupsOf(conditions).find((group) => group.some((c) => c.id === id)) ?? []
  const collides = line.some((c) => c.id !== id && sameSlot(c, next))
  return { collides, refused: collides && !(prev && (sameSlot(prev, next) || isKeyEdit(prev, next))) }
}

// ---------------------------------------------------------------------------
// The gate
// ---------------------------------------------------------------------------

export const GATE_MODE_OPTIONS: Array<{ mode: GateMode; label: string; title: string }> = [
  { mode: 'none', label: 'Anyone', title: 'Every character in the scene is offered this tool' },
  {
    mode: 'available',
    label: 'Only show if…',
    title: 'Offer it only to a character whose fact sheet passes every test below',
  },
  {
    mode: 'withheld',
    label: 'Do not show if…',
    title: 'Withhold it from a character whose fact sheet passes every test below',
  },
]

/**
 * What each subject may be asked: a state is = / ≠, a count is a number.
 * Everything else offers every comparator — a metadata key's stored type is
 * unknowable here, and whether an aggregate's key is a list or a number is
 * the validator's to flag, beside the chip.
 */
export function gateComparatorsFor(subject: DraftGateCondition['subject']): readonly ComparatorKey[] {
  if (subject === 'inventory') return EQUALITY_COMPARATORS
  if (subject === 'inventoryCount') return comparatorsForType('number')
  return COMPARATOR_KEYS
}

/** The same chip on a new subject, its comparator and operand made legal there. */
export function withGateSubject(
  condition: DraftGateCondition,
  subject: DraftGateCondition['subject'],
): DraftGateCondition {
  if (subject === 'inventory') {
    return { ...condition, subject, ...legalInventoryStateTest(condition.comparator, condition.operand) }
  }
  if (subject === 'inventoryCount') {
    return {
      ...condition,
      subject,
      ...legalNumberTest(condition.comparator, condition.operand, { comparator: 'gte', text: '1' }),
    }
  }
  return { ...condition, subject }
}

export function sameGateSlot(a: DraftGateCondition, b: DraftGateCondition): boolean {
  return a.subject === b.subject && gateConditionSlotKey(a) === gateConditionSlotKey(b)
}

export function describeGateSlot(next: DraftGateCondition): string {
  return `A line of the gate can test “${next.key}” with ${COMPARATOR_LABELS[next.comparator]} only once.`
}

/** Typing a key passes through other keys on the way (#266). */
export function isGateKeyEdit(prev: DraftGateCondition, next: DraftGateCondition): boolean {
  return prev.subject === next.subject && prev.comparator === next.comparator && prev.key !== next.key
}

/** The chip *add condition* gives the gate. */
export function newGateCondition(): DraftGateCondition {
  return {
    id: nextDraftId('new-gate'),
    subject: 'metadata',
    key: '',
    comparator: 'eq',
    operand: { kind: 'boolean', value: true },
  }
}

// ---------------------------------------------------------------------------
// The outcome table
// ---------------------------------------------------------------------------

export const OUTCOME_STATE_OPTIONS: Array<{ state: OutcomeState; label: string; badge: string }> = [
  { state: 'success', label: 'success', badge: 'qt-badge qt-badge-success' },
  { state: 'partial', label: 'partial', badge: 'qt-badge qt-badge-warning' },
  { state: 'failure', label: 'failure', badge: 'qt-badge qt-badge-destructive' },
  { state: 'info', label: 'info', badge: 'qt-badge qt-badge-info' },
]

/** Serialize a subject select value; `param:` and `metadata` carry extra state. */
export function subjectSelectValue(subject: ConditionSubject): string {
  return subject.kind === 'param' ? `param:${subject.name}` : subject.kind
}

export function sameConditionSlot(a: DraftCondition, b: DraftCondition): boolean {
  return conditionSlotKey(a) === conditionSlotKey(b)
}

/**
 * An edit that changes only a chip's typed key (metadata, progress or an
 * inventory reference) — let through the line-slot guard while it collides,
 * since a key is typed one character at a time (#266).
 */
export function isConditionKeyEdit(prev: DraftCondition, next: DraftCondition): boolean {
  if (prev.comparator !== next.comparator || prev.subject.kind !== next.subject.kind) return false
  if (!('key' in prev.subject) || !('key' in next.subject)) return false
  return prev.subject.key !== next.subject.key
}

export function describeConditionSlot(condition: Pick<DraftCondition, 'subject' | 'comparator'>): string {
  const label = COMPARATOR_LABELS[condition.comparator]
  switch (condition.subject.kind) {
    case 'value':
      return `A line can test ${label} on the value only once.`
    case 'roll':
      return `A line can test ${label} on the raw roll only once.`
    case 'param':
      return `A line can test ${label} on "${condition.subject.name}" only once.`
    case 'metadata':
      return `A line can test ${label} on metadata "${condition.subject.key}" only once.`
    case 'progress':
      return `A line can test ${label} on progress "${condition.subject.key}" only once.`
    case 'llm':
      return `A line can test ${label} on the consult's answer only once.`
    case 'llm-ok':
      return 'A line can test whether the consult succeeded only once.'
    case 'inventory':
      return `A line can test ${label} on the state of "${condition.subject.key}" only once.`
    case 'inventoryCount':
      return `A line can test ${label} on the equipped count of "${condition.subject.key}" only once.`
    case 'inventoryAggregate':
      return `A line can test ${label} on the aggregate "${condition.subject.key}" only once.`
  }
}

/** The chip *add condition* gives a row: a free slot on its last line, so it never lands on a duplicate. */
export function newCondition(conditions: readonly DraftCondition[]): DraftCondition {
  const base: DraftCondition = {
    id: nextDraftId('new-cond'),
    subject: { kind: 'value' },
    comparator: 'gte',
    operand: { kind: 'number', text: '' },
  }
  const lines = groupsOf(conditions)
  const taken = new Set((lines[lines.length - 1] ?? []).map(conditionSlotKey))
  const comparators: ComparatorKey[] = ['gte', 'gt', 'lte', 'lt', 'eq', 'neq']
  for (const subject of [{ kind: 'value' } as const, { kind: 'roll' } as const]) {
    for (const comparator of comparators) {
      if (!taken.has(conditionSlotKey({ subject, comparator }))) return { ...base, subject, comparator }
    }
  }
  // Every value/roll slot is taken; fall back to a metadata chip.
  return { ...base, subject: { kind: 'metadata', key: '' } }
}

/**
 * The type a subject is known to have; null where it is unknowable at
 * authoring time — a metadata key's stored value, or whatever the consulted
 * model chooses to answer.
 */
export function typeOfSubject(subject: ConditionSubject, parameters: readonly DraftParameter[]): ValueType | null {
  return subjectValueType(subject, new Map(parameters.map((p) => [p.name, p] as const)))
}

/**
 * Metadata and the consult's answer offer every comparator — the stored type
 * is unknowable at authoring time (§4.4.1). String subjects offer equality
 * and containment; boolean subjects only = and ≠; numbers cannot contain.
 * An aggregate offers everything: whether its key reads as a list or a
 * number is the validator's to flag beside the chip, so typing the key never
 * yanks the comparator out from under the author.
 */
export function conditionComparators(subject: ConditionSubject, subjectType: ValueType | null): readonly ComparatorKey[] {
  if (subject.kind === 'inventory') return EQUALITY_COMPARATORS
  return subject.kind === 'inventoryAggregate' ? COMPARATOR_KEYS : comparatorsForType(subjectType)
}

/** Whether nothing declared says what type the subject holds. */
export function subjectTypeUnknowable(subject: ConditionSubject, subjectType: ValueType | null): boolean {
  return (
    subject.kind === 'metadata' ||
    subject.kind === 'progress' ||
    subject.kind === 'llm' ||
    (subject.kind === 'inventoryAggregate' && subjectType === null)
  )
}

/** Parameters an operand reference may name, mirroring `validateComparator`. */
export function eligibleOperandParams(
  { subject, comparator }: Pick<DraftCondition, 'subject' | 'comparator'>,
  parameters: readonly DraftParameter[],
): string[] {
  const subjectType = typeOfSubject(subject, parameters)
  const ordering = ORDERING_KEYS.has(comparator)
  return parameters
    .filter((p) => {
      if (!p.name) return false
      // A substring must be text whatever the subject turns out to hold.
      if (CONTAINMENT_KEYS.has(comparator)) return p.type === 'string'
      if (subjectTypeUnknowable(subject, subjectType)) {
        // With the subject's type unknown, no reference can be ruled
        // incompatible — ordering still demands a number, though.
        return !ordering || p.type === 'number' || p.type === 'integer'
      }
      const paramType = valueTypeOf(p.type)
      if (ordering) return paramType === 'number'
      return subjectType === null || paramType === subjectType
    })
    .map((p) => p.name)
}

/** The subject a select value names; a kind that has a key keeps the one already typed for it. */
function subjectFromSelect(value: string, subject: ConditionSubject): ConditionSubject {
  if (value === 'value') return { kind: 'value' }
  if (value === 'roll') return { kind: 'roll' }
  if (value === 'metadata') return { kind: 'metadata', key: subject.kind === 'metadata' ? subject.key : '' }
  if (value === 'progress') return { kind: 'progress', key: subject.kind === 'progress' ? subject.key : '' }
  if (value === 'llm') return { kind: 'llm' }
  if (value === 'llm-ok') return { kind: 'llm-ok' }
  if (value === 'inventoryAggregate') {
    return { kind: 'inventoryAggregate', key: subject.kind === 'inventoryAggregate' ? subject.key : '' }
  }
  if (value === 'inventory' || value === 'inventoryCount') {
    const key = subject.kind === 'inventory' || subject.kind === 'inventoryCount' ? subject.key : ''
    return { kind: value, key }
  }
  return { kind: 'param', name: value.slice('param:'.length) }
}

/** The same chip on the subject a select value names, its comparator and operand made legal for that subject's type. */
export function withConditionSubject(
  condition: DraftCondition,
  value: string,
  parameters: readonly DraftParameter[],
): DraftCondition {
  const nextSubject = subjectFromSelect(value, condition.subject)
  const nextType = typeOfSubject(nextSubject, parameters)
  let nextComparator = condition.comparator
  let nextOperand: ConditionOperand = condition.operand
  if (nextSubject.kind === 'inventory') {
    // A state is tested with = or ≠ against one of the four states.
    ;({ comparator: nextComparator, operand: nextOperand } = legalInventoryStateTest(nextComparator, nextOperand))
  } else if (nextType === 'number') {
    ;({ comparator: nextComparator, operand: nextOperand } = legalNumberTest(nextComparator, nextOperand, {
      comparator: 'eq',
    }))
  } else {
    if ((nextType === 'string' || nextType === 'boolean') && ORDERING_KEYS.has(nextComparator)) nextComparator = 'eq'
    if (nextType === 'boolean' && CONTAINMENT_KEYS.has(nextComparator)) nextComparator = 'eq'
    if (nextType === 'boolean' && nextOperand.kind !== 'param') nextOperand = { kind: 'boolean', value: true }
    else if (nextType === 'string' && nextOperand.kind === 'number') {
      nextOperand = { kind: 'string', text: nextOperand.text }
    }
  }
  return { ...condition, subject: nextSubject, comparator: nextComparator, operand: nextOperand }
}

/** The blank literal a chip goes back to when it stops naming a parameter. */
export function blankLiteral(comparator: ComparatorKey, subjectType: ValueType | null): LiteralOperand {
  if (CONTAINMENT_KEYS.has(comparator) || subjectType === 'string') return { kind: 'string', text: '' }
  return subjectType === 'boolean' ? { kind: 'boolean', value: true } : { kind: 'number', text: '' }
}

/**
 * Suggest a key the author demonstrably cares about: the first `kind` key
 * already tested in this tool's `when` objects (§4.4.2).
 */
export function firstTestedKey(draft: Pick<ToolDraft, 'outcomes'>, kind: 'metadata' | 'progress'): string | undefined {
  for (const o of draft.outcomes) {
    for (const condition of o.conditions) {
      if (condition.subject.kind === kind && condition.subject.key.trim() !== '') return condition.subject.key
    }
  }
  return undefined
}
