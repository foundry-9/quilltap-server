/**
 * @jest-environment jsdom
 */

/** A late-drawn first field takes the focus only while nobody has put it anywhere. */

import { focusFirstField } from '@/lib/ui/first-field'

function dialog() {
  document.body.innerHTML = '<div id="d" tabindex="-1"><input id="first"><input id="other"></div>'
  const get = (id: string) => document.getElementById(id) as HTMLElement
  return { box: get('d'), first: get('first'), other: get('other') }
}

describe('focusFirstField', () => {
  it('focuses the field while focus is on the page', () => {
    const { first } = dialog()
    focusFirstField(first)
    expect(document.activeElement).toBe(first)
  })

  it('focuses the field while focus is on the dialog holding it', () => {
    const { box, first } = dialog()
    box.focus()
    focusFirstField(first)
    expect(document.activeElement).toBe(first)
  })

  it('leaves a person typing elsewhere alone', () => {
    const { first, other } = dialog()
    other.focus()
    focusFirstField(first)
    expect(document.activeElement).toBe(other)
  })

  it('does nothing without a field', () => {
    expect(() => focusFirstField(null)).not.toThrow()
    expect(() => focusFirstField(undefined)).not.toThrow()
  })
})
