/**
 * Lexical, mounted without React: what `LexicalComposer` and the wrappers of
 * `@lexical/react` do for React's three editors (`LexicalComposerWrapper`,
 * `DocumentPane`, `MarkdownLexicalEditor`), done here in the same order with
 * the same options. No framework is imported, so the pins and the
 * differential test (`__tests__/unit/editor-pin/`) mount exactly what
 * `qt-rich-editor` mounts.
 *
 * Each wrapper is a few lines over a framework-free `register…` function; this
 * calls those functions directly:
 *
 * | React | here |
 * |---|---|
 * | `LexicalComposer` | `createEditor` with the namespace, nodes, theme and `editable`; the root seeded with one empty paragraph in an update tagged `history-merge`; `setEditable` once mounted |
 * | `ContentEditable` | `editor.setRootElement(element)` (the element's attributes are the component's) |
 * | `RichTextPlugin` | `registerRichText`, `registerDragonSupport` |
 * | `HistoryPlugin` | `registerHistory` with a new history state and the default delay, 1000 ms |
 * | `ListPlugin` | `registerList` with `restoreNumbering: false`, no strict indent, and the second `registerList` its `useList` makes |
 * | `CheckListPlugin` | `registerCheckList` with `disableTakeFocusOnClick: false` |
 * | `TablePlugin` | `registerTablePlugin` (nested tables off) and `registerTableSelectionObserver` with the Tab handler; cell merge and background colour stay on, which register nothing; horizontal scroll off |
 * | `MarkdownShortcutPlugin` | `registerMarkdownShortcuts` with the editor's transformers |
 *
 * React mounts `TablePlugin` in Document Mode and the Markdown field and not
 * in the Salon composer, so it is an option here.
 *
 * The host's own plugins are registered after these, in the order given.
 */

import { registerDragonSupport } from '@lexical/dragon'
import { createEmptyHistoryState, registerHistory } from '@lexical/history'
import { registerCheckList, registerList } from '@lexical/list'
import { registerMarkdownShortcuts, type Transformer } from '@lexical/markdown'
import { registerRichText } from '@lexical/rich-text'
import { registerTablePlugin, registerTableSelectionObserver } from '@lexical/table'
import {
  $createParagraphNode,
  $getRoot,
  $getSelection,
  $setSelection,
  CLEAR_HISTORY_COMMAND,
  createEditor,
  HISTORY_MERGE_TAG,
  mergeRegister,
  type Klass,
  type LexicalEditor,
  type LexicalNode,
} from 'lexical'

import { DOC_REFERENCE_DATA_TRANSFORMER } from '@/lib/editor/lexical/doc-reference'
import { DEFAULT_LIST_INDENT_UNIT, setListIndentUnit } from '@/lib/editor/lexical/list-indentation'
import { $importMarkdownWith, composerTransformers } from '@/lib/editor/lexical/markdown-bridge'
import { setEditorMarkdown } from '@/lib/editor/lexical/plugins/markdown-bridge'
import { CODEC_NODES } from '@/lib/editor/lexical/nodes'
import { composerTheme } from '@/lib/editor/lexical/theme'

/**
 * The editor's nodes: the ten every Quilltap editor registers and the `#`
 * document reference. React's reference node draws its chip as a React
 * element; here the node carries the data alone and `doc-ref-chip.ts` draws.
 */
export const EDITOR_NODES: ReadonlyArray<Klass<LexicalNode>> = CODEC_NODES

/** `COMPOSER_TRANSFORMERS`, bound to this editor's document-reference node. */
export const EDITOR_TRANSFORMERS: Transformer[] = composerTransformers(DOC_REFERENCE_DATA_TRANSFORMER)

/** HistoryPlugin's default `delay`. */
const HISTORY_DELAY_MS = 1000

/** One of the host's plugins: registers on the editor and returns its unregister. */
export type EditorPlugin = (editor: LexicalEditor) => () => void

export interface LexicalMountOptions {
  /** `initialConfig.namespace`. */
  namespace: string
  /** `initialConfig.editable`. */
  editable: boolean
  /** Whether `TablePlugin` is mounted: Document Mode and the Markdown field, not the composer. */
  tables: boolean
  onError: (error: Error) => void
  /** The host's plugins, registered after Lexical's own, in order. */
  plugins?: readonly EditorPlugin[]
}

