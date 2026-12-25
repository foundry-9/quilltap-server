/**
 * `analyse` (`lib/themes/editor-model`); `cssUrlFor`, `stylesheetMarkers`,
 * `tokenEntries` (`lib/ui/theme-editor/styles-model`); `hookGroups`,
 * `hookSelectors` (`lib/ui/theme/hook-groups`); `getHook`
 * (`lib/themes/hooks`).
 */

import { analyse } from '@/lib/themes/editor-model'
import { cssUrlFor, stylesheetMarkers, tokenEntries } from '@/lib/ui/theme-editor/styles-model'
import { hookGroups, hookSelectors } from '@/lib/ui/theme/hook-groups'
import { getHook } from '@/lib/themes/hooks'
import type { DraftDetail } from '@/lib/themes/drafts/service'
import type { ThemeTokensDocument } from '@/lib/themes/engine/client'

const TOKENS: ThemeTokensDocument = {
  primitives: { ink: { type: 'color', value: '#112233' } },
  tokens: { '--theme-card': '#fafafa' },
  choices: {},
} as ThemeTokensDocument

describe('the model', () => {
  it('writes a hook as each of its selectors', () => {
    const hook = getHook('qt-input')!
    expect(hookSelectors(hook).map((s) => s.selector)).toEqual(['.qt-input', '.qt-input.qt-input-error'])
    const withVariants = hookGroups('').flatMap((g) => g.hooks).find((h) => h.variants?.some((v) => v.values !== 'open'))!
    const variant = withVariants.variants!.find((v) => v.values !== 'open')!
    expect(hookSelectors(withVariants).map((s) => s.selector)).toContain(
      `.${withVariants.className}[${variant.attribute}="${(variant.values as readonly string[])[0]}"]`,
    )
  })

  it('narrows the catalogue by label or class, keeping the surface order', () => {
    const byClass = hookGroups('qt-card-title').flatMap((g) => g.hooks.map((h) => h.className))
    expect(byClass).toContain('qt-card-title')
    expect(hookGroups('card title').flatMap((g) => g.hooks.map((h) => h.className))).toContain('qt-card-title')
    const surfaces = hookGroups('').map((g) => g.surface)
    expect(surfaces[0]).toBe('app-shell')
    expect(surfaces[surfaces.length - 1]).toBe('common')
    expect(hookGroups('nothing answers to this')).toEqual([])
  })

  it('lists the primitives first, with the value in force, then the registry', () => {
    const { resolved } = analyse(TOKENS)
    const entries = tokenEntries(TOKENS, resolved, 'light')
    expect(entries[0]).toMatchObject({ name: '--p-ink', kind: 'primitive', value: '#112233', insert: 'var(--p-ink)' })
    expect(entries.find((e) => e.name === '--theme-card')).toMatchObject({ value: '#fafafa', insert: 'var(--theme-card)' })
  })

  it('takes markers only from the stylesheet’s issues that know their line', () => {
    const issues: DraftDetail['issues'] = [
      { severity: 'error', message: 'styles.css: @import is not allowed (line 2)', file: 'styles.css', line: 2 },
      { severity: 'warning', message: 'tokens.json: odd', file: 'tokens.json' },
      { severity: 'warning', message: 'styles.css: whole-file note', file: 'styles.css' },
    ]
    expect(stylesheetMarkers(issues, 'styles.css')).toEqual([{ line: 2, severity: 'error', message: 'styles.css: @import is not allowed (line 2)' }])
  })

  it('quotes an image path for url()', () => {
    expect(cssUrlFor('images/paper.png')).toBe("url('images/paper.png')")
    expect(cssUrlFor("images/it's.png")).toBe("url('images/it\\'s.png')")
  })
})
