'use client'

/**
 * DocumentReferenceNode — the chip a `#` document reference becomes.
 *
 * An inline decorator: it is one unit to the caret (Backspace beside it removes
 * the whole chip; the arrow keys step onto it and select it), it is never
 * edited in place, and it serialises to Markdown as
 * `#[path as shown](qtap://Store/path)` — the form
 * `lib/chat/parse-doc-references.ts` owns and the Salon turn reads on send.
 *
 * The chip asks the app's `qtap://` link service whether its document is still
 * there, the same service a link in a message asks. A document that resolves
 * opens on a click (in Document Mode, inside a Salon chat); one that does not is
 * marked "Missing document" and does nothing. Outside that service — a unit
 * test, an editor mounted without the app shell — the chip is plain and inert.
 *
 * `mountPointId` and `path` are what the menu knew when the chip was made. They
 * do not survive a trip through Markdown (the address is the reference); a chip
 * read back from text carries them empty.
 *
 * @module components/chat/lexical/nodes/DocumentReferenceNode
 */

import { useEffect, useMemo, useState } from 'react'
import type { JSX } from 'react'
import {
  $applyNodeReplacement,
  DecoratorNode,
  type EditorConfig,
  type LexicalNode,
  type NodeKey,
  type SerializedLexicalNode,
  type SerializedPartial,
  type Spread,
} from 'lexical'
import { useLexicalNodeSelection } from '@lexical/react/useLexicalNodeSelection'

import { Icon } from '@/components/ui/icon'
import { useQtapLink, type QtapTargetResolution } from '@/components/qtap/QtapLinkContext'
import { useWorkspaceTabId } from '@/components/workspace/workspace-tab-context'
import { parseQtapUri, type QtapUriParts } from '@/lib/doc-edit/qtap-uri'
import { formatDocReference, normalizeDocReferenceDisplay } from '@/lib/chat/parse-doc-references'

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

export class DocumentReferenceNode extends DecoratorNode<JSX.Element> {
  __mountPointId: string
  __path: string
  __uri: string
  __displayName: string

  static getType(): string {
    return 'doc-ref'
  }

  static clone(node: DocumentReferenceNode): DocumentReferenceNode {
    return new DocumentReferenceNode(
      {
        mountPointId: node.__mountPointId,
        path: node.__path,
        uri: node.__uri,
        displayName: node.__displayName,
      },
      node.__key,
    )
  }

  static importJSON(serialized: SerializedPartial<SerializedDocumentReferenceNode>): DocumentReferenceNode {
    // Parsing tolerates a missing property: a chip with no address is inert
    // and shows as missing, rather than failing the whole editor state.
    return $createDocumentReferenceNode({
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

  decorate(): JSX.Element {
    return <DocumentReferenceChip nodeKey={this.__key} uri={this.__uri} displayName={this.__displayName} />
  }
}

export function $createDocumentReferenceNode(payload: DocumentReferencePayload): DocumentReferenceNode {
  return $applyNodeReplacement(
    new DocumentReferenceNode({
      ...payload,
      displayName: normalizeDocReferenceDisplay(payload.displayName, payload.uri),
    }),
  )
}

export function $isDocumentReferenceNode(node: LexicalNode | null | undefined): node is DocumentReferenceNode {
  return node instanceof DocumentReferenceNode
}

interface DocumentReferenceChipProps {
  nodeKey: NodeKey
  uri: string
  displayName: string
}

/** What the chip knows about its document: nothing yet, there, or gone. */
type ChipTarget = { uri: string; resolution: QtapTargetResolution } | null

function DocumentReferenceChip({ nodeKey, uri, displayName }: Readonly<DocumentReferenceChipProps>): JSX.Element {
  const links = useQtapLink()
  // The tab the editor is in decides which chat (if any) the document opens in.
  const tabId = useWorkspaceTabId()
  const [isSelected, setSelected, clearSelection] = useLexicalNodeSelection(nodeKey)
  const [target, setTarget] = useState<ChipTarget>(null)

  const parts = useMemo<QtapUriParts | null>(() => {
    try {
      return parseQtapUri(uri)
    } catch {
      return null
    }
  }, [uri])

  useEffect(() => {
    if (!parts || !links) return
    let cancelled = false
    links
      .resolve(parts, { tabId })
      .then((resolution) => {
        if (!cancelled) setTarget({ uri, resolution })
      })
      .catch(() => {
        if (!cancelled) setTarget({ uri, resolution: { exists: false, kind: 'other' } })
      })
    return () => {
      cancelled = true
    }
  }, [parts, links, uri, tabId])

  const resolution = target && target.uri === uri ? target.resolution : null
  // An address that will not parse names nothing; otherwise "missing" waits for
  // the link service's answer rather than flashing on every chip while it loads.
  const missing = parts === null || resolution?.exists === false
  const openable = parts !== null && links !== null && resolution?.exists === true

  const className = [
    'qt-doc-ref-chip',
    missing ? 'qt-doc-ref-chip-missing' : '',
    isSelected ? 'qt-doc-ref-chip-selected' : '',
  ]
    .filter(Boolean)
    .join(' ')

  const title = missing
    ? `Missing document: ${displayName}`
    : openable
      ? resolution.kind === 'image'
        ? `Open ${displayName} in the image viewer`
        : `Open ${displayName}`
      : displayName

  return (
    <span
      className={className}
      title={title}
      data-doc-ref-uri={uri}
      // A pointer affordance on an editor node: the keyboard reaches the chip
      // through the editor's own selection (arrow keys select it, Backspace or
      // Delete removes it), so it is not a tab stop of its own.
      onClick={(event) => {
        event.preventDefault()
        if (!isSelected) {
          clearSelection()
          setSelected(true)
        }
        if (openable && parts && links && resolution) links.open(parts, resolution, uri, { tabId })
      }}
    >
      <Icon name={missing ? 'alert-triangle' : 'file'} className="qt-doc-ref-chip-icon" />
      <span className="qt-doc-ref-chip-label">{displayName}</span>
      {missing && <span className="qt-doc-ref-chip-note">Missing document</span>}
    </span>
  )
}
