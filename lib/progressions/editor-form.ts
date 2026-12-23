/**
 * The progression editor's form, and what a write to the reserved
 * `progressions` key of `metadata.json` starts from. Moved as it was from
 * `components/characters/progressions/ProgressionEditorModal.tsx` and
 * `useCharacterProgressions.ts` (5.0 port, L11), which import it; shared by
 * both UIs.
 *
 * @module lib/progressions/editor-form
 */

import { slugify } from '@/lib/utils/slug'

import { UNIT_MS } from './engine'
import { PROGRESSIONS_METADATA_KEY, ProgressionSchema, TimeIncrementSchema, type Progression, type TimeIncrement } from './schema'

/** How a cadence is chosen in the form; `<n><unit>` splits into its two parts. */
export type CadenceMode = 'turn' | 'increment' | 'period'

export const PERIOD_UNITS: Array<{ value: string; label: string }> = [
  { value: 's', label: 'seconds' },
  { value: 'm', label: 'minutes' },
  { value: 'h', label: 'hours' },
  { value: 'd', label: 'days' },
  { value: 'w', label: 'weeks' },
]

export const INCREMENTS = TimeIncrementSchema.options

export const PLACEHOLDER_LEGEND: Array<[string, string]> = [
  ['{{name}}', 'the progression’s name'],
  ['{{description}}', 'your sentence above, or nothing'],
  ['{{elapsed}}', '“20 weeks, 3 days”'],
  ['{{elapsedWhole}}', '“20 weeks”'],
  ['{{remaining}}', 'the same, counting down'],
  ['{{remainingWhole}}', 'whole units only'],
  ['{{percent}}', 'a whole number, 0–100'],
  ['{{quantity}}', '“0.3/1.0 MJ”, or nothing'],
  ['{{start}}', 'when it began (wall clock)'],
  ['{{end}}', 'when it ends (wall clock)'],
  ['{{increment}}', 'the unit word — “week”'],
]

/** The placeholder names the template knows, from the legend's own tokens. */
const PLACEHOLDER_NAMES = PLACEHOLDER_LEGEND.map(([token]) => token.slice(2, -2))

/**
 * A known placeholder name written with the wrong brackets — `((elapsed))`,
 * `{elapsed}`, `[[elapsed]]` — which substitution leaves verbatim. Returns the
 * first such name, so the editor can say what to type instead.
 */
export function misbracketedPlaceholder(template: string): string | null {
  const pattern = /(\(\(|\[\[|(?<!\{)\{(?!\{))\s*([A-Za-z]+)\s*(\)\)|\]\]|(?<!\})\}(?!\}))/g
  for (const match of template.matchAll(pattern)) {
    if (PLACEHOLDER_NAMES.includes(match[2])) return match[2]
  }
  return null
}

/** The placeholders that speak of an end, a total or a fraction: empty for an open-ended progression. */
const END_ONLY_PLACEHOLDERS = ['remaining', 'remainingWhole', 'end', 'percent', 'quantity']

/**
 * The placeholders in a template that an open-ended progression renders as
 * nothing, in the order written, each once — so the editor can say which
 * ones will leave a hole in the sentence.
 */
export function endOnlyPlaceholdersIn(template: string): string[] {
  const found: string[] = []
  for (const match of template.matchAll(/\{\{\s*([A-Za-z]+)\s*\}\}/g)) {
    if (END_ONLY_PLACEHOLDERS.includes(match[1]) && !found.includes(match[1])) found.push(match[1])
  }
  return found
}

/** The form's own state — every field a string, as an input gives it. */
export interface ProgressionForm {
  id: string
  name: string
  description: string
  start: string
  end: string
  /** No end: it counts up from the start. `end` is kept so unticking restores it. */
  openEnded: boolean
  increment: TimeIncrement
  percentageReport: boolean
  isPublic: boolean
  cadenceMode: CadenceMode
  periodCount: string
  periodUnit: string
  hasQuantity: boolean
  quantityTotal: string
  quantityUnit: string
  quantityPrecision: string
  reportTemplate: string
  onComplete: 'keep' | 'once'
}

/** An ISO instant as a `datetime-local` value, in the BROWSER's zone. */
export function toLocalInput(iso: string): string {
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return ''
  const local = new Date(ms - new Date(ms).getTimezoneOffset() * 60_000)
  return local.toISOString().slice(0, 16)
}

/** The reverse: a `datetime-local` reading as a real instant with an offset. */
function fromLocalInput(value: string): string | null {
  const ms = Date.parse(value)
  if (Number.isNaN(ms)) return null
  return new Date(ms).toISOString()
}

