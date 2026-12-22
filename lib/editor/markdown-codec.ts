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

import { createEditor, type LexicalEditor, type SerializedEditorState } from 'lexical'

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

  /** Tree to Markdown, with the four characters every React host preserves. */
  save(tree: CodecTree): string {
    const state = this.editor.parseEditorState(tree as unknown as SerializedEditorState)
    return state.read(() =>
      $exportMarkdownWith(this.editor, [...DEFAULT_PRESERVED_MARKDOWN_CHARS], CODEC_TRANSFORMERS),
    )
  }
}
