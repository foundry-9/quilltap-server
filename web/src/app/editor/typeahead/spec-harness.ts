/**
 * For the typeaheads' specs: the Lexical editor `qt-rich-editor` mounts
 * (`lexical-mount.ts`), in the document, with the plugins under test and the
 * injector their menus are drawn in. The counterpart of React's
 * `__tests__/helpers/lexicalPluginHarness.tsx`, whose seeds and key presses
 * these are.
 *
 * Text is seeded literally, never parsed as Markdown: half the cases are about
 * backslashes and colons, and a parse would eat them before a plugin saw them.
 * A key goes through `KEY_DOWN_COMMAND`, the seam the plugins register on.
 */

import { ApplicationRef, EnvironmentInjector, provideZonelessChangeDetection, type Provider } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { $createCodeNode } from '@lexical/code'
import {
  $createLineBreakNode,
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $getSelection,
  $isRangeSelection,
  $setCompositionKey,
  KEY_DOWN_COMMAND,
  UNDO_COMMAND,
  type ElementNode,
  type LexicalEditor,
  type LexicalNode,
} from 'lexical'

import { $createDocumentReferenceDataNode } from '@/lib/editor/lexical/doc-reference'

import { windowContainer } from '../../ui/dialog-layer'
import { mountLexical, type EditorPlugin } from '../lexical-mount'

// jsdom has no layout for a Range, which the menu's placement asks for. A real
// browser always answers.
if (typeof Range !== 'undefined' && !Range.prototype.getClientRects) {
  Range.prototype.getClientRects = function (): DOMRectList {
    return { length: 0, item: () => null, [Symbol.iterator]: () => [][Symbol.iterator]() } as unknown as DOMRectList
  }
  Range.prototype.getBoundingClientRect = function (): DOMRect {
    return { x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0, toJSON: () => '' } as DOMRect
  }
}

export interface TypeaheadHarness {
  editor: LexicalEditor
  /** The editable element. */
  root: HTMLElement
  injector: EnvironmentInjector
  /** One paragraph of literal text, the caret at its end. */
  seed(text: string): void
  /** One paragraph whose lines are joined by line breaks (Shift+Enter), the caret at its end. */
  seedLines(...lines: string[]): void
  /** A paragraph whose `text` follows a bold run. */
  seedAfterBoldRun(bold: string, text: string): void
  /** A paragraph whose `text` follows a document chip. */
  seedAfterChip(text: string): void
  /** A fenced code block. */
  seedCodeBlock(text: string): void
  /** A paragraph of inline code. */
  seedInlineCode(text: string): void
  /** Type `text` a character at a time at the caret, as the keyboard would. */
  type(text: string): void
  /** Press a key. `handled` is whether a plugin took it (`defaultPrevented`). */
  press(key: string, init?: KeyboardEventInit): { handled: boolean; event: KeyboardEvent }
  /** Put the editor into (or out of) an IME composition. */
  setComposing(composing: boolean): void
  /** The document as text; a line break reads as a newline. */
  text(): string
  /** The caret's offset in its text node. */
  caretOffset(): number | null
  /** The open menu's element, or null when it is shut. */
  menu(): HTMLElement | null
  /** The open menu's row labels, or null when it is shut. */
  menuRows(): string[] | null
  /** The label of the highlighted row, or null. */
  activeRow(): string | null
  undo(): void
  /** Commit any batched update, so the next read sees it. */
  flush(): void
  /** Let effects, promises and the render they schedule settle. */
  settle(): Promise<void>
  destroy(): void
}

/**
 * Mount an editor. `plugins` is given the injector and returns the plugins
 * under test, in order. `providers` are the test bed's, or `'configured'` when
 * the spec has set it up itself.
 */
