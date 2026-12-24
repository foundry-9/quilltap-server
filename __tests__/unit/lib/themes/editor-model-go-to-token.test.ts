/**
 * `EDITOR_GROUPS`, `tokenLocation`, `tokenRowDomId`
 * (`lib/themes/editor-model`); `THEME_TOKENS` (`lib/themes/engine/client`).
 */

import { EDITOR_GROUPS, tokenLocation, tokenRowDomId } from '@/lib/themes/editor-model'
import { THEME_TOKENS } from '@/lib/themes/engine/client'

describe('tokenLocation', () => {
  it('places every token the editor shows, and nothing else', () => {
    const shown = new Set(EDITOR_GROUPS.flatMap((g) => [...g.essential, ...g.component, ...g.advanced].map((t) => t.name)))
    for (const token of THEME_TOKENS) {
      const where = tokenLocation(token.name)
      if (!shown.has(token.name)) {
        expect(where).toBeNull()
        continue
      }
      const group = EDITOR_GROUPS.find((g) => g.id === where?.sectionId)!
      const list = where!.advanced ? group.advanced : where!.level === 'essentials' ? group.essential : group.component
      expect(list.some((t) => t.name === token.name)).toBe(true)
    }
    expect(tokenLocation('--not-a-token')).toBeNull()
  })

  it('gives each row a distinct id', () => {
    const ids = new Set(THEME_TOKENS.map((t) => tokenRowDomId(t.name)))
    expect(ids.size).toBe(THEME_TOKENS.length)
    expect(tokenRowDomId('--qt-card-bg')).toBe('qt-token-row-qt-card-bg')
  })
})
