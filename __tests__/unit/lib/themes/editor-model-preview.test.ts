/**
 * `buildPreview`, `setTokenValue` (`lib/themes/editor-model`).
 */

import { buildPreview, setTokenValue } from '@/lib/themes/editor-model'
import type { ThemeTokensDocument } from '@/lib/themes/engine/client'

const EMPTY: ThemeTokensDocument = { primitives: {}, tokens: {}, choices: {} }

describe('buildPreview', () => {
  it('joins the compiled parts around the tokens in injector order', () => {
    const preview = buildPreview(
      { id: 'my-theme', version: '0.1.0', compiled: { fontFaces: '@font-face{}', icons: '/*icons*/', custom: '/*custom*/' }, subsystems: {} },
      setTokenValue(EMPTY, '--theme-card', 'light', '#abcdef'),
    )
    const order = ['@font-face{}', '[data-theme="my-theme"]', '/*icons*/', '/*custom*/'].map((s) => preview.css.indexOf(s))
    expect(order.every((i) => i >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    expect(preview.subsystems).toBeNull()
    expect(preview.themeId).toBe('my-theme')
  })
})