export function mountTypeaheadEditor(
  plugins: (injector: EnvironmentInjector) => EditorPlugin[],
  providers: Provider[] | 'configured' = [],
): TypeaheadHarness {
  // A spec that has mounted a component of its own has configured the test bed already.
  if (providers !== 'configured') {
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection(), ...providers] })
  }
  const injector = TestBed.inject(EnvironmentInjector)

  const root = document.createElement('div')
  root.contentEditable = 'true'
  root.tabIndex = 0
  // In the page, as an editor is: the menu's placement and focus need a connected editable.
  windowContainer()?.appendChild(root)
  const mount = mountLexical(root, {
    namespace: 'typeahead-harness',
    editable: true,
    tables: false,
    onError: (error) => {
      throw error
    },
    plugins: plugins(injector),
  })
  const { editor } = mount
  // Lexical writes the browser's selection only into an editor that has the focus.
  root.focus()

  const flush = () => editor.update(() => {}, { discrete: true })

  /** Replace the document with one block and put the caret at the end of its last text. */
  const install = (build: () => { block: ElementNode; caret: LexicalNode }) => {
    editor.update(
      () => {
        const root = $getRoot()
        root.clear()
        const { block, caret } = build()
        root.append(block)
        caret.selectEnd()
      },
      { discrete: true },
    )
  }

  return {
    editor,
    root,
    injector,
    seed: (value) =>
      install(() => {
        const text = $createTextNode(value)
        return { block: $createParagraphNode().append(text), caret: text }
      }),
    seedLines: (...lines) =>
      install(() => {
        const paragraph = $createParagraphNode()
        let last: LexicalNode = paragraph
        lines.forEach((line, index) => {
          if (index > 0) paragraph.append($createLineBreakNode())
          const text = $createTextNode(line)
          paragraph.append(text)
          last = text
        })
        return { block: paragraph, caret: last }
      }),
    seedAfterBoldRun: (bold, value) =>
      install(() => {
        const boldNode = $createTextNode(bold)
        boldNode.setFormat('bold')
        const text = $createTextNode(value)
        return { block: $createParagraphNode().append(boldNode, text), caret: text }
      }),
    seedAfterChip: (value) =>
      install(() => {
        const chip = $createDocumentReferenceDataNode({
          uri: 'qtap://store/notes.md',
          displayName: 'notes.md',
          mountPointId: 'store',
          path: 'notes.md',
        })
        const text = $createTextNode(value)
        return { block: $createParagraphNode().append(chip, text), caret: text }
      }),
    seedCodeBlock: (value) =>
      install(() => {
        const text = $createTextNode(value)
        return { block: $createCodeNode().append(text), caret: text }
      }),
    seedInlineCode: (value) =>
      install(() => {
        const text = $createTextNode(value)
        text.setFormat('code')
        return { block: $createParagraphNode().append(text), caret: text }
      }),
    type(value) {
      for (const char of value) {
        editor.update(
          () => {
            const selection = $getSelection()
            if ($isRangeSelection(selection)) selection.insertText(char)
          },
          { discrete: true },
        )
      }
    },
    press(key, init = {}) {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
      editor.dispatchCommand(KEY_DOWN_COMMAND, event)
      flush()
      return { handled: event.defaultPrevented, event }
    },
    setComposing(composing) {
      editor.update(
        () => {
          const selection = $getSelection()
          $setCompositionKey(composing && $isRangeSelection(selection) ? selection.anchor.key : null)
        },
        { discrete: true },
      )
    },
    text: () => editor.getEditorState().read(() => $getRoot().getTextContent()),
    caretOffset: () =>
      editor.getEditorState().read(() => {
        const selection = $getSelection()
        return $isRangeSelection(selection) ? selection.anchor.offset : null
      }),
    menu: () => document.querySelector<HTMLElement>('.qt-typeahead-menu'),
    menuRows() {
      const menu = document.querySelector<HTMLElement>('.qt-typeahead-menu')
      if (!menu) return null
      return Array.from(menu.querySelectorAll('.qt-typeahead-option-label')).map((row) => row.textContent ?? '')
    },
    activeRow: () =>
      document.querySelector('.qt-typeahead-menu .qt-typeahead-option-active .qt-typeahead-option-label')?.textContent ?? null,
    undo() {
      editor.dispatchCommand(UNDO_COMMAND, undefined)
      flush()
    },
    flush,
    async settle() {
      for (let turn = 0; turn < 3; turn += 1) {
        await Promise.resolve()
        await TestBed.inject(ApplicationRef).whenStable()
      }
    },
    destroy() {
      mount.dispose()
      root.remove()
    },
  }
}
