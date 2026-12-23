/**
 * Calliope's Atelier — what the Custom CSS section shows, read from a draft.
 *
 * Pure and client-safe (Calliope Live, Spec G, Stage 2): the markers the
 * code editor draws from the draft's issues, and the three reference lists
 * that stand in for completion (decision 3) — the hook catalogue with every
 * selector a hook can be written as, the registry tokens and the draft's
 * primitives with the value in force, and the draft's images — each with
 * the text that choosing it inserts.
 *
 * @module lib/ui/theme-editor/styles-model
 */

import { THEME_TOKENS, primitiveVar, type ResolvedTheme, type ThemeTokensDocument } from '@/lib/themes/engine/client'
import type { DraftDetail } from '@/lib/themes/drafts/types'
import type { EditorMode } from '@/lib/themes/editor-model'

type DraftIssue = DraftDetail['issues'][number]

/** A problem on a line of the stylesheet, as the code editor's markers take it. */
export interface StylesheetMarker {
  line: number
  severity: DraftIssue['severity']
  message: string
}

// ---------------------------------------------------------------------------
// Issues and markers

/** The draft's issues that belong to its stylesheet at `path`. */
export function stylesheetIssues(issues: readonly DraftIssue[], path: string): DraftIssue[] {
  return issues.filter((i) => i.file === path)
}

/** The code editor's markers for the stylesheet's issues: one per issue that knows its line. */
export function stylesheetMarkers(issues: readonly DraftIssue[], path: string): StylesheetMarker[] {
  return stylesheetIssues(issues, path)
    .filter((i): i is DraftIssue & { line: number } => typeof i.line === 'number' && i.line > 0)
    .map((i) => ({ line: i.line, severity: i.severity, message: i.message }))
}

/** True when the stylesheet, as last saved, has an error. */
export function stylesheetHasErrors(issues: readonly DraftIssue[], path: string): boolean {
  return stylesheetIssues(issues, path).some((i) => i.severity === 'error')
}

// ---------------------------------------------------------------------------
// Hooks

export { hookGroups, hookSelectors, type HookGroup, type HookSelector } from '@/lib/ui/theme/hook-groups'

// ---------------------------------------------------------------------------
// Tokens and primitives

export interface TokenEntry {
  /** The custom property. */
  name: string
  label: string
  kind: 'token' | 'primitive'
  /** The value in force in the mode shown, as written; empty when it has none. */
  value: string
  /** What choosing it inserts. */
  insert: string
}

/** The registry tokens and the draft's primitives, the primitives first, with their values in force in `mode`. */
export function tokenEntries(tokens: ThemeTokensDocument, resolved: ResolvedTheme, mode: EditorMode): TokenEntry[] {
  const values = resolved[mode]
  const primitives: TokenEntry[] = Object.keys(tokens.primitives)
    .sort((a, b) => a.localeCompare(b))
    .map((name) => {
      const variable = primitiveVar(name)
      const p = tokens.primitives[name]
      return {
        name: variable,
        label: `Primitive ${name}`,
        kind: 'primitive',
        value: values[variable]?.value ?? (mode === 'dark' && p.dark !== undefined ? p.dark : p.value),
        insert: `var(${variable})`,
      }
    })
  const registry: TokenEntry[] = THEME_TOKENS.map((t) => ({
    name: t.name,
    label: t.label,
    kind: 'token',
    value: values[t.name]?.value ?? '',
    insert: `var(${t.name})`,
  }))
  return [...primitives, ...registry]
}

/** The entries whose name, label or value answer `query`. */
export function filterTokenEntries(entries: readonly TokenEntry[], query: string): TokenEntry[] {
  const q = query.trim().toLowerCase()
  if (!q) return [...entries]
  return entries.filter((e) => e.name.toLowerCase().includes(q) || e.label.toLowerCase().includes(q) || e.value.toLowerCase().includes(q))
}

// ---------------------------------------------------------------------------
// Images

export interface ImageEntry {
  path: string
  /** Where the draft serves it, or null when it cannot be shown. */
  url: string | null
  insert: string
}

/** `url('…')` for a bundle path, with any quote or backslash escaped. */
export function cssUrlFor(path: string): string {
  return `url('${path.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}')`
}

/** The draft's raster and vector images, narrowed by `query`, each inserting its `url()`. */
export function imageEntries(images: DraftDetail['images'], query: string): ImageEntry[] {
  const q = query.trim().toLowerCase()
  return images
    .filter((i) => !q || i.path.toLowerCase().includes(q))
    .map((i) => ({ path: i.path, url: i.url, insert: cssUrlFor(i.path) }))
}
