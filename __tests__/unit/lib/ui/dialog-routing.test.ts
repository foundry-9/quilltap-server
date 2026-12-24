/**
 * @jest-environment jsdom
 */
/**
 * Dialog routing read from the DOM (#645): which pane an element is in, which
 * presses and Escapes belong to a pane's dialog, and where a confirm summoned
 * from code opens.
 */

import {
  DIALOG_HOST_ATTR,
  WINDOW_LAYER_ATTR,
  dialogHostOf,
  dialogOf,
  eventReachesDialog,
  imperativeDialogContainer,
  paneOfElement,
  paneOfFocus,
  sharesDialogLayer,
  windowLayerOpen,
  windowLayerProps,
} from '@/lib/ui/dialog-routing'

const $ = (id: string) => document.getElementById(id) as HTMLElement

const WORKSPACE = `
  <nav><button id="rail">rail</button></nav>
  <div data-qt-workspace-pane="left">
    <button id="leftButton">l</button>
    <div id="leftHost" data-qt-dialog-host data-qt-workspace-pane="left">
      <div role="dialog" id="leftDialog"><button id="inLeftDialog">ok</button></div>
    </div>
  </div>
  <div data-qt-workspace-pane="right">
    <button id="rightButton">r</button>
    <div id="rightHost" data-qt-dialog-host data-qt-workspace-pane="right" data-focused>
      <div role="alertdialog" id="rightDialog"></div>
    </div>
  </div>
  <div role="dialog" id="windowDialog"><button id="inWindowDialog">ok</button></div>
  <div data-qt-workspace-pane="middle"><span id="stray"></span></div>
`

function open(body: string) {
  document.body.innerHTML = body
}

beforeEach(() => open(WORKSPACE))

const press = (id: string) => ({ type: 'pointerdown', target: $(id) }) as unknown as Event
const escape = () => ({ type: 'keydown', target: null }) as unknown as Event

describe('reading an element', () => {
  it('finds its pane, its host and its dialog', () => {
    expect(paneOfElement($('inLeftDialog'))).toBe('left')
    expect(paneOfElement($('rightButton'))).toBe('right')
    expect(paneOfElement($('rail'))).toBeNull()
    expect(paneOfElement($('stray'))).toBeNull()
    expect(paneOfElement(null)).toBeNull()
    expect(paneOfElement({} as Node)).toBeNull()
    expect(dialogHostOf($('inLeftDialog'))).toBe($('leftHost'))
    expect(dialogHostOf($('windowDialog'))).toBeNull()
    expect(dialogOf($('inLeftDialog'))).toBe($('leftDialog'))
    expect(dialogOf($('rightDialog'))).toBe($('rightDialog'))
    expect(dialogOf($('rail'))).toBeNull()
  })

  it('counts the window and the same pane as one stack with a dialog', () => {
    expect(sharesDialogLayer($('leftDialog'), $('leftButton'))).toBe(true)
    expect(sharesDialogLayer($('leftDialog'), $('windowDialog'))).toBe(true)
    expect(sharesDialogLayer($('leftDialog'), $('rightDialog'))).toBe(false)
    expect(sharesDialogLayer($('windowDialog'), $('leftDialog'))).toBe(false)
  })
})

describe('eventReachesDialog', () => {
  it('takes any event for a dialog on the window', () => {
    expect(eventReachesDialog($('windowDialog'), press('rail'))).toBe(true)
    expect(eventReachesDialog(null, escape())).toBe(true)
  })

  it('counts a press only inside the dialog’s own host', () => {
    expect(eventReachesDialog($('leftDialog'), press('leftHost'))).toBe(true)
    expect(eventReachesDialog($('leftDialog'), press('leftButton'))).toBe(false)
    expect(eventReachesDialog($('leftDialog'), press('rightButton'))).toBe(false)
  })

  it('counts Escape only while focus is in the dialog’s pane', () => {
    expect(eventReachesDialog($('leftDialog'), escape())).toBe(false)
    $('leftButton').focus()
    expect(eventReachesDialog($('leftDialog'), escape())).toBe(true)
    $('rightButton').focus()
    expect(eventReachesDialog($('leftDialog'), escape())).toBe(false)
    $('rail').focus()
    expect(eventReachesDialog($('leftDialog'), escape())).toBe(false)
  })
})

describe('the window layer and focus', () => {
  it('knows when a window-wide surface is open', () => {
    expect(windowLayerOpen()).toBe(false)
    expect(Object.keys(windowLayerProps)).toEqual([WINDOW_LAYER_ATTR])
    $('windowDialog').setAttribute(WINDOW_LAYER_ATTR, '')
    expect(windowLayerOpen()).toBe(true)
  })

  it('reads the pane of the focused element', () => {
    expect(paneOfFocus()).toBeNull()
    $('leftButton').focus()
    expect(paneOfFocus()).toBe('left')
  })
})

describe('imperativeDialogContainer', () => {
  it('opens in the asker’s pane, else the focused element’s', () => {
    expect(imperativeDialogContainer($('leftButton'))).toBe($('leftHost'))
    $('leftButton').focus()
    expect(imperativeDialogContainer()).toBe($('leftHost'))
  })

  it('falls to the focused pane when the asker is in none', () => {
    expect(imperativeDialogContainer($('rail'))).toBe($('rightHost'))
    expect(imperativeDialogContainer()).toBe($('rightHost'))
  })

  it('falls to the focused pane when the asker’s host is hidden or missing', () => {
    $('leftHost').style.display = 'none'
    expect(imperativeDialogContainer($('leftButton'))).toBe($('rightHost'))
    $('leftHost').removeAttribute(DIALOG_HOST_ATTR)
    expect(imperativeDialogContainer($('leftButton'))).toBe($('rightHost'))
  })

  it('opens on the window when asked from a window dialog or under a window surface', () => {
    expect(imperativeDialogContainer($('inWindowDialog'))).toBeNull()
    $('windowDialog').setAttribute(WINDOW_LAYER_ATTR, '')
    expect(imperativeDialogContainer($('leftButton'))).toBeNull()
  })

  it('opens on the window outside the workspace', () => {
    open('<div data-qt-workspace-pane="left"><button id="b">b</button></div>')
    expect(imperativeDialogContainer($('b'))).toBeNull()
  })
})
