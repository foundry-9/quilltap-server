/**
 * The hook catalogue as Calliope's pages list it: every selector a hook can
 * be written as, and the catalogue grouped by surface and narrowed by a
 * search. Shared by the Custom CSS reference, the specimen gallery and the
 * inspector, in the React and the Angular app.
 *
 * Pure and client-safe.
 *
 * @module lib/ui/theme/hook-groups
 */

import { HOOKS, HOOK_SURFACES, HOOK_SURFACE_TITLES, type HookDef, type HookSurface } from '@/lib/themes/hooks'

/** One way of writing a hook as a selector. */
export interface HookSelector {
  selector: string
  /** What the selector picks out, in words. */
  label: string
}

/** Every selector a hook can be written as: the class alone, then each variant value, then each state. */
export function hookSelectors(hook: HookDef): HookSelector[] {
  const base = `.${hook.className}`
  const out: HookSelector[] = [{ selector: base, label: `Every ${hook.label.toLowerCase()}` }]
  for (const variant of hook.variants ?? []) {
    if (variant.values === 'open') {
      out.push({ selector: `${base}[${variant.attribute}]`, label: `With any ${variant.attribute}` })
      continue
    }
    for (const value of variant.values) {
      out.push({ selector: `${base}[${variant.attribute}="${value}"]`, label: `${variant.attribute} = ${value}` })
    }
  }
  for (const state of hook.states ?? []) {
    if (state.kind === 'class') {
      out.push({ selector: `${base}.${state.className}`, label: state.label })
    } else {
      for (const value of state.values) {
        out.push({ selector: `${base}[${state.attribute}="${value}"]`, label: `${state.label} (${state.attribute}="${value}")` })
      }
    }
  }
  return out
}

export interface HookGroup {
  surface: HookSurface
  title: string
  hooks: HookDef[]
}

const hookMatches = (hook: HookDef, q: string) =>
  hook.label.toLowerCase().includes(q) ||
  hook.className.includes(q) ||
  (hook.description?.toLowerCase().includes(q) ?? false) ||
  (hook.variants ?? []).some((v) => v.attribute.includes(q) || (v.values !== 'open' && v.values.some((x) => x.toLowerCase().includes(q)))) ||
  (hook.states ?? []).some((s) => s.label.toLowerCase().includes(q) || (s.kind === 'class' ? s.className.includes(q) : s.attribute.includes(q)))

/** The catalogue grouped by surface, in the reference document's order, narrowed by `query`. */
export function hookGroups(query: string, hooks: readonly HookDef[] = HOOKS): HookGroup[] {
  const q = query.trim().toLowerCase()
  return HOOK_SURFACES.map((surface) => ({
    surface,
    title: HOOK_SURFACE_TITLES[surface],
    hooks: hooks.filter((h) => h.surface === surface && (!q || hookMatches(h, q))),
  })).filter((g) => g.hooks.length > 0)
}
