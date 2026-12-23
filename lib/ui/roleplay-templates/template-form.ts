/**
 * The roleplay-template editor's form: its shape, its defaults, its option
 * tables, and the way between a stored template and what is being edited.
 * Shared by React's Roleplay Templates card
 * (`components/settings/roleplay-templates/`) and the Angular app's
 * (`web/src/app/surfaces/settings-cards/roleplay-templates/`).
 *
 * Client-safe.
 *
 * @module lib/ui/roleplay-templates/template-form
 */

import { generateFormattingPromptHint } from '@/lib/chat/template-prompt-hint'
import type { TemplateDelimiter, DelimiterAddOns, UnmarkedStyle } from '@/lib/schemas/template.types'
import { DEFAULT_TAG_TOKEN_PATTERN } from '@/lib/schemas/template.types'

export interface RoleplayTemplate {
  id: string
  name: string
  description: string | null
  systemPrompt: string
  isBuiltIn: boolean
  tags: string[]
  /** Delimiter entries for the formatting toolbar */
  delimiters: TemplateDelimiter[]
  /** Narration delimiters — single string (same open/close), [open, close] tuple, or null for unmarked prose */
  narrationDelimiters: string | [string, string] | null
  /** How text no delimiter claims is displayed */
  unmarkedStyle?: UnmarkedStyle | null
  /** Whether Markdown reads asterisks as bold/italic (default true) */
  markdownAsterisks?: boolean
  createdAt: string
  updatedAt: string
}

export interface DelimiterFormEntry {
  /** Which delimiter kind this entry authors. */
  kind: 'wrap' | 'linePrefix' | 'tagPrefix'
  name: string
  buttonName: string
  /** wrap only: 'single' = same open/close, 'pair' = different open/close */
  delimiterMode: 'single' | 'pair'
  delimiterOpen: string
  delimiterClose: string
  /** linePrefix only: the line-start marker (e.g. "// ") */
  marker: string
  /** tagPrefix only: opening bracket (e.g. "[") */
  tagOpen: string
  /** tagPrefix only: closing bracket (e.g. "]") */
  tagClose: string
  /** tagPrefix only: the inner-token constraint regex (default prefilled, editable) */
  tokenPattern: string
  style: string
  /** Hide the delimiter/prefix from the rendered output. */
  hideDelimiter: boolean
  /** wrap only: straight quotes in the delimiters also match curly ones. */
  matchCurlyQuotes: boolean
  /** wrap only: an unclosed span runs to the end of its paragraph. */
  closeOptional: boolean
  /** Layered text decorations applied on top of `style`. */
  addOns: DelimiterAddOns
}

/** All add-ons off — the starting point for a fresh delimiter row. */
export const EMPTY_ADD_ONS: DelimiterAddOns = {
  bold: false,
  italic: false,
  reverse: false,
  underline: 'none',
  border: 'none',
  font: '',
}

export interface TemplateFormData {
  name: string
  description: string
  systemPrompt: string
  /** 'single' = same open/close delimiter, 'pair' = different open/close, 'none' = unmarked prose */
  narrationDelimiterMode: 'single' | 'pair' | 'none'
  /** The delimiter string (single mode) or opening delimiter (pair mode) */
  narrationOpen: string
  /** Closing delimiter (pair mode only) */
  narrationClose: string
  /** Delimiter entries for the template */
  delimiters: DelimiterFormEntry[]
  /** Whether unmarked text gets a style of its own */
  unmarkedEnabled: boolean
  /** CSS class for unmarked text */
  unmarkedStyle: string
  /** Flourishes for unmarked text */
  unmarkedAddOns: DelimiterAddOns
  /** Whether Markdown reads asterisks as bold/italic */
  markdownAsterisks: boolean
}

export const EMPTY_DELIMITER: DelimiterFormEntry = {
  kind: 'wrap',
  name: '',
  buttonName: '',
  delimiterMode: 'single',
  delimiterOpen: '',
  delimiterClose: '',
  marker: '',
  tagOpen: '[',
  tagClose: ']',
  tokenPattern: DEFAULT_TAG_TOKEN_PATTERN,
  style: '',
  hideDelimiter: false,
  matchCurlyQuotes: false,
  closeOptional: false,
  addOns: { ...EMPTY_ADD_ONS },
}

export const INITIAL_FORM_DATA: TemplateFormData = {
  name: '',
  description: '',
  systemPrompt: '',
  narrationDelimiterMode: 'single',
  narrationOpen: '*',
  narrationClose: '*',
  delimiters: [],
  unmarkedEnabled: false,
  unmarkedStyle: 'qt-roleplay-plain',
  unmarkedAddOns: { ...EMPTY_ADD_ONS },
  markdownAsterisks: true,
}

