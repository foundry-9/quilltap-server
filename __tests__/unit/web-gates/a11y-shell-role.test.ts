/**
 * The accessible-names gate and the modal shells (5.0 port, row A4).
 *
 * `role` on `<qt-modal>` or `<qt-wizard-modal>` is the shell's input, not an
 * ARIA attribute on that element: the shell draws the dialog and labels it by
 * its title. So the gate must not ask such a tag for `aria-labelledby`, and
 * must go on asking every other element that takes a dialog role.
 */

import { a11yNameFindings } from '../../../web/scripts/lib/a11y-names'
import { component } from '../../helpers/web-gate'

const findings = (template: string) =>
  a11yNameFindings([{ path: 'web/src/app/planted.ts', content: component(template) }]).map((f) => f.message)

describe('the accessible-names gate and the modal shells', () => {
  it.each([
    ['qt-modal', '<qt-modal role="alertdialog" title="Delete the chat?">Gone for good.</qt-modal>'],
    ['qt-wizard-modal', '<qt-wizard-modal role="dialog" title="New project">Step</qt-wizard-modal>'],
  ])('does not ask %s for a name: role is its input', (_name, template) => {
    expect(findings(template)).toEqual([])
  })

  it('still asks any other element with a dialog role', () => {
    expect(findings('<div role="alertdialog"><h2>Delete the chat?</h2></div>')).toHaveLength(1)
    expect(findings('<qt-panel role="dialog">Hello</qt-panel>')).toHaveLength(1)
  })

  it('still reads what is inside a shell', () => {
    expect(findings('<qt-modal role="dialog" title="Rename"><input type="text" /></qt-modal>')).toHaveLength(1)
  })
})
