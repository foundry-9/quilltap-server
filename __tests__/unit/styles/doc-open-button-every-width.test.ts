/**
 * The composer's Open document button is drawn at every width (#707).
 *
 * A rule in `_chat.css` once hid `.qt-doc-open-button` at 1,025 px and below,
 * on the grounds that a narrow window had no room for a split pane. In the
 * tabbed workspace a document opens as its own tab, so no split has to fit,
 * and the rule left phones and tablets with only a keyboard shortcut. No
 * stylesheet may hide the button again.
 */

import { readSourceFiles, stripCssComments } from '../../helpers/source-tree'

it('no stylesheet hides the Open document button', () => {
  const offenders = readSourceFiles({ roots: ['web/src/styles'], extensions: ['.css'] }).filter(({ text }) => {
    const css = stripCssComments(text)
    for (const rule of css.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
      if (rule[1].includes('.qt-doc-open-button') && /display\s*:\s*none/.test(rule[2])) return true
    }
    return false
  })
  expect(offenders.map(({ rel }) => rel)).toEqual([])
})
