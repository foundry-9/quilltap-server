/**
 * The caret goes to the composer of itself only when nobody is using it elsewhere (#807).
 *
 * @jest-environment jsdom
 */

import { offerCaret } from '@/lib/ui/composer-caret'

const COMPOSER = '.composer'

function page(html: string) {
  document.body.innerHTML = `
    <div class="composer">
      <div id="box" contenteditable="true" tabindex="0"></div>
      <button id="send">Send</button>
      <textarea id="source"></textarea>
      <div role="dialog"><button id="pick">Emoji</button></div>
      <div role="menu"><button id="item">Item</button></div>
    </div>
    ${html}`
}
const el = (id: string) => document.getElementById(id)!
/** Offers the caret while `id` has the focus; answers who has it then. */
function offeredWhile(id: string | null): string | undefined {
  if (id) el(id).focus()
  const moved = offerCaret(el('box'), COMPOSER, { preventScroll: true })
  expect(moved).toBe(document.activeElement === el('box'))
  return document.activeElement?.id
}

describe('offerCaret', () => {
  afterEach(() => { document.body.innerHTML = '' })

  it('moves the caret when the page itself has the focus', () => {
    page('')
    expect(offeredWhile(null)).toBe('box')
  })

  it('moves it when what had the focus has been taken out of the page', () => {
    page('<input id="gone">')
    el('gone').focus()
    el('gone').remove()
    expect(offeredWhile(null)).toBe('box')
  })

  it.each(['box', 'send'])('moves it from the composer’s own #%s', (id) => {
    page('')
    expect(offeredWhile(id)).toBe('box')
  })

  it.each([
    ['a line being edited', '<div class="line"><textarea id="other"></textarea></div>'],
    ['another field', '<input id="other">'],
    ['a select', '<select id="other"></select>'],
    ['another editor', '<div id="other" contenteditable="true" tabindex="0"></div>'],
    ['a dialog’s button', '<div role="dialog"><button id="other">Close</button></div>'],
    ['a menu’s item', '<div role="menu"><button id="other" role="menuitem">Rename</button></div>'],
    ['a button elsewhere', '<button id="other">Skip</button>'],
  ])('leaves it with %s', (_what, html) => {
    page(html)
    expect(offeredWhile('other')).toBe('other')
  })

  it.each(['source', 'pick', 'item'])('leaves it with #%s, though it is inside the composer', (id) => {
    page('')
    expect(offeredWhile(id)).toBe(id)
  })

  it('does not count the dialog the composer itself stands in', () => {
    document.body.innerHTML = '<div role="dialog"><div class="composer"><textarea id="box"></textarea><button id="send">Send</button></div></div>'
    expect(offeredWhile('send')).toBe('box')
  })

  it('does nothing with no composer on the page', () => {
    expect(offerCaret(null, COMPOSER)).toBe(false)
  })
})
