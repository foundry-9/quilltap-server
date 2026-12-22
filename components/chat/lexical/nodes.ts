/**
 * The node set every Quilltap rich-text editor registers: the chat composer
 * and the Markdown editor. One list, so a node added for one is never missing
 * from the other (Markdown written in one must parse in both).
 *
 * @module components/chat/lexical/nodes
 */

import type { Klass, LexicalNode } from 'lexical'
import { RICH_TEXT_NODES } from '@/lib/editor/lexical/nodes'
import { DocumentReferenceNode } from './nodes/DocumentReferenceNode'

export const COMPOSER_NODES: ReadonlyArray<Klass<LexicalNode>> = [...RICH_TEXT_NODES, DocumentReferenceNode]
