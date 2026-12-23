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
import { $isCodeNode } from '@lexical/code'
import { $canShowPlaceholderCurry } from '@lexical/text'
import {
  $getRoot,
  $getSelection,
  $isRangeSelection,
  COMMAND_PRIORITY_BEFORE_EDITOR,
  KEY_ESCAPE_COMMAND,
  type LexicalCommand,
  type LexicalEditor,
} from 'lexical'

import { focusEditor, prependEditorText, scrollEditorIntoView } from '@/lib/editor/lexical/plugins/external-control'
import { $selectionIsInListItem, registerFormattingCommands } from '@/lib/editor/lexical/plugins/formatting-commands'
import { registerImagePaste } from '@/lib/editor/lexical/plugins/image-paste'
import { registerComposerKeyboard } from '@/lib/editor/lexical/plugins/keyboard'
import { getEditorMarkdown } from '@/lib/editor/lexical/plugins/markdown-bridge'
import { dialogOf } from '@/lib/ui/dialog-routing'
import { DEFAULT_TOUCH_RETURN, type TouchReturn } from '@/lib/keyboard/touch-return'

import { registerDocReferenceChips } from './doc-ref/doc-ref-chip'
import { EDITOR_TRANSFORMERS, loadMarkdown, mountLexical, type EditorPlugin, type LexicalMount } from './lexical-mount'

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
 * Lexical gives up focus at an Escape. In a dialog the Escape is the dialog's:
 * it may ask whether the words are to go, and "Keep editing" returns to an
 * editor that still has its caret. Outside one, Escape still leaves the editor.
 */
const keepFocusInDialog: EditorPlugin = (editor) =>
  editor.registerCommand(
    KEY_ESCAPE_COMMAND,
    () => dialogOf(editor.getRootElement()) !== null,
    COMMAND_PRIORITY_BEFORE_EDITOR,
  )

