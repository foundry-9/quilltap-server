import { ChangeDetectionStrategy, Component, Injectable, signal, viewChild } from '@angular/core'
import { TestBed, type ComponentFixture } from '@angular/core/testing'
import { $isCodeNode } from '@lexical/code'
import {
  $getRoot,
  $getSelection,
  $isRangeSelection,
  COMMAND_PRIORITY_CRITICAL,
  KEY_ENTER_COMMAND,
  UNDO_COMMAND,
} from 'lexical'

import { DEFAULT_LIST_INDENT_UNIT, getListIndentUnit } from '@/lib/editor/lexical/list-indentation'
import { INSERT_HEADING_COMMAND } from '@/lib/editor/lexical/plugins/formatting-commands'
import type { TouchReturn } from '@/lib/keyboard/touch-return'

import { clearBody, mount, settle } from '../testing/dom'
import type { EditorPlugin } from './lexical-mount'
import { perform, standInForTheBrowser } from './pin/lexical-driver'
import { RichEditor, type EditorEnterMode, type EditorSubmit } from './rich-editor'

/** The mode the next host starts in: what is mounted is settled when the editor is made. */
let firstMode: EditorEnterMode = 'chat'

/** The editor of the test that is running, for `key`. */
@Injectable({ providedIn: 'root' })
class Current {
  editor: RichEditor | null = null
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RichEditor],
  template: `
    <qt-rich-editor
      surfaceClass="qt-chat-composer-input"
      ariaLabel="Message"
      [value]="value()"
      [placeholder]="placeholder()"
      [disabled]="disabled()"
      [spellcheck]="spellcheck()"
      [enterMode]="enterMode()"
      [touchReturn]="touchReturn()"
      [plugins]="plugins()"
      (changed)="changes.push($event)"
      (submitted)="sends.push($event)"
      (imagePaste)="images.push($event)"
    />
  `,
})
class Host {
  readonly editor = viewChild.required(RichEditor)
  readonly value = signal('')
  readonly placeholder = signal('Say something')
  readonly disabled = signal(false)
  readonly spellcheck = signal(true)
  readonly enterMode = signal<EditorEnterMode>(firstMode)
  readonly touchReturn = signal<TouchReturn>('newline')
  readonly plugins = signal<readonly EditorPlugin[]>([])
  readonly changes: boolean[] = []
  readonly sends: EditorSubmit[] = []
  readonly images: File[] = []
}

async function start(
  value = '',
  enterMode: EditorEnterMode = 'chat',
): Promise<{ fixture: ComponentFixture<Host>; host: Host; editor: RichEditor; editable: HTMLElement }> {
  firstMode = enterMode
  const { fixture, element } = mount(Host)
  fixture.componentInstance.value.set(value)
  await settle(fixture)
  const host = fixture.componentInstance
  TestBed.inject(Current).editor = host.editor()
  return { fixture, host, editor: host.editor(), editable: element.querySelector('[contenteditable]') as HTMLElement }
}

/** Commit what the editor has pending: Lexical batches its updates to the end of the task. */
function commit(editor: RichEditor): void {
  editor.editor()!.update(() => {}, { discrete: true })
}

function key(editable: HTMLElement, name: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init })
  editable.dispatchEvent(event)
  commit(TestBed.inject(Current).editor!)
  return event
}

/** Type at the caret; with no caret yet, at the end of the document. */
function typeText(editor: RichEditor, text: string): void {
  editor.editor()!.update(
    () => {
      const selection = $getSelection()
      const range = $isRangeSelection(selection) ? selection : $getRoot().selectEnd()
      range.insertText(text)
    },
    { discrete: true },
  )
}

function caretToEnd(editor: RichEditor): void {
  editor.editor()!.update(() => void $getRoot().selectEnd(), { discrete: true })
}

