/**
 * What the Workbench's form says and makes of what is typed in it, without its
 * markup.
 *
 * @module lib/ui/custom-tools/builder
 */

import type { InterventionFieldKey } from '@/lib/pascal/custom-tool.types'
import { rangeRollSpan, transformSpan } from '@/lib/pascal/roll-span'
import {
  nextDraftId,
  parseNumberText,
  type DraftParameter,
  type DraftRollRange,
  type NumberOrParamValue,
  type ToolDraft,
} from '@/lib/pascal/tool-draft'

/** Strip a typed name down to the identifier grammar, live. */
export function coerceIdentifier(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .replace(/^[^a-z]+/, '')
    .slice(0, 64)
}

/** The research choice under the Consult toggle, with each option's helper line. */
export const RESEARCH_OPTIONS: ReadonlyArray<{ value: ToolDraft['llmResearch']; label: string; helper: string }> = [
  {
    value: 'none',
    label: 'No research',
    helper: 'One question to the utility model, with nothing but the prompt to go on. Quick, cheap, and none the wiser.',
  },
  {
    value: 'chat',
    label: 'This chat’s stores',
    helper:
      'The answer is researched in the document stores the character who ran the tool can already read, and not a shelf further.',
  },
  {
    value: 'instance',
    label: 'The whole instance',
    helper: 'The answer is researched across everything in the instance.',
  },
]

/** Said of every researched consult, whichever reach. */
export const RESEARCHED_CONSULT_NOTE =
  'A researched consult reads the conversation it is run from, runs on the Brahma inline model, and may take some minutes about it.'

/** The plain warning the instance reach carries. */
export const INSTANCE_RESEARCH_WARNING =
  'Warning: the answer may draw on anything in this instance — every vault, every other conversation, ' +
  'concealed documents included — and it will be posted into the scene.'

/** The parameter *Add parameter* makes. */
export function newDraftParameter(): DraftParameter {
  return {
    id: nextDraftId('new-param'),
    name: '',
    type: 'number',
    defaultValue: '0',
    description: '',
    min: '',
    max: '',
  }
}

/**
 * What changing a parameter's type changes: the default is re-seated in the
 * new type's widget. One drawn from state or an object leaves its fallback, and
 * one that is no number (a word, a yes/no) starts a numeric parameter at 0.
 */
export function parameterOfType(param: DraftParameter, type: DraftParameter['type']): Partial<DraftParameter> {
  const held = param.defaultValue
  const text = String((typeof held === 'object' ? held.fallback : held) ?? '')
  const numeric = type === 'number' || type === 'integer'
  return {
    type,
    defaultValue: type === 'boolean' ? false : numeric && !Number.isFinite(parseNumberText(text)) ? '0' : text,
    ...(type === 'string' || type === 'boolean' ? { min: '', max: '' } : {}),
  }
}

/**
 * What a range roll will do, in a sentence; when it is fully literal, with the
 * bounds of its values in interval notation: a square bracket for an end that
 * can be reached, a round one for an end that cannot.
 */
export function describeRollRange(r: DraftRollRange): string {
  const part = (value: NumberOrParamValue, fallback: string) =>
    value.kind === 'param'
      ? `“${value.name}”`
      : value.kind === 'state'
        ? `state:${value.path}`
        : value.kind === 'inventory'
          ? `inventory:${value.path}`
          : value.text.trim() === ''
          ? fallback
          : value.text.trim()

  const min = part(r.min, '0')
  const max = part(r.max, '1')
  const pieces = [`Draws uniformly in [${min}, ${max})`]
  const multiplier = part(r.multiplier, '1')
  if (multiplier !== '1') pieces.push(`then ×${multiplier}`)
  const offset = part(r.offset, '0')
  if (offset !== '0') pieces.push(offset.startsWith('-') ? `then −${offset.slice(1)}` : `then +${offset.replace(/^\+/, '')}`)
  if (r.round) pieces.push('then rounds')

  const sentence = `${pieces.join(', ')}.`

  // When fully literal, also show the resulting value bounds.
  const allLiteral = [r.min, r.max, r.multiplier, r.offset].every((v) => v.kind === 'literal')
  if (!allLiteral) return sentence
  const minN = r.min.kind === 'literal' && r.min.text.trim() !== '' ? parseNumberText(r.min.text) : 0
  const maxN = r.max.kind === 'literal' && r.max.text.trim() !== '' ? parseNumberText(r.max.text) : 1
  const multiplierN = r.multiplier.kind === 'literal' && r.multiplier.text.trim() !== '' ? parseNumberText(r.multiplier.text) : 1
  const offsetN = r.offset.kind === 'literal' && r.offset.text.trim() !== '' ? parseNumberText(r.offset.text) : 0
  if (![minN, maxN, multiplierN, offsetN].every(Number.isFinite)) return sentence
  // The runner refuses a low bound above the high one, so there is nothing to say of it.
  if (minN > maxN) return sentence
  // The runner's own arithmetic: which end is open, and what rounding reaches.
  const span = transformSpan(rangeRollSpan(minN, maxN), multiplierN, offsetN, r.round)
  // `+ 0` prints a negative zero (0 × −10) as 0.
  return `${sentence} Values land in ${span.minExclusive ? '(' : '['}${span.min + 0}, ${span.max + 0}${span.maxExclusive ? ')' : ']'}.`
}

/** Whether a tool-level field is shown in the hold dialog (absent key = shown). */
export function isToolFieldShown(draft: ToolDraft, key: InterventionFieldKey): boolean {
  return draft.intervention.fields[key] !== false
}

/** A new draft with a tool-level field shown or hidden; showing deletes the key. */
export function withToolFieldShown(draft: ToolDraft, key: InterventionFieldKey, shown: boolean): ToolDraft {
  const fields = { ...draft.intervention.fields }
  if (shown) delete fields[key]
  else fields[key] = false
  return { ...draft, intervention: { ...draft.intervention, fields } }
}
