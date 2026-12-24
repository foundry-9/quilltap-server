/**
 * @jest-environment jsdom
 */

/**
 * The stack of open modals as read from the DOM: which one is on top, pane by
 * pane and under the window's, whose an event is, and putting a nested stack
 * back in order.
 */

import { MODAL_ATTR, aModalIsAbove, anotherDialogOwns, moveToTop, type ModalNestNode } from '@/lib/ui/dialog-stack'

afterEach(() => {
  document.body.innerHTML = ''
})

function el(parent: Element, attrs: Record<string, string> = {}, tag = 'div'): HTMLElement {
  const node = document.createElement(tag)
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value)
  parent.appendChild(node)
  return node
}
const modal = (parent: Element = document.body) => el(parent, { [MODAL_ATTR]: '', role: 'dialog' })
const pane = (side: 'left' | 'right') => el(document.body, { 'data-qt-workspace-pane': side })
const button = (parent: Element) => el(parent, {}, 'button')

describe('moveToTop', () => {
  const nestNode = (overlay: HTMLElement | null, children: ModalNestNode[] = []): ModalNestNode => ({
    overlay: { current: overlay },
    children: new Set(children),
  })

  it('puts a modal last, then its nested modals above it in turn', () => {
    const grandchild = el(document.body, { id: 'grandchild' })
    const child = el(document.body, { id: 'child' })
    const parent = el(document.body, { id: 'parent' })
    el(document.body, { id: 'other' })

    moveToTop(nestNode(parent, [nestNode(child, [nestNode(grandchild)])]))

    expect([...document.body.children].map((c) => c.id)).toEqual(['other', 'parent', 'child', 'grandchild'])
  })

  it('leaves an unmounted or detached modal where it is', () => {
    const child = el(document.body, { id: 'child' })
    el(document.body, { id: 'other' })
    const detached = document.createElement('div')
    moveToTop(nestNode(null, [nestNode(child)]))
    moveToTop(nestNode(detached, [nestNode(child)]))
    expect([...document.body.children].map((c) => c.id)).toEqual(['child', 'other'])
  })
})

describe('aModalIsAbove', () => {
  it('is true for the modal beneath and false for the one on top', () => {
    const lower = modal()
    const upper = modal()
    expect(aModalIsAbove(lower)).toBe(true)
    expect(aModalIsAbove(upper)).toBe(false)
  })

  it('does not count a modal nested inside it', () => {
    const outer = modal()
    modal(outer)
    expect(aModalIsAbove(outer)).toBe(false)
  })

  it('counts the window over a pane, but not the other pane', () => {
    const left = modal(pane('left'))
    modal(pane('right'))
    expect(aModalIsAbove(left)).toBe(false)
    modal()
    expect(aModalIsAbove(left)).toBe(true)
  })

  it('is false with no modal or none open', () => {
    expect(aModalIsAbove(document.createElement('div'))).toBe(false)
    modal()
    expect(aModalIsAbove(null)).toBe(false)
  })
})

describe('anotherDialogOwns', () => {
  it('is false for an event in the only dialog or on the page', () => {
    const mine = modal()
    expect(anotherDialogOwns(mine, button(mine))).toBe(false)
    expect(anotherDialogOwns(mine, button(document.body))).toBe(false)
  })

  it('is true when a modal is open above', () => {
    const mine = modal()
    modal()
    expect(anotherDialogOwns(mine, mine)).toBe(true)
  })

  it('is true for a target or focus inside another dialog layered over it', () => {
    const mine = modal()
    const popover = el(document.body, { role: 'dialog' })
    const inside = button(popover)
    expect(anotherDialogOwns(mine, inside)).toBe(true)
    inside.focus()
    expect(anotherDialogOwns(mine, mine)).toBe(true)
  })

  it('is true while a confirmation is open, though it has no focus', () => {
    const mine = modal()
    el(document.body, { role: 'alertdialog' })
    expect(anotherDialogOwns(mine, mine)).toBe(true)
  })

  it('does not count a dialog of its own, or a modal beneath still holding focus', () => {
    const opener = modal()
    const openerButton = button(opener)
    const mine = modal()
    const own = el(mine, { role: 'dialog' })
    openerButton.focus()
    expect(anotherDialogOwns(mine, openerButton)).toBe(false)
    expect(anotherDialogOwns(mine, button(own))).toBe(false)
  })

  it("does not count the other pane's confirmation", () => {
    const mine = modal(pane('left'))
    el(pane('right'), { role: 'alertdialog' })
    expect(anotherDialogOwns(mine, mine)).toBe(false)
  })
})
