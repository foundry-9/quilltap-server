import { signal } from '@angular/core'
import { $getRoot, $getSelection, $isRangeSelection, $isTextNode, BLUR_COMMAND, FOCUS_COMMAND, type LexicalEditor } from 'lexical'

import { findTrigger } from '@/lib/char-insert/trigger'
import type { TriggerConfig } from '@/lib/char-insert/types'
import { $insertWithoutTrailingSpace, toMenuTextMatch } from '@/lib/editor/lexical/typeahead-shell'

import { clearBody } from '../../testing/dom'
import { mountTypeaheadEditor, type TypeaheadHarness } from './spec-harness'
import { createTypeaheadDismissal, registerTypeahead, type Typeahead, type TypeaheadDismissal } from './typeahead'

/**
 * The engine on a consumer of its own: `!` and part of a fruit. What each
 * real typeahead does with it is in that typeahead's spec.
 */

const BANG: TriggerConfig = {
  opener: '!',
  queryPattern: /[a-z]/,
  minQueryLength: 0,
  maxQueryLength: 20,
  closer: null,
  lowercaseQuery: false,
}

describe('registerTypeahead', () => {
  let h: TypeaheadHarness | undefined
  let typeahead: Typeahead<string>
  let dismissal: TypeaheadDismissal
  const fruit = signal(['apple', 'apricot', 'banana'])
  const enabled = signal(true)
  /** Whether the consumer's trigger stands down during a composition, as the real ones do. */
  let shutWhileComposing = false
  let picks: string[] = []
  let events: string[] = []

  beforeEach(() => {
    fruit.set(['apple', 'apricot', 'banana'])
    enabled.set(true)
    shutWhileComposing = false
    picks = []
    events = []
  })

  afterEach(() => {
    h?.destroy()
    h = undefined
    clearBody()
  })

  function mount(): TypeaheadHarness {
    dismissal = createTypeaheadDismissal()
    h = mountTypeaheadEditor((injector) => [
      (editor: LexicalEditor) => {
        typeahead = registerTypeahead<string>(editor, {
          injector,
          listboxId: 'fruit-listbox',
          enabled,
          triggerFn(text, activeEditor) {
            if (shutWhileComposing && activeEditor.isComposing()) return null
            const match = findTrigger(text, BANG)
            return match ? toMenuTextMatch(text, match) : null
          },
          options: (query) => fruit().filter((name) => name.startsWith(query)),
          row: (name) => ({ key: name, label: name }),
          emptyLabel: () => 'No such fruit',
          onSelectOption(name, nodeToReplace, closeMenu, matchingString) {
            picks.push(`${name}<${matchingString}`)
            $insertWithoutTrailingSpace(nodeToReplace, name)
            closeMenu()
          },
          onQueryChange: (query) => events.push(`query:${query}`),
          onOpen: () => events.push('open'),
          onClose: () => events.push('close'),
          dismissal,
        })
        return () => typeahead.destroy()
      },
    ])
    return h
  }

  /** Cut the caret's text node back to `text`, the caret at its end: the same node, as Backspace leaves it. */
  function cutBackTo(editor: TypeaheadHarness, text: string): void {
    editor.editor.update(
      () => {
        const selection = $getSelection()
        if (!$isRangeSelection(selection)) return
        const node = selection.anchor.getNode()
        if (!$isTextNode(node)) return
        node.setTextContent(text)
        node.selectEnd()
      },
      { discrete: true },
    )
  }

  const pressRow = (index: number) =>
    document
      .querySelectorAll('.qt-typeahead-menu [role="option"]')
      [index].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))

  it('opens on the trigger, follows the query, and closes when the trigger goes', async () => {
    const editor = mount()
    await editor.settle()
    events = []

    editor.seed('eat !')
    expect(editor.menuRows()).toEqual(['apple', 'apricot', 'banana'])
    expect(typeahead.isOpen()).toBe(true)
    expect(typeahead.menu()).toMatchObject({ matchingString: '', selectedIndex: 0 })

    editor.type('ap')
    expect(editor.menuRows()).toEqual(['apple', 'apricot'])
    expect(typeahead.menu()).toMatchObject({ matchingString: 'ap', options: ['apple', 'apricot'] })

    editor.seed('eat')
    expect(editor.menuRows()).toBeNull()
    expect(typeahead.isOpen()).toBe(false)
    expect(typeahead.menu()).toBeNull()
    expect(events).toEqual(['query:', 'open', 'query:a', 'query:ap', 'query:null', 'close'])
  })

  it('says what it lists nothing with', () => {
    const editor = mount()
    editor.seed('!zz')

    expect(editor.menuRows()).toEqual([])
    expect(document.querySelector('.qt-typeahead-empty')!.textContent!.trim()).toBe('No such fruit')
  })

  it('wraps the highlight with ↑ and ↓, and starts again from the top when the query changes', () => {
    const editor = mount()
    editor.seed('!')
    expect(editor.activeRow()).toBe('apple')
    editor.press('ArrowUp')
    expect(editor.activeRow()).toBe('banana')
    editor.press('ArrowDown')
    expect(editor.activeRow()).toBe('apple')
    editor.press('ArrowDown')
    expect(editor.activeRow()).toBe('apricot')

    editor.type('a')
    expect(editor.activeRow()).toBe('apple')
  })

  it('moves the highlight with Ctrl+N and Ctrl+P', () => {
    const editor = mount()
    editor.seed('!')

    expect(editor.press('n', { ctrlKey: true }).handled).toBe(true)
    expect(editor.activeRow()).toBe('apricot')
    expect(editor.press('p', { ctrlKey: true }).handled).toBe(true)
    expect(editor.activeRow()).toBe('apple')
    expect(editor.press('p', { ctrlKey: true }).handled).toBe(true)
    expect(editor.activeRow()).toBe('banana')
  })

  it('picks the highlighted row on Enter, handing the consumer the trigger text to overwrite', () => {
    const editor = mount()
    editor.seed('eat !ap now')
    // The caret is at the end, past the trigger: no menu there.
    expect(editor.menuRows()).toBeNull()

    editor.seed('eat !ap')
    const { handled, event } = editor.press('Enter')
    expect(handled).toBe(true)
    expect(event.defaultPrevented).toBe(true)
    expect(picks).toEqual(['apple<ap'])
    expect(editor.text()).toBe('eat apple')
    expect(editor.caretOffset()).toBe('eat apple'.length)
    expect(editor.menuRows()).toBeNull()
  })

  it('picks the highlighted row on Tab', () => {
    const editor = mount()
    editor.seed('!a')
    editor.press('ArrowDown')

    expect(editor.press('Tab').handled).toBe(true)
    expect(picks).toEqual(['apricot<a'])
    expect(editor.text()).toBe('apricot')
  })

  it('leaves Shift+Enter to the editor: a line break, not a pick', () => {
    const editor = mount()
    editor.seed('!a')
    editor.press('Enter', { shiftKey: true })

    expect(picks).toEqual([])
  })

  it('picks on Space only once the highlight was moved', () => {
    const editor = mount()
    editor.seed('!a')
    expect(editor.press(' ').handled).toBe(false)
    expect(picks).toEqual([])
    expect(editor.text()).toBe('!a')

    editor.press('ArrowDown')
    expect(editor.press(' ', { shiftKey: true }).handled).toBe(false)
    expect(editor.press(' ').handled).toBe(true)
    expect(picks).toEqual(['apricot<a'])
    expect(editor.text()).toBe('apricot')
  })

  it('forgets that the highlight was moved when the editor changes', () => {
    const editor = mount()
    editor.seed('!')
    editor.press('ArrowDown')
    editor.type('a')

    expect(editor.press(' ').handled).toBe(false)
    expect(picks).toEqual([])
  })

  it('takes its keys only while it is open', () => {
    const editor = mount()
    editor.seed('plain')
    // Not Escape: with no menu to close, rich text's own Escape blurs the editor.
    for (const key of ['ArrowDown', 'ArrowUp', 'Tab']) expect(editor.press(key).handled).toBe(false)
    expect(editor.press('n', { ctrlKey: true }).handled).toBe(false)

    editor.seed('!a')
    const { handled, event } = editor.press('Escape')
    expect(handled).toBe(true)
    expect(event.defaultPrevented).toBe(true)
  })

  it('remembers an Escape for that trigger, so typing more does not open it again', () => {
    const editor = mount()
    editor.seed('eat !a')
    editor.press('Escape')
    expect(editor.menuRows()).toBeNull()
    expect(editor.text()).toBe('eat !a')

    editor.type('p')
    expect(editor.menuRows()).toBeNull()
    expect(editor.press('Enter', { shiftKey: true }).handled).toBe(true)
    expect(picks).toEqual([])
  })

  it('shares the dismissal with the consumer, and clears it once the caret is off the trigger', () => {
    const editor = mount()
    editor.seed('eat !a')
    const nodeKey = editor.editor.getEditorState().read(() => {
      const selection = $getSelection()
      return $isRangeSelection(selection) ? selection.anchor.key : ''
    })
    editor.press('Escape')
    expect(dismissal.isDismissed(nodeKey, 4)).toBe(true)

    // The opener is deleted: the same node, and then the same offset again.
    cutBackTo(editor, 'eat ')
    expect(editor.text()).toBe('eat ')
    expect(dismissal.isDismissed(nodeKey, 4)).toBe(false)

    editor.type('!a')
    expect(editor.menuRows()).toEqual(['apple', 'apricot'])
  })

  it('does nothing while it is disabled, and opens when it is enabled over a trigger', async () => {
    const editor = mount()
    enabled.set(false)
    editor.seed('!a')
    expect(editor.menuRows()).toBeNull()
    expect(editor.press('Tab').handled).toBe(false)
    expect(editor.press('n', { ctrlKey: true }).handled).toBe(false)

    enabled.set(true)
    await editor.settle()
    expect(editor.menuRows()).toEqual(['apple', 'apricot'])

    enabled.set(false)
    await editor.settle()
    expect(editor.menuRows()).toBeNull()
  })

  it('works the menu out again when asked', () => {
    const editor = mount()
    editor.seed('!a')
    expect(editor.menuRows()).toEqual(['apple', 'apricot'])

    // Not a signal, so nothing tells the engine.
    shutWhileComposing = true
    editor.editor._compositionKey = 'x'
    typeahead.refresh()
    // A composition keeps an open menu open, whatever the trigger says.
    expect(editor.menuRows()).toEqual(['apple', 'apricot'])
    editor.editor._compositionKey = null
  })

  it('closes when the editor stops being editable', () => {
    const editor = mount()
    editor.seed('!a')
    editor.editor.setEditable(false)
    expect(editor.menuRows()).toBeNull()

    // And stays shut as the document changes under it.
    editor.seed('!ap')
    expect(editor.menuRows()).toBeNull()

    editor.editor.setEditable(true)
    typeahead.refresh()
    expect(editor.menuRows()).toEqual(['apple', 'apricot'])
  })

  it('does not close in the middle of a composition', () => {
    const editor = mount()
    editor.seed('eat !a')
    editor.setComposing(true)
    // The composition's own text is not a query character: no trigger now.
    editor.type('É')

    expect(editor.menuRows()).toEqual(['apple', 'apricot'])

    editor.setComposing(false)
    expect(editor.menuRows()).toBeNull()
  })

  it('opens during a composition only if the consumer says so', () => {
    const editor = mount()
    editor.seed('eat')
    editor.setComposing(true)
    editor.seed('eat !a')
    expect(editor.menuRows()).toEqual(['apple', 'apricot'])

    editor.press('Escape')
    editor.setComposing(false)
    shutWhileComposing = true
    editor.seed('eat')
    editor.setComposing(true)
    editor.seed('eat !a')
    expect(editor.menuRows()).toBeNull()

    editor.setComposing(false)
    expect(editor.menuRows()).toEqual(['apple', 'apricot'])
  })

  it('leaves the keys alone during a composition', () => {
    const editor = mount()
    editor.seed('!a')
    editor.press('ArrowDown')
    editor.setComposing(true)

    expect(editor.press(' ').handled).toBe(false)
    expect(editor.press('n', { ctrlKey: true }).handled).toBe(false)
    expect(picks).toEqual([])
  })

  it('closes when the editor loses focus and opens again when it has it back', () => {
    const editor = mount()
    editor.seed('!a')
    editor.root.blur()
    editor.editor.dispatchCommand(BLUR_COMMAND, new FocusEvent('blur'))
    expect(editor.menuRows()).toBeNull()

    // Not while it is away, whatever is typed into it.
    editor.type('p')
    expect(editor.menuRows()).toBeNull()

    editor.root.focus()
    editor.editor.dispatchCommand(FOCUS_COMMAND, new FocusEvent('focus'))
    expect(editor.menuRows()).toEqual(['apple', 'apricot'])
  })

  it('opens again when the focus came back while the editor could not be edited', () => {
    const editor = mount()
    editor.seed('!a')
    expect(editor.menuRows()).toEqual(['apple', 'apricot'])
    editor.root.blur()
    editor.editor.dispatchCommand(BLUR_COMMAND, new FocusEvent('blur'))
    expect(editor.menuRows()).toBeNull()

    // Lexical sends no focus command to an editor that is not editable.
    editor.editor.setEditable(false)
    editor.root.focus()
    editor.editor.setEditable(true)
    // The click that brought the focus back put the caret after the text.
    editor.editor.update(() => void $getRoot().selectEnd(), { discrete: true })

    editor.type('p')
    expect(editor.menuRows()).toEqual(['apple', 'apricot'])
  })

  it('still picks on Space after the highlight was moved when the options are worked out again', async () => {
    const editor = mount()
    editor.seed('!ap')
    editor.press('ArrowDown')
    expect(editor.activeRow()).toBe('apricot')

    // The same query, new options: a query's data arriving, say.
    fruit.set(['apple', 'apricot', 'apex'])
    await editor.settle()
    expect(editor.menuRows()).toEqual(['apple', 'apricot', 'apex'])

    expect(editor.press(' ').handled).toBe(true)
    expect(picks).toEqual(['apricot<ap'])
  })

  it('redraws when what the consumer reads changes, and keeps the highlight in range', async () => {
    const editor = mount()
    editor.seed('!')
    editor.press('ArrowUp')
    expect(editor.activeRow()).toBe('banana')

    fruit.set(['cherry'])
    await editor.settle()
    expect(editor.menuRows()).toEqual(['cherry'])
    expect(editor.activeRow()).toBe('cherry')

    fruit.set([])
    await editor.settle()
    expect(editor.menuRows()).toEqual([])
    expect(document.querySelector('.qt-typeahead-empty')!.textContent!.trim()).toBe('No such fruit')
  })

  it('highlights nothing after an arrow on an empty menu, until an arrow or a new query', async () => {
    // React's behaviour, reproduced on purpose: `LexicalMenu` answers an arrow
    // on an empty list by remembering index -1, and the remembered index is
    // only ever held to the list's length from above. So when options arrive
    // afterwards nothing is highlighted, and Enter and Tab pick nothing.
    const editor = mount()
    fruit.set([])
    editor.seed('!a')
    expect(editor.menuRows()).toEqual([])
    expect(editor.press('ArrowDown').handled).toBe(true)
    expect(typeahead.menu()!.selectedIndex).toBe(-1)

    fruit.set(['apple', 'apricot', 'banana'])
    await editor.settle()
    expect(editor.menuRows()).toEqual(['apple', 'apricot'])
    expect(editor.activeRow()).toBeNull()
    expect(typeahead.menu()!.selectedIndex).toBe(-1)
    expect(editor.press('Tab').handled).toBe(false)
    expect(picks).toEqual([])

    editor.press('ArrowDown')
    expect(editor.activeRow()).toBe('apple')

    // A new query does the same.
    fruit.set([])
    await editor.settle()
    editor.press('ArrowDown')
    fruit.set(['apple', 'apricot', 'banana'])
    await editor.settle()
    expect(editor.activeRow()).toBeNull()
    editor.type('p')
    expect(editor.activeRow()).toBe('apple')
  })

  it('picks the row the pointer presses', async () => {
    const editor = mount()
    editor.seed('eat !')
    pressRow(2)
    await editor.settle()

    expect(picks).toEqual(['banana<'])
    expect(editor.text()).toBe('eat banana')
    expect(editor.menuRows()).toBeNull()
  })

  it('takes its menu away with the editor', () => {
    const editor = mount()
    editor.seed('!a')
    editor.destroy()
    h = undefined

    expect(document.querySelector('.qt-typeahead-menu')).toBeNull()
    expect(typeahead.isOpen()).toBe(false)
  })

  it('makes a pick an undo step of its own', () => {
    const editor = mount()
    editor.seed('')
    editor.type('eat !ap')
    editor.press('Enter')
    expect(editor.text()).toBe('eat apple')

    editor.undo()
    expect(editor.text()).toBe('eat !ap')
  })
})
