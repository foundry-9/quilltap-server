/**
 * @jest-environment jsdom
 *
 * Where a key event came from: a field that takes typing, or a dialog (#304).
 */

import { isEditableTarget, isFromDialog } from '@/lib/keyboard/targets'

afterEach(() => {
  document.body.innerHTML = ''
})

function keyFrom(target: Element): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
  Object.defineProperty(event, 'target', { value: target })
  return event
}

describe('isFromDialog (#304)', () => {
  it('is true for a key pressed inside a dialog or alertdialog', () => {
    document.body.innerHTML = '<div role="dialog"><input id="a" /></div><div role="alertdialog"><button id="b"></button></div>'
    expect(isFromDialog(keyFrom(document.getElementById('a')!))).toBe(true)
    expect(isFromDialog(keyFrom(document.getElementById('b')!))).toBe(true)
  })

  it('is false for a key pressed in the page', () => {
    document.body.innerHTML = '<main><textarea id="c"></textarea></main>'
    expect(isFromDialog(keyFrom(document.getElementById('c')!))).toBe(false)
    expect(isFromDialog(keyFrom(document.body))).toBe(false)
  })
})

describe('isEditableTarget', () => {
  it('is true for inputs, text areas, selects and editable text', () => {
    document.body.innerHTML =
      '<input id="i" /><textarea id="t"></textarea><select id="s"></select>' +
      '<div contenteditable="true" id="ce"><p id="inner">x</p></div>'
    for (const id of ['i', 't', 's', 'ce', 'inner']) {
      expect(isEditableTarget(document.getElementById(id))).toBe(true)
    }
  })

  it('is false for the page and for text that is not editable', () => {
    document.body.innerHTML = '<button id="b"></button><div contenteditable="false" id="no"></div>'
    expect(isEditableTarget(document.getElementById('b'))).toBe(false)
    expect(isEditableTarget(document.getElementById('no'))).toBe(false)
    expect(isEditableTarget(document.body)).toBe(false)
    expect(isEditableTarget(document)).toBe(false)
    expect(isEditableTarget(null)).toBe(false)
  })
})