export function initialForm(editing: { id: string; progression: Progression } | null): ProgressionForm {
  if (!editing) {
    const now = Date.now()
    return {
      id: '',
      name: '',
      description: '',
      start: toLocalInput(new Date(now).toISOString()),
      end: toLocalInput(new Date(now + UNIT_MS.hour).toISOString()),
      openEnded: false,
      increment: 'minute',
      percentageReport: true,
      isPublic: true,
      cadenceMode: 'turn',
      periodCount: '1',
      periodUnit: 'h',
      hasQuantity: false,
      quantityTotal: '1',
      quantityUnit: '',
      quantityPrecision: '1',
      reportTemplate: '',
      onComplete: 'keep',
    }
  }

  const p = editing.progression
  const period = /^([1-9]\d{0,4})([smhdw])$/.exec(p.reportFrequency)

  return {
    id: editing.id,
    name: p.name,
    description: p.description ?? '',
    start: toLocalInput(p.startTime),
    // An open-ended entry has no end to show; seed a year on, should it gain one.
    end: toLocalInput(p.endTime ?? new Date(Date.parse(p.startTime) + UNIT_MS.year).toISOString()),
    openEnded: p.endTime === undefined,
    increment: p.timeIncrement,
    percentageReport: p.percentageReport,
    isPublic: p.public,
    cadenceMode: p.reportFrequency === 'turn' ? 'turn' : p.reportFrequency === 'increment' ? 'increment' : 'period',
    periodCount: period?.[1] ?? '1',
    periodUnit: period?.[2] ?? 'h',
    hasQuantity: p.quantity !== undefined,
    quantityTotal: String(p.quantity?.total ?? 1),
    quantityUnit: p.quantity?.unit ?? '',
    quantityPrecision: String(p.quantity?.precision ?? 1),
    reportTemplate: p.reportTemplate ?? '',
    onComplete: p.onComplete,
  }
}

/** The form as a progression, or the first thing wrong with it. */
export function toProgression(form: ProgressionForm): { ok: true; value: Progression } | { ok: false; reason: string } {
  const startTime = fromLocalInput(form.start)
  const endTime = form.openEnded ? null : fromLocalInput(form.end)
  if (!startTime) return { ok: false, reason: 'The start needs a date and a time.' }
  if (!form.openEnded && !endTime) return { ok: false, reason: 'The end needs a date and a time.' }

  const candidate: Record<string, unknown> = {
    name: form.name.trim(),
    startTime,
    ...(endTime ? { endTime } : {}),
    timeIncrement: form.increment,
    percentageReport: form.percentageReport,
    public: form.isPublic,
    reportFrequency:
      form.cadenceMode === 'period' ? `${form.periodCount}${form.periodUnit}` : form.cadenceMode,
    onComplete: form.onComplete,
  }
  if (form.description.trim() !== '') candidate.description = form.description.trim()
  if (form.reportTemplate.trim() !== '') candidate.reportTemplate = form.reportTemplate.trim()
  // An amount fills as the span runs; an open-ended one has none to fill.
  if (form.hasQuantity && !form.openEnded) {
    candidate.quantity = {
      total: Number(form.quantityTotal),
      unit: form.quantityUnit.trim(),
      precision: Number(form.quantityPrecision),
    }
  }

  const parsed = ProgressionSchema.safeParse(candidate)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    return { ok: false, reason: `${issue.path.join('.') || 'This entry'}: ${issue.message}` }
  }
  return { ok: true, value: parsed.data }
}

/** What a write to the reserved key starts from: the raw object, or null when the key itself is unreadable. */
export type RawProgressions = Record<string, unknown> | null

/** The vault's raw `progressions` object, untouched by parsing. `{}` when absent; null when not an object. */
export function rawProgressionsOf(metadata: unknown): RawProgressions {
  if (typeof metadata !== 'object' || metadata === null || Array.isArray(metadata)) return {}
  const raw = (metadata as Record<string, unknown>)[PROGRESSIONS_METADATA_KEY]
  if (raw === undefined) return {}
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  return raw as Record<string, unknown>
}

export const UNREADABLE_KEY_MESSAGE =
  'The progressions entry in metadata.json is not an object, so nothing can be added beside it. Mend the file first.'

/**
 * Coerce a display name into a progression id, the way the subprompts editor
 * coerces a title into a filename: accents folded, lowercase, non-identifier
 * runs collapsed to a hyphen, and a leading letter guaranteed because the pattern demands one.
 */
export function idFromName(name: string): string {
  return slugify(name, { maxLength: 64, fallback: 'progression', leadingLetter: 'p-', trimAfterCut: false })
}
