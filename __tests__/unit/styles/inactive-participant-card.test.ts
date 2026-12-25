/**
 * An absent character's card in the Salon drawer still has working buttons
 * and selects. Opacity on the card takes their labels below 4.5:1 (WCAG
 * 1.4.3), so only the picture may be dimmed (#979).
 */

import fs from 'fs'
import path from 'path'
import postcss from 'postcss'

const css = fs.readFileSync(path.join(process.cwd(), 'web/src/styles/qt-components/_chat.css'), 'utf8')

/** Selectors of the rules that dim something, among those that name the inactive card. */
function dimmed(): string[] {
  const found: string[] = []
  postcss.parse(css).walkRules(/qt-participant-card-inactive/, (rule) => {
    if (rule.some((node) => node.type === 'decl' && /^(opacity|filter)$/.test(node.prop))) found.push(...rule.selectors)
  })
  return found
}

it('the inactive participant card dims its picture and nothing else', () => {
  expect(dimmed()).toEqual([
    '.qt-participant-card-inactive .qt-avatar-image',
    '.qt-participant-card-inactive .qt-disguise-portrait',
    '.qt-participant-card-inactive .qt-disguise-placeholder',
  ])
})