/**
 * `qt-rich-editor`: the Quilltap rich-text editor, Lexical over Markdown. It
 * is React's editor, not a port of it: the same Lexical packages, mounted
 * without React (`lexical-mount.ts`), with the repo's own plugins called from
 * the one copy both UIs share (`lib/editor/lexical/plugins/`). The Salon
 * composer (`LexicalComposerWrapper`), Document Mode (`DocumentPane`) and the
 * Markdown field (`MarkdownLexicalEditor`) are this one component with
 * different inputs.
 *
 * **Markdown in, Markdown out, by React's own conversion.** The document is
 * read and written by the functions React's editors call
 * (`setEditorMarkdown`, `getEditorMarkdown`), so a document opened and saved
 * untouched comes back as React saves it (`pin/lexical-pin.spec.ts`).
 *
 * The editor owns the live text. `value` replaces it only when it changes
 * from outside (a draft restored, a document loaded, a send clearing it);
 * read it with `getMarkdown()`. `changed` fires on every edit and does not
 * carry the Markdown: converting on each keystroke is the cost React's
 * composer avoids by debouncing, and the host debounces here the same way.
 *
 * What React mounts differs by host, and so does this, by `enterMode`:
 *
 * - `document` (Document Mode, the Markdown field): `TablePlugin` is mounted,
 *   and a new `value` starts the undo history afresh, as React's remount of
 *   the editor for a new document does. One thing differs from that remount: a
 *   new document loaded while the editor has the focus keeps the focus, where
 *   React's new editor starts without it.
 * - `chat` and `composition` (the Salon composer): no `TablePlugin`;
 *   `KeyboardPlugin` reads Enter, and `ImagePastePlugin` hands a pasted image
 *   to the host.
 *
 * After those come `FormattingCommandPlugin` and then the host's `plugins`
 * (typeaheads, smart typography and the like, in the order `plugin-sets.ts`
 * gives them), each a function that registers on the Lexical editor.
 *
 * The editable element carries the attributes `LexicalContentEditable`
 * writes and the classes React's hosts give it, and each node draws with the
 * `qt-lexical-*` class of the shared theme (`lib/editor/lexical/theme.ts`),
 * so the shared sheets and every theme style this editor as they style
 * React's.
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
    <div
      #root
      [class]="surfaceClass() + ' qt-lexical-contenteditable'"
      [attr.contenteditable]="editable()"
      [attr.role]="'textbox'"
      [attr.aria-label]="ariaLabel()"
      [attr.aria-multiline]="'true'"
      [attr.aria-placeholder]="placeholder() || null"
      [attr.aria-autocomplete]="editable() ? null : 'none'"
      [attr.aria-readonly]="editable() ? null : 'true'"
      [attr.tabindex]="editable() ? null : -1"
      [attr.spellcheck]="spellcheck()"
      [style.line-height]="lineHeight()"
      [style.min-height]="minHeight()"
      (keydown.escape)="commitBeforeEscape($event)"
    ></div>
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
  /** Read when the editor is made, for what is mounted; after that, for what Enter does. */
  readonly enterMode = input<EditorEnterMode>('document')
  /** What a plain Enter does in chat mode on a touch keyboard: this browser's setting. */
  readonly touchReturn = input<TouchReturn>(DEFAULT_TOUCH_RETURN)
  /** The host's plugins, after the editor's own. */
  readonly plugins = input<readonly EditorPlugin[]>([])

  /** Fired on every edit, with whether the editor now holds any text that is not white space. */
  readonly changed = output<boolean>()
  /** Fired when a key sends. */
  readonly submitted = output<EditorSubmit>()
  /** Fired with an image pasted into the composer. */
  readonly imagePaste = output<File>()

  /** Whether the caret is in a code block: the toolbar's code button reads it. */
  readonly inCodeBlock = signal(false)
  /** Whether the selection touches a list item: the toolbar's indent buttons read it. */
  readonly inListItem = signal(false)

  private readonly element = viewChild.required<ElementRef<HTMLDivElement>>('root')
  /** `isEditable` of `LexicalContentEditable`: the editor's own word on it. */
  protected readonly editable = signal(true)
  private readonly canShowPlaceholder = signal(true)
  protected readonly placeholderShown = computed(() => this.canShowPlaceholder() && this.placeholder() !== '')

  private mount: LexicalMount | null = null
  /** The editor, once it is made: read by the reactions that follow an input. */
  private readonly mounted = signal<LexicalEditor | null>(null)
  /** The `value` last taken in, so the same value given again does not reset the document. */
  private lastValue: string | null = null
  /** The Markdown the editor held when it was destroyed. */
  private lastMarkdown: string | null = null
  private removeKeyboard: (() => void) | null = null
  /** What the keyboard handler was last registered with. */
  private keyboardFor: string | null = null
  private removeHostPlugins: (() => void) | null = null
  private hostPlugins: readonly EditorPlugin[] | null = null

  constructor() {
    afterNextRender(() => this.createEditor())

    effect(() => {
      const incoming = this.value()
      if (!this.mounted() || incoming === this.lastValue) return
      untracked(() => this.replaceDocument(incoming))
    })

    // `EditableSync`.
    effect(() => {
      const disabled = this.disabled()
      this.mounted()?.setEditable(!disabled)
    })

    // `KeyboardPlugin` registers again when one of its props changes, and is
    // not mounted at all in a document.
    effect(() => {
      const mode = this.enterMode()
      const touchReturn = this.touchReturn()
      const editor = this.mounted()
      if (!editor) return
      untracked(() => this.mountKeyboard(editor, mode, touchReturn))
    })

    effect(() => {
      const plugins = this.plugins()
      const mount = this.mount
      if (!this.mounted() || !mount || plugins === this.hostPlugins) return
      untracked(() => {
        this.removeHostPlugins?.()
        this.hostPlugins = plugins
        this.removeHostPlugins = mount.register(plugins)
      })
    })

    inject(DestroyRef).onDestroy(() => {
      // A host that saves its draft as it goes away asks after this has run.
      if (this.mount) this.lastMarkdown = getEditorMarkdown(this.mount.editor, EDITOR_TRANSFORMERS)
      this.removeKeyboard?.()
      this.mount?.dispose()
      this.mount = null
    })
  }

  // --- the handle (React's `ComposerEditorHandle`) ---------------------------

  focus(options?: FocusOptions): void {
    if (this.mount) focusEditor(this.mount.editor, options)
  }

  scrollIntoView(options?: ScrollIntoViewOptions): void {
    if (this.mount) scrollEditorIntoView(this.mount.editor, options)
  }

  /**
   * The document as Markdown. Once the editor is destroyed, the document as it
   * was at that moment: a child is destroyed before its host, and a host that
   * flushes a draft from its own `onDestroy` must get what was written, not
   * the `value` it first passed in.
   *
   * Where the host stays and only the editor goes (`@if (seat()) {
   * <qt-rich-editor …> }`), the host's `viewChild(RichEditor)` is undefined
   * by then and its destroy hook does not run: a pending timer that reads
   * `this.editor()?.getMarkdown()` gets nothing. Keep the component reference
   * when `changed` fires and read from that.
   */
  getMarkdown(): string {
    if (this.mount) return getEditorMarkdown(this.mount.editor, EDITOR_TRANSFORMERS)
    return this.lastMarkdown ?? this.value()
  }

  /** Replace the document with `markdown`. It is there to read when this returns. */
  setMarkdown(markdown: string): void {
    this.replaceDocument(markdown)
    this.commit()
  }

  /**
   * Put `text` in a paragraph of its own at the top, an empty one after it,
   * and focus. It is there to read, and `changed` has been sent, when this
   * returns.
   */
  prependText(text: string): void {
    if (!this.mount) return
    prependEditorText(this.mount.editor, text)
    this.commit()
  }

  /**
   * Commit what the editor has pending. Lexical batches an update to the end
   * of the task, which is soon enough for a key; a host that calls a method
   * and reads the Markdown in the same breath is not kept waiting.
   */
  private commit(): void {
    this.mount?.editor.update(() => {}, { discrete: true })
  }

  /**
   * What a paste or an input method has just put in is pending until the end
   * of the task. The dialog an Escape is for asks at once whether there is
   * anything to lose, so the host is told first: this hears the key before
   * Lexical does, and long before the document.
   */
  protected commitBeforeEscape(event: Event): void {
    if (!(event as KeyboardEvent).isComposing) this.commit()
  }

  /**
   * Dispatch a Lexical command on the editor (a toolbar button's
   * `FORMAT_TEXT_COMMAND`, or one of `lib/editor/lexical/plugins/formatting-commands.ts`)
   * and return focus to it. Returns whether a handler took it.
   */
  dispatchCommand<P>(command: LexicalCommand<P>, payload: P): boolean {
    const editor = this.mount?.editor
    if (!editor) return false
    const handled = editor.dispatchCommand(command, payload)
    focusEditor(editor)
    return handled
  }

  /** The Lexical editor, for a caller that inserts at the caret (the Ω picker). Null before the first render. */
  editor(): LexicalEditor | null {
    return this.mounted()
  }

  // --- the editor ---------------------------------------------------------------

  private createEditor(): void {
    const mode = untracked(this.enterMode)
    const composer = mode !== 'document'
    const mount = mountLexical(this.element().nativeElement, {
      namespace: composer ? 'ChatComposer' : 'MarkdownLexicalEditor',
      editable: !untracked(this.disabled),
      tables: !composer,
      onError: (error) => console.error('[qt-rich-editor] Editor error:', error),
    })
    const { editor } = mount
    this.mount = mount

    // `ContentEditable` and its placeholder follow the editor.
    this.editable.set(editor.isEditable())
    const readPlaceholder = () =>
      this.canShowPlaceholder.set(editor.read('latest', $canShowPlaceholderCurry(editor.isComposing())))
    mount.register([
      (e) =>
        e.registerEditableListener((isEditable) => {
          this.editable.set(isEditable)
          readPlaceholder()
        }),
      (e) => e.registerUpdateListener(readPlaceholder),
    ])

    // The document, as `ComposerSyncPlugin` and `MarkdownBridgePlugin` first load it.
    const markdown = untracked(this.value)
    this.lastValue = markdown
    loadMarkdown(editor, markdown, composer ? 'composer' : 'document', true)

    // Editor to host: every edit, never the load.
    mount.register([
      (e) =>
        e.registerUpdateListener(({ editorState, tags, dirtyElements, dirtyLeaves }) => {
          editorState.read(() => {
            this.inCodeBlock.set($caretInCodeBlock())
            this.inListItem.set($selectionIsInListItem())
          })
          if (tags.has('external-sync')) return
          if (dirtyElements.size === 0 && dirtyLeaves.size === 0) return
          this.changed.emit(editorState.read(() => $getRoot().getTextContent().trim().length > 0))
        }),
    ])

    if (composer) {
      this.mountKeyboard(editor, mode, untracked(this.touchReturn))
      mount.register([
        (e) =>
          registerImagePaste(e, {
            onImagePaste: async (file) => this.imagePaste.emit(file),
          }),
      ])
    }
    mount.register([registerFormattingCommands, registerDocReferenceChips, keepFocusInDialog])

    this.hostPlugins = untracked(this.plugins)
    this.removeHostPlugins = mount.register(this.hostPlugins)

    readPlaceholder()
    this.mounted.set(editor)
  }

  private mountKeyboard(editor: LexicalEditor, mode: EditorEnterMode, touchReturn: TouchReturn): void {
    const key = `${mode} ${touchReturn}`
    if (key === this.keyboardFor) return
    this.keyboardFor = key
    this.removeKeyboard?.()
    this.removeKeyboard =
      mode === 'document'
        ? null
        : registerComposerKeyboard(editor, {
            documentEditingMode: mode === 'composition',
            onSubmit: (options) => this.submitted.emit(options ?? {}),
            touchReturn,
          })
  }

  private replaceDocument(markdown: string): void {
    this.lastValue = markdown
    const editor = this.mount?.editor
    if (!editor) return
    // React makes a new editor for a new document; the composer keeps its own.
    loadMarkdown(editor, markdown, untracked(this.enterMode) === 'document' ? 'document' : 'composer', false)
  }
}

/** Whether the caret, or the start of the selection, is in a code block. Read context only. */
function $caretInCodeBlock(): boolean {
  const selection = $getSelection()
  if (!$isRangeSelection(selection)) return false
  const node = selection.anchor.getNode()
  return $isCodeNode(node) || $isCodeNode(node.getParent())
}