export interface LexicalMount {
  editor: LexicalEditor
  /** Register further plugins, after everything already registered. Returns their unregister. */
  register(plugins: readonly EditorPlugin[]): () => void
  /** Unregister everything and let go of the element. */
  dispose(): void
}

/** Mount a Lexical editor on `element`, a contenteditable. */
export function mountLexical(element: HTMLElement, options: LexicalMountOptions): LexicalMount {
  // LexicalComposer.
  const editor = createEditor({
    editable: options.editable,
    namespace: options.namespace,
    nodes: EDITOR_NODES,
    onError: options.onError,
    theme: composerTheme,
  })
  editor.update(
    () => {
      const root = $getRoot()
      if (root.isEmpty()) {
        const paragraph = $createParagraphNode()
        root.append(paragraph)
        // No root element yet, so only a selection already there is kept.
        if ($getSelection() !== null) paragraph.select()
      }
    },
    { tag: HISTORY_MERGE_TAG },
  )

  // ContentEditable's ref.
  editor.setRootElement(element)

  const unregister: Array<() => void> = []

  // RichTextPlugin (a layout effect, so ahead of everything below).
  unregister.push(mergeRegister(registerRichText(editor), registerDragonSupport(editor)))
  // LexicalComposer's own layout effect.
  editor.setEditable(options.editable)

  unregister.push(registerHistory(editor, createEmptyHistoryState(), HISTORY_DELAY_MS))
  unregister.push(registerList(editor, { restoreNumbering: false }))
  unregister.push(registerList(editor))
  unregister.push(registerCheckList(editor, { disableTakeFocusOnClick: false }))
  if (options.tables) {
    unregister.push(registerTablePlugin(editor))
    unregister.push(registerTableSelectionObserver(editor, true))
  }
  unregister.push(registerMarkdownShortcuts(editor, EDITOR_TRANSFORMERS))

  const register = (plugins: readonly EditorPlugin[]): (() => void) => {
    const added = plugins.map((plugin) => plugin(editor))
    const remove = () => {
      for (const one of added.reverse()) one()
      added.length = 0
    }
    unregister.push(remove)
    return remove
  }
  if (options.plugins) register(options.plugins)

  return {
    editor,
    register,
    dispose() {
      for (const one of unregister.reverse()) one()
      unregister.length = 0
      editor.setRootElement(null)
    },
  }
}

/** The kind of host an editor is mounted for: a document's editor, or the chat composer. */
export type EditorHost = 'document' | 'composer'

/**
 * Put `markdown` into a mounted editor as its host's React counterpart does.
 * `first` is the load at mount; after it, a load is a new `value` from the
 * host.
 *
 * **A document** (`MarkdownBridgePlugin`'s first load, in an editor React
 * makes anew for each document by `key`). Empty Markdown at mount imports
 * nothing, so the paragraph the mount seeded stays: Enter, and a block button
 * on the empty document, have a block to work on. A later load stands in for
 * React's new editor: no selection (so the load does not pull the keyboard's
 * focus into the editor, as Lexical's import would with one), the remembered
 * list indentation forgotten, an empty document one empty paragraph, and the
 * undo history cleared.
 *
 * **The composer** (`ComposerSyncPlugin`, one editor for the chat's life):
 * the root is cleared and the Markdown imported, an empty value leaving an
 * empty root, as React's does.
 *
 * Tagged `external-sync`, which every listener that reports an edit skips.
 */
export function loadMarkdown(editor: LexicalEditor, markdown: string, host: EditorHost, first: boolean): void {
  if (host === 'composer') {
    setEditorMarkdown(editor, markdown, EDITOR_TRANSFORMERS)
    return
  }
  if (first && !markdown) return
  editor.update(
    () => {
      if (!first) {
        $setSelection(null)
        setListIndentUnit(editor, DEFAULT_LIST_INDENT_UNIT)
      }
      if (markdown) {
        $importMarkdownWith(editor, markdown, EDITOR_TRANSFORMERS)
      } else {
        $getRoot().clear().append($createParagraphNode())
      }
    },
    { tag: 'external-sync' },
  )
  if (!first) editor.dispatchCommand(CLEAR_HISTORY_COMMAND, undefined)
}
