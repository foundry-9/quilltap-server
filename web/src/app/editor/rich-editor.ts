import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core'
import { baseKeymap, chainCommands } from 'prosemirror-commands'
import { history, redo, undo } from 'prosemirror-history'
import { undoInputRule } from 'prosemirror-inputrules'
import { keymap } from 'prosemirror-keymap'
import type { Node as PMNode } from 'prosemirror-model'
import { EditorState, Plugin, type Command } from 'prosemirror-state'
import { EditorView } from 'prosemirror-view'

import { MarkdownCodec } from '@/lib/editor/markdown-codec'
import { matchShortcut } from '@/lib/keyboard/shortcuts'
import { DEFAULT_TOUCH_RETURN, touchReturnAddsNewline, type TouchReturn } from '@/lib/keyboard/touch-return'

import { clipboardProps } from './clipboard'
import { prependParagraph, selectionInCodeBlock, selectionInListItem } from './commands'
import { markdownInputRules } from './input-rules'
import { listMergePlugin } from './list-merge'
import {
  collapseBlockAtStart,
  enter,
  escapeCodeBlock,
  formatKeys,
  insertLineBreak,
  shiftTabInList,
  tabInList,
} from './keymap'
import { editorSchema } from './schema'
import { docFromTree, treeFromDoc } from './tree'

/** What a send carries. `establishedFact`: send this one line as established fact. */
export interface EditorSubmit {
  establishedFact?: boolean
}

/**
 * How Enter is read.
 *  - `document`: Enter is the editor's; nothing sends. A document, a form field.
 *  - `chat`: the composer in chat mode. Enter sends and Shift+Enter starts a
 *    new line; on a touch keyboard set to add a new line, Enter does that and
 *    Cmd/Ctrl+Enter sends.
 *  - `composition`: the composer in document editing mode. Cmd/Ctrl+Enter sends.
 * In both composer modes Cmd/Ctrl+Shift+Enter sends as established fact, and
 * Enter on a blank last line of a code block leaves the block first.
 */
export type EditorEnterMode = 'document' | 'chat' | 'composition'

/**
 * `qt-rich-editor`: the Quilltap rich-text editor, a ProseMirror view over
 * Markdown. The port of React's Lexical editors: the Salon composer
 * (`LexicalComposerWrapper`), Document Mode (`DocumentPane`) and the Markdown
 * field (`MarkdownLexicalEditor`) are this one component with different
 * inputs.
 *
 * **Markdown in, Markdown out, by React's own conversion.** The document is
 * read and written through `MarkdownCodec` (`lib/editor/markdown-codec.ts`),
 * which runs the conversion React's editor runs; `tree.ts` maps its tree to
 * this editor's document and back. Nothing here writes Markdown itself, so a
 * document opened and saved untouched comes back as React saves it
 * (`pin/lexical-pin.spec.ts`).
 *
 * The editor owns the live text. `value` replaces it only when it changes
 * from outside (a draft restored, a document loaded, a send clearing it);
 * read it with `getMarkdown()`. `changed` fires on every edit and does not
 * carry the Markdown: converting on each keystroke is the cost React's
 * composer avoids by debouncing, and the host debounces here the same way.
 *
 * Typeaheads, smart typography and the like are ProseMirror plugins a host
 * passes in `plugins`, in the order `plugin-sets.ts` gives them; they see
 * each key before the editor's own keymap, so Enter picks a menu row before
 * it sends.
 *
 * The editable element carries the classes React's carries
 * (`qt-lexical-contenteditable` and the host's surface class), and each node
 * draws with the `qt-lexical-*` class Lexical's theme gives it, so the shared
 * sheets and every theme style this editor as they style React's.
 *
 * @example
 * <qt-rich-editor
 *   #editor
 *   surfaceClass="qt-chat-composer-input"
 *   ariaLabel="Message"
 *   enterMode="chat"
 *   [value]="draft()"
 *   [placeholder]="placeholder()"
 *   [plugins]="plugins"
 *   (submitted)="send($event)"
 *   (changed)="hasContent.set($event)"
 * />
 */
