/**
 * The Markdown codec: the one place Markdown becomes an editor's tree and a
 * tree becomes Markdown again, for an editor that is not Lexical.
 *
 * The Angular editor draws with ProseMirror, but what it writes to a user's
 * files must be, byte for byte, what React's Lexical editor writes. So the
 * conversion is not re-implemented: it is React's own
 * (`lib/editor/lexical/markdown-bridge.ts`, on `@lexical/markdown`), run in a
 * Lexical editor that has no view. `load` imports Markdown and hands back
 * Lexical's tree as plain JSON; `save` takes a tree of the same shape and
 * exports it. The editor's only part is to map that tree to its own document
 * and back (`web/src/app/editor/tree.ts`).
 *
 * A codec belongs to one open document. It remembers the list indentation the
 * document was loaded with, as React's editor does, so a save re-indents
 * sub-lists to the document's own unit.
 *
 * @module lib/editor/markdown-codec
 */

import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  createEditor,
  type LexicalEditor,
  type SerializedEditorState,
} from 'lexical'
import { LINK } from '@lexical/markdown'

import { DOC_REFERENCE_DATA_TRANSFORMER } from './lexical/doc-reference'
import {
  $exportMarkdownWith,
  $importMarkdownWith,
  DEFAULT_PRESERVED_MARKDOWN_CHARS,
  composerTransformers,
} from './lexical/markdown-bridge'
import { CODEC_NODES } from './lexical/nodes'

/** One node of Lexical's serialised tree: its `type`, and whatever that type carries. */
export interface CodecNode {
  type: string
  [key: string]: unknown
}

/** A node with children. */
export interface CodecElement extends CodecNode {
  children: CodecNode[]
}

/** Lexical's serialised editor state. */
export interface CodecTree {
  root: CodecElement
}

/** The transformer set, bound to the view-less document-reference node. */
const CODEC_TRANSFORMERS = composerTransformers(DOC_REFERENCE_DATA_TRANSFORMER)

/** A tree with nothing in it but the one empty paragraph an editor needs. */
function emptyTree(): CodecTree {
  return {
    root: {
      children: [
        { children: [], direction: null, format: '', indent: 0, textFormat: 0, textStyle: '', type: 'paragraph', version: 1 },
      ],
      direction: null,
      format: '',
      indent: 0,
      type: 'root',
      version: 1,
    },
  }
}

export class MarkdownCodec {
  private readonly editor: LexicalEditor

  constructor() {
    this.editor = createEditor({
      namespace: 'MarkdownCodec',
      nodes: [...CODEC_NODES],
      onError: (error: Error) => {
        throw error
      },
    })
  }

  /** Markdown to tree. Also remembers the document's list indentation for `save`. */
  load(markdown: string): CodecTree {
    this.editor.update(
      () => {
        $importMarkdownWith(this.editor, markdown, CODEC_TRANSFORMERS)
      },
      { discrete: true },
    )
    const tree = this.editor.getEditorState().toJSON() as unknown as CodecTree
    return tree.root.children.length > 0 ? tree : emptyTree()
  }

  /**
   * What Lexical's link shortcut makes of `text` when its last character, a
   * `)`, has just been typed: `text` is one run of text up to the caret. The
   * shortcut itself is run (`LINK.replace` of `@lexical/markdown`, as
   * `registerMarkdownShortcuts` calls it), so the rules for a nested bracket,
   * an escape or a title are Lexical's and not a second copy of them.
   *
   * Returns null when the text does not end in a link; otherwise the inline
   * nodes the run becomes. They hold no link when the shortcut matched and
   * then declined (an escaped bracket): the text is left as typed, and no
   * other shortcut is tried for that character.
   */
  typedLink(text: string): CodecNode[] | null {
    const { regExp, replace } = LINK
    const match = regExp ? text.match(regExp) : null
    if (!match || !replace) return null
    this.editor.update(
      () => {
        const node = $createTextNode(text)
        $getRoot().clear().append($createParagraphNode().append(node))
        const start = match.index || 0
        const end = start + match[0].length
        const matched = start === 0 ? node.splitText(end)[0] : node.splitText(start, end)[1]
        replace(matched, match)
      },
      { discrete: true },
    )
    const tree = this.editor.getEditorState().toJSON() as unknown as CodecTree
    const paragraph = tree.root.children[0] as CodecElement | undefined
    return paragraph && Array.isArray(paragraph.children) ? paragraph.children : []
  }

  /** Tree to Markdown, with the four characters every React host preserves. */
  save(tree: CodecTree): string {
    const state = this.editor.parseEditorState(tree as unknown as SerializedEditorState)
    return state.read(() =>
      $exportMarkdownWith(this.editor, [...DEFAULT_PRESERVED_MARKDOWN_CHARS], CODEC_TRANSFORMERS),
    )
  }
}