/** Known CSS style options for delimiter entries */
export const STYLE_OPTIONS = [
  { value: 'qt-roleplay-plain', label: 'Plain (no chip — dress it with flourishes)' },
  { value: 'qt-roleplay-emphasis', label: 'Emphasis (italics; upright inside an italic voice)' },
  { value: 'qt-roleplay-quiet', label: 'Quiet (no chip — softer ink)' },
  { value: 'qt-chat-narration', label: 'Narration' },
  { value: 'qt-chat-dialogue', label: 'Dialogue' },
  { value: 'qt-chat-ooc', label: 'Out of Character' },
  { value: 'qt-chat-inner-monologue', label: 'Inner Monologue' },
  { value: 'qt-roleplay-1', label: 'Style 1 (high contrast)' },
  { value: 'qt-roleplay-2', label: 'Style 2 (high contrast)' },
  { value: 'qt-roleplay-3', label: 'Style 3 (high contrast)' },
  { value: 'qt-roleplay-4', label: 'Style 4 (high contrast)' },
  { value: 'qt-roleplay-danger', label: 'Danger' },
  { value: 'qt-roleplay-warning', label: 'Warning' },
  { value: 'qt-roleplay-success', label: 'Success' },
  { value: 'qt-roleplay-info', label: 'Info' },
  { value: 'qt-roleplay-muted', label: 'Muted' },
  { value: 'qt-roleplay-code', label: 'Code' },
]

/** Font choices offered by the per-delimiter add-on dropdown. */
export const FONT_OPTIONS: { value: DelimiterAddOns['font']; label: string }[] = [
  { value: '', label: 'Default' },
  { value: 'sans', label: 'Sans' },
  { value: 'serif', label: 'Serif' },
  { value: 'mono', label: 'Mono' },
  { value: 'display', label: 'Display' },
  { value: 'script', label: 'Script' },
]

/** Convert a TemplateDelimiter (any kind) to a form entry. */
function delimiterToFormEntry(d: TemplateDelimiter): DelimiterFormEntry {
  const base = {
    name: d.name,
    buttonName: d.buttonName,
    style: d.style,
    // Sensible defaults for the fields not used by this kind.
    delimiterMode: 'single' as const,
    delimiterOpen: '',
    delimiterClose: '',
    marker: '',
    tagOpen: '[',
    tagClose: ']',
    tokenPattern: DEFAULT_TAG_TOKEN_PATTERN,
    hideDelimiter: d.hideDelimiter ?? false,
    matchCurlyQuotes: false,
    closeOptional: false,
    addOns: { ...EMPTY_ADD_ONS, ...(d.addOns ?? {}) },
  }

  if (d.kind === 'linePrefix') {
    return { ...base, kind: 'linePrefix', marker: d.marker }
  }
  if (d.kind === 'tagPrefix') {
    return {
      ...base,
      kind: 'tagPrefix',
      delimiterMode: 'pair',
      tagOpen: d.open,
      tagClose: d.close,
      tokenPattern: d.tokenPattern || DEFAULT_TAG_TOKEN_PATTERN,
    }
  }

  // wrap
  const isPair = Array.isArray(d.delimiters)
  return {
    ...base,
    kind: 'wrap',
    delimiterMode: isPair ? 'pair' : 'single',
    delimiterOpen: isPair ? (d.delimiters as [string, string])[0] : (d.delimiters as string),
    delimiterClose: isPair ? (d.delimiters as [string, string])[1] : (d.delimiters as string),
    matchCurlyQuotes: d.matchCurlyQuotes ?? false,
    closeOptional: d.closeOptional ?? false,
  }
}

/** True if any add-on is non-default (so it's worth persisting). */
function hasAnyAddOn(a: DelimiterAddOns): boolean {
  return a.bold || a.italic || a.reverse || a.underline !== 'none' || a.border !== 'none' || a.font !== ''
}

/**
 * The hide/add-on decorations for a form entry, omitted when at their defaults so
 * simple delimiters stay lean in storage and exports.
 */
function decorationsFor(e: DelimiterFormEntry): { hideDelimiter?: boolean; addOns?: DelimiterAddOns } {
  return {
    ...(e.hideDelimiter ? { hideDelimiter: true } : {}),
    ...(hasAnyAddOn(e.addOns) ? { addOns: e.addOns } : {}),
  }
}

