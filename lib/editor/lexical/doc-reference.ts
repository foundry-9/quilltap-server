/**
 * The `#` document reference as data, and its Markdown transformer.
 *
 * `#[path as shown](qtap://Store/path)` ⇄ a `doc-ref` node. The form itself
 * (the pattern, the two escapes in the bracketed text, the rule that the
 * address travels verbatim) belongs to `lib/chat/parse-doc-references.ts`,
 * which the Salon turn also reads on send; this file adapts it to Lexical.
 *
 * Two editors hold the node. The app draws it as a chip
 * (`web/src/app/editor/doc-ref/doc-ref-chip.ts`). The Markdown codec
 * (`lib/editor/markdown-codec.ts`) has no view, and registers {@link
 * DocumentReferenceDataNode} itself. Both carry the same four fields and the
 * same JSON, and each binds the one transformer ({@link
 * createDocReferenceTransformer}) to its own class.
 *
 * @module lib/editor/lexical/doc-reference
 */

import type { TextMatchTransformer } from '@lexical/markdown'
import {
  $applyNodeReplacement,
  DecoratorNode,
  type EditorConfig,
  type Klass,
  type LexicalNode,
  type NodeKey,
  type SerializedLexicalNode,
  type SerializedPartial,
  type Spread,
} from 'lexical'

import {
  DOC_REFERENCE_PATTERN_SOURCE,
  formatDocReference,
  normalizeDocReferenceDisplay,
  unescapeDocReferenceDisplay,
} from '@/lib/chat/parse-doc-references'

import { ANY_ESCAPE_PLACEHOLDER, escapePlaceholder, placeholdersToEscapes } from './markdown-escapes'

export interface DocumentReferencePayload {
  /** The store the document was in when the chip was made; '' when read back from Markdown. */
  mountPointId: string
  /** The document's path in that store; '' when read back from Markdown. */
  path: string
  /** The `qtap://` address — the reference itself. */
  uri: string
  /** The path as the operator saw it. */
  displayName: string
}

export type SerializedDocumentReferenceNode = Spread<
  DocumentReferencePayload & { type: 'doc-ref'; version: 1 },
  SerializedLexicalNode
>

/**
 * The reference's data and its Markdown form, with nothing drawn. `T` is what
 * a view decorates the node with; the codec, which has no view, uses `null`.
 */
export class DocumentReferenceDataNode<T = null> extends DecoratorNode<T> {
  __mountPointId: string
  __path: string
  __uri: string
  __displayName: string

  static getType(): string {
    return 'doc-ref'
  }

  static clone(node: DocumentReferenceDataNode<unknown>): DocumentReferenceDataNode<unknown> {
    return new DocumentReferenceDataNode(
      {
        mountPointId: node.__mountPointId,
        path: node.__path,
        uri: node.__uri,
        displayName: node.__displayName,
      },
      node.__key,
    )
  }

  static importJSON(serialized: SerializedPartial<SerializedDocumentReferenceNode>): DocumentReferenceDataNode<unknown> {
    // Parsing tolerates a missing property: a chip with no address is inert
    // and shows as missing, rather than failing the whole editor state.
    return $createDocumentReferenceDataNode({
      mountPointId: serialized.mountPointId ?? '',
      path: serialized.path ?? '',
      uri: serialized.uri ?? '',
      displayName: serialized.displayName ?? '',
    })
  }

  constructor(payload: DocumentReferencePayload, key?: NodeKey) {
    super(key)
    this.__mountPointId = payload.mountPointId
    this.__path = payload.path
    this.__uri = payload.uri
    this.__displayName = payload.displayName
  }

  exportJSON(): SerializedDocumentReferenceNode {
    return {
      ...super.exportJSON(),
      type: 'doc-ref',
      version: 1,
      mountPointId: this.__mountPointId,
      path: this.__path,
      uri: this.__uri,
      displayName: this.__displayName,
    }
  }