describe('RichEditor', () => {
  beforeAll(standInForTheBrowser)
  afterEach(() => clearBody())

  describe('Markdown in and out', () => {
    it('shows the value and gives it back unchanged', async () => {
      const markdown = '# Ledger\n\n* first\n* second\n\nA line with **bold** and _slant_.'
      const { editor, editable } = await start(markdown)
      expect(editable.querySelector('h1.qt-lexical-h1')?.textContent).toBe('Ledger')
      expect(editable.querySelectorAll('li.qt-lexical-li')).toHaveLength(2)
      expect(editable.querySelector('strong.qt-lexical-bold')?.textContent).toBe('bold')
      expect(editor.getMarkdown()).toBe(markdown)
    })

    it('replaces the document when the value changes from outside', async () => {
      const { fixture, host, editor } = await start('one')
      host.value.set('two')
      await settle(fixture)
      expect(editor.getMarkdown()).toBe('two')
    })

    it('keeps what was typed when the same value is given again', async () => {
      const { fixture, host, editor } = await start('one')
      caretToEnd(editor)
      typeText(editor, ' more')
      host.placeholder.set('Another hint')
      host.value.set('one')
      await settle(fixture)
      expect(editor.getMarkdown()).toBe('one more')
    })

    it('setMarkdown replaces the document', async () => {
      const { editor } = await start('one')
      editor.setMarkdown('- a\n- b')
      commit(editor)
      expect(editor.getMarkdown()).toBe('- a\n- b')
    })

    it('reports each edit, with whether any text is left', async () => {
      const { host, editor } = await start('')
      typeText(editor, 'x')
      typeText(editor, ' ')
      editor.setMarkdown('')
      commit(editor)
      typeText(editor, '   ')
      expect(host.changes).toEqual([true, true, false])
    })

    it('prependText puts a paragraph and an empty one on top', async () => {
      const { editor } = await start('draft')
      editor.prependText('Notice')
      commit(editor)
      expect(editor.getMarkdown()).toBe('Notice\n\ndraft')
    })

    it('dispatches a command and says whether a handler took it', async () => {
      const { editor } = await start('Title')
      caretToEnd(editor)
      expect(editor.dispatchCommand(INSERT_HEADING_COMMAND, 'h2')).toBe(true)
      commit(editor)
      expect(editor.getMarkdown()).toBe('## Title')
    })
  })

  describe('the editable area', () => {
    it('carries React\'s classes and names', async () => {
      const { editable } = await start('')
      expect(editable.classList.contains('qt-chat-composer-input')).toBe(true)
      expect(editable.classList.contains('qt-lexical-contenteditable')).toBe(true)
      expect(editable.getAttribute('aria-label')).toBe('Message')
      expect(editable.getAttribute('aria-multiline')).toBe('true')
      expect(editable.getAttribute('aria-placeholder')).toBe('Say something')
      expect(editable.getAttribute('spellcheck')).toBe('true')
    })

    it('turns spell check off when told', async () => {
      const { fixture, host, editable } = await start('')
      host.spellcheck.set(false)
      await settle(fixture)
      expect(editable.getAttribute('spellcheck')).toBe('false')
    })

    it('cannot be edited while disabled', async () => {
      const { fixture, host, editable } = await start('')
      expect(editable.getAttribute('contenteditable')).toBe('true')
      host.disabled.set(true)
      await settle(fixture)
      expect(editable.getAttribute('contenteditable')).toBe('false')
    })

    it('draws the placeholder over an empty editor only', async () => {
      const { fixture, editor } = await start('')
      const hint = () => (fixture.nativeElement as HTMLElement).querySelector('.qt-lexical-placeholder')
      expect(hint()?.textContent).toBe('Say something')
      expect(hint()?.getAttribute('aria-hidden')).toBe('true')
      typeText(editor, 'x')
      await settle(fixture)
      expect(hint()).toBeNull()
    })
  })

  describe('Escape', () => {
    it('leaves the editor, but not one in a dialog, whose Escape it is', async () => {
      const { editor, editable } = await start('A line')
      const escape = () => {
        editor.focus()
        commit(editor)
        expect(document.activeElement).toBe(editable)
        editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
        commit(editor)
        return document.activeElement === editable
      }
      expect(escape()).toBe(false)
      editable.parentElement!.setAttribute('role', 'dialog')
      expect(escape()).toBe(true)
    })
  })

  it('tells its host of words still pending before anything else hears an Escape', async () => {
    const { host, editor, editable } = await start('')
    host.changes.length = 0
    editor.editor()!.update(() => {
      $getRoot().selectEnd().insertText('Pasted')
    })
    expect(host.changes).toEqual([])
    let heard: boolean[] = []
    document.addEventListener('keydown', () => (heard = [...host.changes]), { once: true })
    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    expect(heard).toContain(true)
  })

  describe('Enter in the composer', () => {
    it('sends in chat mode, and Shift+Enter does not', async () => {
      const { host, editor, editable } = await start('hello')
      const sent = key(editable, 'Enter')
      expect(sent.defaultPrevented).toBe(true)
      expect(host.sends).toEqual([{}])
      caretToEnd(editor)
      key(editable, 'Enter', { shiftKey: true })
      expect(host.sends).toHaveLength(1)
      expect(editor.getMarkdown()).toBe('hello\n')
    })

    it('in composition mode starts a paragraph, and Ctrl+Enter sends', async () => {
      const { fixture, host, editor, editable } = await start('hello')
      host.enterMode.set('composition')
      await settle(fixture)
      caretToEnd(editor)
      key(editable, 'Enter')
      expect(host.sends).toEqual([])
      expect(editor.getMarkdown()).toBe('hello\n')
      key(editable, 'Enter', { ctrlKey: true })
      expect(host.sends).toEqual([{}])
    })

    it('Ctrl+Shift+Enter sends as established fact in either mode', async () => {
      const { fixture, host, editable } = await start('hello')
      key(editable, 'Enter', { ctrlKey: true, shiftKey: true })
      host.enterMode.set('composition')
      await settle(fixture)
      key(editable, 'Enter', { ctrlKey: true, shiftKey: true })
      expect(host.sends).toEqual([{ establishedFact: true }, { establishedFact: true }])
    })

    it('leaves a code block from its blank last line before it would send', async () => {
      const { host, editor, editable } = await start('```\none\n```')
      caretToEnd(editor)
      key(editable, 'Enter', { shiftKey: true })
      key(editable, 'Enter')
      expect(host.sends).toEqual([])
      typeText(editor, 'after')
      expect(editor.getMarkdown()).toBe('```\none\n```\nafter')
    })

    it('on a touch keyboard set to add a line, Enter does not send', async () => {
      vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)', media: query, addEventListener() {}, removeEventListener() {} }))
      const { fixture, host, editable } = await start('hello')
      key(editable, 'Enter')
      expect(host.sends).toEqual([])
      key(editable, 'Enter', { ctrlKey: true })
      expect(host.sends).toEqual([{}])
      host.touchReturn.set('send')
      await settle(fixture)
      key(editable, 'Enter')
      expect(host.sends).toHaveLength(2)
      vi.unstubAllGlobals()
    })

    it('sends nothing in a document', async () => {
      const { host, editable } = await start('hello', 'document')
      key(editable, 'Enter')
      key(editable, 'Enter', { ctrlKey: true })
      expect(host.sends).toEqual([])
    })
  })

  it('registers a host plugin, which takes a key ahead of the send at a higher priority', async () => {
    const { fixture, host, editable } = await start('hello')
    const seen: string[] = []
    host.plugins.set([
      (editor) =>
        editor.registerCommand(
          KEY_ENTER_COMMAND,
          (event) => {
            seen.push(event?.key ?? '')
            return true
          },
          COMMAND_PRIORITY_CRITICAL,
        ),
    ])
    await settle(fixture)
    key(editable, 'Enter')
    expect(seen).toEqual(['Enter'])
    expect(host.sends).toEqual([])
  })

  it('keeps the document when the host\'s plugins change, and unregisters the old ones', async () => {
    const { fixture, host, editor } = await start('one')
    caretToEnd(editor)
    typeText(editor, ' more')
    let removed = 0
    host.plugins.set([() => () => void (removed += 1)])
    await settle(fixture)
    host.plugins.set([])
    await settle(fixture)
    expect(removed).toBe(1)
    expect(editor.getMarkdown()).toBe('one more')
  })

  it('hands a pasted image to the host, named for the moment', async () => {
    const { host, editable } = await start('')
    const file = new File(['x'], 'shot.png', { type: 'image/png' })
    const event = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent
    Object.defineProperty(event, 'clipboardData', {
      value: { items: [{ type: 'image/png', getAsFile: () => file }], getData: () => '', types: [] },
    })
    editable.dispatchEvent(event)
    expect(host.images).toHaveLength(1)
    expect(host.images[0].name).toMatch(/^pasted-image-\d+\.png$/)
    expect(host.images[0].type).toBe('image/png')
  })

  it('reports whether the caret is in a code block or a list', async () => {
    const { editor } = await start('```\ncode\n```\n- item', 'document')
    editor.editor()!.update(
      () => {
        const code = $getRoot().getChildren().find($isCodeNode)
        code?.selectEnd()
      },
      { discrete: true },
    )
    expect(editor.inCodeBlock()).toBe(true)
    expect(editor.inListItem()).toBe(false)
    caretToEnd(editor)
    expect(editor.inCodeBlock()).toBe(false)
    expect(editor.inListItem()).toBe(true)
  })

  describe('what is mounted, by host', () => {
    it('a document has the table plugin and the composer has not: Tab moves to the next cell', async () => {
      const table = '| a | b |\n| --- | --- |\n| c | d |'
      const tabbed = async (mode: EditorEnterMode): Promise<string> => {
        const { editor } = await start(table, mode)
        const lexical = editor.editor()!
        lexical.update(() => void $getRoot().selectStart(), { discrete: true })
        // The key and the typing as the pins make them (`pin/lexical-driver.ts`).
        await perform(lexical, { key: 'Tab' })
        await perform(lexical, { type: 'x' })
        const saved = editor.getMarkdown()
        clearBody()
        return saved
      }
      expect(await tabbed('document')).toBe('| a   | bx  |\n| --- | --- |\n| c   | d   |')
      expect(await tabbed('chat')).not.toBe('| a   | bx  |\n| --- | --- |\n| c   | d   |')
    })

    it('a new value starts a document\'s undo history afresh', async () => {
      const { fixture, host, editor } = await start('one', 'document')
      caretToEnd(editor)
      typeText(editor, ' more')
      host.value.set('two')
      await settle(fixture)
      editor.dispatchCommand(UNDO_COMMAND, undefined)
      commit(editor)
      expect(editor.getMarkdown()).toBe('two')
    })

    it('the composer keeps its history across a new value, as React\'s does', async () => {
      const { fixture, host, editor } = await start('one')
      host.value.set('two')
      await settle(fixture)
      editor.dispatchCommand(UNDO_COMMAND, undefined)
      commit(editor)
      expect(editor.getMarkdown()).toBe('one')
    })

    it('undo takes back a run of typing', async () => {
      const { editor } = await start('one', 'document')
      caretToEnd(editor)
      typeText(editor, ' more')
      editor.dispatchCommand(UNDO_COMMAND, undefined)
      commit(editor)
      expect(editor.getMarkdown()).toBe('one')
    })
  })

  describe('an empty document', () => {
    const paragraphs = (editor: RichEditor): number => editor.editor()!.read('latest', () => $getRoot().getChildrenSize())

    it('opens on one empty paragraph, as React\'s document editors do', async () => {
      const { editor } = await start('', 'document')
      expect(paragraphs(editor)).toBe(1)
      expect(editor.getMarkdown()).toBe('')
    })

    it('Enter then a letter saves a blank line and the letter', async () => {
      const { editor, editable } = await start('', 'document')
      caretToEnd(editor)
      await perform(editor.editor()!, { key: 'Enter' }, async (work) => void (await work()))
      typeText(editor, 'x')
      expect(editor.getMarkdown()).toBe('\nx')
      expect(editable.isConnected).toBe(true)
    })

    it('a block button works on the empty document', async () => {
      const { editor } = await start('', 'document')
      caretToEnd(editor)
      editor.dispatchCommand(INSERT_HEADING_COMMAND, 'h2')
      commit(editor)
      typeText(editor, 'x')
      expect(editor.getMarkdown()).toBe('## x')
    })

    it('a value that becomes empty leaves one empty paragraph', async () => {
      const { fixture, host, editor } = await start('- one\n- two', 'document')
      host.value.set('')
      await settle(fixture)
      expect(paragraphs(editor)).toBe(1)
      expect(editor.getMarkdown()).toBe('')

      editor.setMarkdown('text')
      editor.setMarkdown('')
      expect(paragraphs(editor)).toBe(1)
    })

    it('the composer starts on, and clears to, an empty root, as React\'s does', async () => {
      const { fixture, host, editor } = await start('', 'chat')
      // `ComposerSyncPlugin`'s first sync clears the root too.
      expect(paragraphs(editor)).toBe(0)
      host.value.set('sent')
      await settle(fixture)
      host.value.set('')
      await settle(fixture)
      expect(paragraphs(editor)).toBe(0)
    })
  })

  describe('a new document in the same editor', () => {
    it('takes no selection, so it does not pull the focus in', async () => {
      const { fixture, host, editor, editable } = await start('one', 'document')
      caretToEnd(editor)
      typeText(editor, ' more')
      const elsewhere = document.createElement('input')
      document.body.appendChild(elsewhere)
      elsewhere.focus()

      host.value.set('another document')
      await settle(fixture)
      commit(editor)

      expect(editor.editor()!.read('latest', $getSelection)).toBeNull()
      expect(document.activeElement).toBe(elsewhere)
      expect(editable.contains(document.activeElement)).toBe(false)
      expect(editor.getMarkdown()).toBe('another document')
    })

    it('forgets the list indentation the last document was written in', async () => {
      const { fixture, host, editor } = await start('- a\n    - b', 'document')
      expect(editor.getMarkdown()).toBe('- a\n    - b')
      host.value.set('')
      await settle(fixture)
      caretToEnd(editor)
      typeText(editor, 'x')
      host.value.set('plain')
      await settle(fixture)
      expect(getListIndentUnit(editor.editor()!)).toBe(DEFAULT_LIST_INDENT_UNIT)
    })

    it('does not report the load as an edit', async () => {
      const { fixture, host } = await start('one', 'document')
      host.value.set('')
      await settle(fixture)
      host.value.set('two')
      await settle(fixture)
      expect(host.changes).toEqual([])
    })
  })

  describe('once it is destroyed', () => {
    it('still gives the Markdown it held, not the value it was first given', async () => {
      const { fixture, editor } = await start('first draft', 'document')
      caretToEnd(editor)
      typeText(editor, ' and more')
      fixture.destroy()
      expect(editor.getMarkdown()).toBe('first draft and more')
    })

    it('the same for the composer', async () => {
      const { fixture, editor } = await start('')
      typeText(editor, 'unsent')
      fixture.destroy()
      expect(editor.getMarkdown()).toBe('unsent')
    })
  })
})