/** Convert form entries back to a TemplateDelimiter array, filtering empties. */
function formEntriesToDelimiters(entries: DelimiterFormEntry[]): TemplateDelimiter[] {
  return entries
    .filter(e => e.name.trim() && e.buttonName.trim())
    .map((e): TemplateDelimiter => {
      const name = e.name.trim()
      const buttonName = e.buttonName.trim()
      const style = e.style.trim() || 'qt-chat-narration'
      const deco = decorationsFor(e)

      if (e.kind === 'linePrefix') {
        return { kind: 'linePrefix', name, buttonName, marker: e.marker, style, ...deco }
      }
      if (e.kind === 'tagPrefix') {
        return {
          kind: 'tagPrefix',
          name,
          buttonName,
          open: e.tagOpen,
          close: e.tagClose,
          tokenPattern: e.tokenPattern.trim() || undefined,
          style,
          ...deco,
        }
      }
      return {
        kind: 'wrap',
        name,
        buttonName,
        delimiters: e.delimiterMode === 'pair'
          ? [e.delimiterOpen, e.delimiterClose] as [string, string]
          : e.delimiterOpen,
        style,
        ...deco,
        ...(e.matchCurlyQuotes ? { matchCurlyQuotes: true } : {}),
        ...(e.closeOptional ? { closeOptional: true } : {}),
      }
    })
}

/** The form's narration choice as stored: a string, a pair, or null (unmarked prose). */
function narrationFromForm(f: TemplateFormData): string | [string, string] | null {
  if (f.narrationDelimiterMode === 'none') return null
  return f.narrationDelimiterMode === 'pair' ? [f.narrationOpen, f.narrationClose] : f.narrationOpen
}

/** The form's unmarked-text style as stored, or null when unstyled. */
function unmarkedFromForm(f: TemplateFormData): UnmarkedStyle | null {
  if (!f.unmarkedEnabled) return null
  const style = f.unmarkedStyle.trim() || 'qt-roleplay-plain'
  return hasAnyAddOn(f.unmarkedAddOns) ? { style, addOns: f.unmarkedAddOns } : { style }
}

/** Populate the form from a stored template (edit and copy-as-new share it). */
export function templateToFormData(template: RoleplayTemplate, name: string): TemplateFormData {
  const delimiters = template.narrationDelimiters
  const isPair = Array.isArray(delimiters)
  const unmarked = template.unmarkedStyle ?? null
  return {
    name,
    description: template.description || '',
    systemPrompt: template.systemPrompt,
    narrationDelimiterMode: delimiters === null ? 'none' : isPair ? 'pair' : 'single',
    narrationOpen: isPair ? delimiters[0] : (delimiters || '*'),
    narrationClose: isPair ? delimiters[1] : (delimiters || '*'),
    delimiters: (template.delimiters || []).map(delimiterToFormEntry),
    unmarkedEnabled: unmarked !== null,
    unmarkedStyle: unmarked?.style ?? INITIAL_FORM_DATA.unmarkedStyle,
    unmarkedAddOns: { ...EMPTY_ADD_ONS, ...(unmarked?.addOns ?? {}) },
    markdownAsterisks: template.markdownAsterisks ?? true,
  }
}

/** What a save sends. */
export function templatePayload(formData: TemplateFormData) {
  return {
    name: formData.name,
    description: formData.description,
    systemPrompt: formData.systemPrompt,
    narrationDelimiters: narrationFromForm(formData),
    delimiters: formEntriesToDelimiters(formData.delimiters),
    unmarkedStyle: unmarkedFromForm(formData),
    markdownAsterisks: formData.markdownAsterisks,
  }
}

/** The form with a formatting paragraph, drafted from its delimiters, appended to the prompt. */
export function withFormattingHint(prev: TemplateFormData): TemplateFormData {
  const hint = generateFormattingPromptHint(
    formEntriesToDelimiters(prev.delimiters),
    narrationFromForm(prev),
    { markdownAsterisks: prev.markdownAsterisks },
  )
  if (!hint) return prev
  const separator = prev.systemPrompt.trim() ? '\n\n' : ''
  return { ...prev, systemPrompt: prev.systemPrompt + separator + hint }
}

/** One delimiter row with one text field changed. */
export function withDelimiterField(
  d: DelimiterFormEntry,
  field: keyof DelimiterFormEntry,
  value: string,
): DelimiterFormEntry {
  const updated = { ...d, [field]: value } as DelimiterFormEntry
  // Sync close delimiter in single mode (wrap only)
  if (field === 'delimiterOpen' && d.delimiterMode === 'single') {
    updated.delimiterClose = value
  }
  if (field === 'delimiterMode' && value === 'single') {
    updated.delimiterClose = updated.delimiterOpen
  }
  // Seed the token pattern the first time a rule becomes a tag prefix.
  if (field === 'kind' && value === 'tagPrefix' && !updated.tokenPattern.trim()) {
    updated.tokenPattern = DEFAULT_TAG_TOKEN_PATTERN
  }
  return updated
}