  getUri(): string {
    return this.getLatest().__uri
  }

  getDisplayName(): string {
    return this.getLatest().__displayName
  }

  getMountPointId(): string {
    return this.getLatest().__mountPointId
  }

  getPath(): string {
    return this.getLatest().__path
  }

  /** The Markdown form — what a copy, a draft and a sent message all carry. */
  getTextContent(): string {
    const latest = this.getLatest()
    return formatDocReference({ uri: latest.__uri, displayName: latest.__displayName })
  }

  createDOM(_config: EditorConfig): HTMLElement {
    const span = document.createElement('span')
    span.className = 'qt-doc-ref'
    return span
  }

  updateDOM(): false {
    return false
  }

  isInline(): true {
    return true
  }

  isKeyboardSelectable(): boolean {
    return true
  }

  decorate(): T {
    return null as T
  }
}

/** The payload a node is made with: the name normalised against the address. */
export function normalizedDocReferencePayload(payload: DocumentReferencePayload): DocumentReferencePayload {
  return {
    ...payload,
    displayName: normalizeDocReferenceDisplay(payload.displayName, payload.uri),
  }
}

export function $createDocumentReferenceDataNode(payload: DocumentReferencePayload): DocumentReferenceDataNode {
  return $applyNodeReplacement(new DocumentReferenceDataNode(normalizedDocReferencePayload(payload)))
}

export function $isDocumentReferenceDataNode(
  node: LexicalNode | null | undefined,
): node is DocumentReferenceDataNode<unknown> {
  return node instanceof DocumentReferenceDataNode
}

/**
 * The form as an import meets it: the two escapes the bracketed text may hold
 * are placeholders by then, and any other escape still rules a reference out.
 */
const IMPORT_PATTERN_SOURCE = DOC_REFERENCE_PATTERN_SOURCE.replace(
  String.raw`[^\]\\\n]`,
  (character) =>
    `${escapePlaceholder(']')}|${escapePlaceholder('\\')}|(?!${ANY_ESCAPE_PLACEHOLDER})${character}`,
)

/**
 * The Markdown transformer for `#` document references, bound to the class an
 * editor registered and to the function that makes one.
 *
 * It must sit BEFORE `LINK` in the transformer list. Both match the same span
 * (`LINK` from the `[`, one character in), and Lexical keeps the first
 * transformer unless a later one starts strictly earlier — so behind `LINK`,
 * a reference would import as a `#` and a link.
 */
export function createDocReferenceTransformer(
  nodeClass: Klass<LexicalNode>,
  $create: (payload: DocumentReferencePayload) => LexicalNode,
): TextMatchTransformer {
  return {
    dependencies: [nodeClass],
    type: 'text-match',

    export: (node) => {
      if (!$isDocumentReferenceDataNode(node)) return null
      return formatDocReference({ uri: node.getUri(), displayName: node.getDisplayName() })
    },

    importRegExp: new RegExp(IMPORT_PATTERN_SOURCE),
    // Typed out by hand (or pasted a character at a time), the closing `)`
    // turns the text into a chip.
    regExp: new RegExp(`${DOC_REFERENCE_PATTERN_SOURCE}$`),
    trigger: ')',

    replace: (textNode, match) => {
      const reference = $create({
        // Markdown carries the address and the name; the store id and path are
        // only known to a chip made from the menu.
        mountPointId: '',
        path: '',
        uri: placeholdersToEscapes(match[2]),
        displayName: unescapeDocReferenceDisplay(placeholdersToEscapes(match[1])),
      })
      textNode.replace(reference)
    },
  }
}

/** The transformer for the view-less node: what the Markdown codec uses. */
export const DOC_REFERENCE_DATA_TRANSFORMER: TextMatchTransformer = createDocReferenceTransformer(
  DocumentReferenceDataNode,
  $createDocumentReferenceDataNode,
)