@Component({
  selector: 'qt-rich-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <div #editable></div>
    @if (placeholderShown()) {
      <div [class]="placeholderClass()" aria-hidden="true">{{ placeholder() }}</div>
    }
  `,
})
export class RichEditor {
  /** The Markdown held from outside. A change replaces the document. */
  readonly value = input('')
  readonly placeholder = input('')
  readonly disabled = input(false)
  /** The editable area's accessible name. React's default, for the Markdown field. */
  readonly ariaLabel = input('Markdown editor')
  /** The browser's spell check on the editable area. */
  readonly spellcheck = input(true)
  /** The host's class on the editable area, beside `qt-lexical-contenteditable`. */
  readonly surfaceClass = input('qt-doc-editor-area')
  /** The class of the placeholder drawn over an empty editor. */
  readonly placeholderClass = input('qt-lexical-placeholder')
  /** The editable area's line height, as React sets it inline: 1.5 in the composer, 1.6 in a document. */
  readonly lineHeight = input('1.5')
  /** The editable area's least height, where the host gives one. */
  readonly minHeight = input<string | null>(null)
  readonly enterMode = input<EditorEnterMode>('document')
  /** What a plain Enter does in chat mode on a touch keyboard: this browser's setting. */
  readonly touchReturn = input<TouchReturn>(DEFAULT_TOUCH_RETURN)
  /** The host's plugins, ahead of the editor's own keys. */
  readonly plugins = input<readonly Plugin[]>([])

  /** Fired on every edit, with whether the editor now holds any text that is not white space. */
  readonly changed = output<boolean>()
  /** Fired when a key sends. */
  readonly submitted = output<EditorSubmit>()
  /** Fired with an image pasted into the editor. */
  readonly imagePaste = output<File>()

  /** Whether the caret is in a code block: the toolbar's code button reads it. */
  readonly inCodeBlock = signal(false)
  /** Whether the selection touches a list item: the toolbar's indent buttons read it. */
  readonly inListItem = signal(false)

  private readonly editable = viewChild.required<ElementRef<HTMLDivElement>>('editable')
  private readonly empty = signal(true)
  protected readonly placeholderShown = computed(() => this.empty() && this.placeholder() !== '')

  private readonly codec = new MarkdownCodec()
  private editorView: EditorView | null = null
  /** The `value` last taken in, so the same value given again does not reset the document. */
  private lastValue: string | null = null

  constructor() {
    afterNextRender(() => this.createView())

    effect(() => {
      const incoming = this.value()
      if (!this.editorView || incoming === this.lastValue) return
      untracked(() => this.replaceDocument(incoming))
    })

    // The view reads these when it is updated, so a change must nudge it.
    effect(() => {
      this.disabled()
      this.spellcheck()
      this.ariaLabel()
      this.surfaceClass()
      this.lineHeight()
      this.minHeight()
      this.placeholder()
      this.editorView?.setProps({})
    })

    effect(() => {
      const plugins = this.buildPlugins(this.plugins())
      const view = this.editorView
      if (view) view.updateState(view.state.reconfigure({ plugins }))
    })

    inject(DestroyRef).onDestroy(() => {
      this.editorView?.destroy()
      this.editorView = null
    })
  }

  // --- the handle (React's `ComposerEditorHandle`) ---------------------------

  focus(options?: FocusOptions): void {
    const view = this.editorView
    if (!view) return
    if (options) (view.dom as HTMLElement).focus(options)
    else view.focus()
  }

  scrollIntoView(options?: ScrollIntoViewOptions): void {
    this.editorView?.dom.scrollIntoView(options)
  }

  /** The document as Markdown. */
  getMarkdown(): string {
    const view = this.editorView
    return view ? this.codec.save(treeFromDoc(view.state.doc)) : this.value()
  }

  /** Replace the document with `markdown`. */
  setMarkdown(markdown: string): void {
    this.replaceDocument(markdown)
  }

  /** Put `text` in a paragraph of its own at the top, an empty one after it, and focus. */
  prependText(text: string): void {
    this.runCommand(prependParagraph(text))
  }

  /** Run a command on the editor and return focus to it. Returns whether it applied. */
  runCommand(command: Command): boolean {
    const view = this.editorView
    if (!view) return false
    const applied = command(view.state, view.dispatch, view)
    view.focus()
    return applied
  }

  /** The ProseMirror view, for a caller that inserts at the caret (the Ω picker). Null before the first render. */
  view(): EditorView | null {
    return this.editorView
  }

  // --- the view ---------------------------------------------------------------

  private parse(markdown: string): PMNode {
    return docFromTree(this.codec.load(markdown))
  }

  private createView(): void {
    const markdown = this.value()
    this.lastValue = markdown
    const state = EditorState.create({ doc: this.parse(markdown), plugins: this.buildPlugins(this.plugins()) })
    this.editorView = new EditorView(
      { mount: this.editable().nativeElement },
      {
        state,
        editable: () => !this.disabled(),
        attributes: () => this.editableAttributes(),
        ...clipboardProps((event) => this.pasteImage(event)),
        handleClick: (view, _pos, event) => this.toggleCheckItem(view, event),
        dispatchTransaction: (tr) => {
          const view = this.editorView
          if (!view) return
          view.updateState(view.state.apply(tr))
          this.readSelection(view.state)
          if (tr.docChanged) {
            this.empty.set(isEmptyDocument(view.state.doc))
            this.changed.emit(view.state.doc.textContent.trim().length > 0)
          }
        },
      },
    )
    this.empty.set(isEmptyDocument(state.doc))
    this.readSelection(state)
  }

  private replaceDocument(markdown: string): void {
    this.lastValue = markdown
    const view = this.editorView
    if (!view) return
    const doc = this.parse(markdown)
    view.updateState(EditorState.create({ doc, plugins: this.buildPlugins(untracked(this.plugins)) }))
    this.empty.set(isEmptyDocument(doc))
    this.readSelection(view.state)
  }

  private readSelection(state: EditorState): void {
    this.inCodeBlock.set(selectionInCodeBlock(state))
    this.inListItem.set(selectionInListItem(state))
  }

  private editableAttributes(): Record<string, string> {
    const minHeight = this.minHeight()
    const placeholder = this.placeholder()
    return {
      class: `${this.surfaceClass()} qt-lexical-contenteditable`,
      role: 'textbox',
      'aria-label': this.ariaLabel(),
      'aria-multiline': 'true',
      ...(placeholder ? { 'aria-placeholder': placeholder } : {}),
      // A contenteditable inherits spell checking, so off must be said.
      spellcheck: String(this.spellcheck()),
      // What Lexical sets on its root, and the host's line height.
      style:
        `white-space: pre-wrap; word-break: break-word; user-select: text; line-height: ${this.lineHeight()};` +
        (minHeight ? ` min-height: ${minHeight};` : ''),
    }
  }

  // --- keys -------------------------------------------------------------------

  /**
   * `KeyboardPlugin`: what Enter does in the composer. After the host's
   * plugins, so an open menu takes Enter first; before the editor's own Enter.
   */
  private sendKeys(): Plugin {
    return new Plugin({
      props: {
        handleKeyDown: (view, event) => {
          if (event.key !== 'Enter' || event.isComposing) return false
          const mode = this.enterMode()
          if (mode === 'document') return false

          if (escapeCodeBlock(view.state, view.dispatch, view)) {
            event.preventDefault()
            return true
          }
          if (matchShortcut(event, 'composer.send-fact')) {
            event.preventDefault()
            this.submitted.emit({ establishedFact: true })
            return true
          }
          // Asked now, not at mount: a tablet can gain or lose a keyboard mid-chat.
          const enterAddsNewline = mode === 'composition' || touchReturnAddsNewline(this.touchReturn())
          if (enterAddsNewline) {
            if (matchShortcut(event, 'composer.send-composition')) {
              event.preventDefault()
              this.submitted.emit({})
              return true
            }
            return false
          }
          if (matchShortcut(event, 'composer.send')) {
            event.preventDefault()
            this.submitted.emit({})
            return true
          }
          return false
        },
      },
    })
  }

  private buildPlugins(hostPlugins: readonly Plugin[]): Plugin[] {
    return [
      markdownInputRules(),
      listMergePlugin(),
      ...hostPlugins,
      this.sendKeys(),
      history(),
      keymap({
        // The first undo after a Markdown shortcut takes back the shortcut and
        // leaves what was typed, as Lexical's separate history entry does.
        'Mod-z': chainCommands(undoInputRule, undo),
        'Mod-y': redo,
        'Shift-Mod-z': redo,
        Backspace: collapseBlockAtStart,
        Enter: enter,
        'Shift-Enter': insertLineBreak,
        Tab: tabInList,
        'Shift-Tab': shiftTabInList,
        ...formatKeys,
      }),
      keymap(baseKeymap),
    ]
  }

  // --- paste and clicks ---------------------------------------------------------

  /** `ImagePastePlugin`: a pasted image goes to the host as a file named for the moment. */
  private pasteImage(event: ClipboardEvent): boolean {
    const items = event.clipboardData?.items
    if (!items) return false
    for (let index = 0; index < items.length; index++) {
      const item = items[index]
      if (!item.type.startsWith('image/')) continue
      event.preventDefault()
      const file = item.getAsFile()
      if (file) {
        const extension = file.type.split('/')[1] || 'png'
        this.imagePaste.emit(new File([file], `pasted-image-${Date.now()}.${extension}`, { type: file.type }))
      }
      return true
    }
    return false
  }

  /**
   * A click on a check-list item's box ticks or clears it (Lexical's
   * `CheckListPlugin`). The box is the item's `::before`, at the start of the
   * line, so the click is measured against that.
   */
  private toggleCheckItem(view: EditorView, event: MouseEvent): boolean {
    const target = event.target
    if (!(target instanceof HTMLElement) || target.getAttribute('role') !== 'checkbox') return false
    if (!view.editable) return false
    const rect = target.getBoundingClientRect()
    const box = parseFloat(getComputedStyle(target, '::before').width) || 0
    const rtl = target.dir === 'rtl' || getComputedStyle(target).direction === 'rtl'
    const onBox = rtl
      ? event.clientX < rect.right && event.clientX > rect.right - box
      : event.clientX > rect.left && event.clientX < rect.left + box
    if (!onBox) return false
    const pos = view.posAtDOM(target, 0)
    const $pos = view.state.doc.resolve(pos)
    const item = $pos.parent
    if (item.type !== editorSchema.nodes['list_item'] || item.attrs['checked'] === null) return false
    view.dispatch(view.state.tr.setNodeMarkup($pos.before(), null, { checked: !item.attrs['checked'] }))
    return true
  }
}

/** An editor with nothing in it: one empty paragraph. */
function isEmptyDocument(doc: PMNode): boolean {
  const first = doc.firstChild
  return doc.childCount === 1 && !!first && first.type === editorSchema.nodes['paragraph'] && first.content.size === 0
}
