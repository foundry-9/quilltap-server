/**
 * The library nodes every Quilltap rich-text editor registers. One list, so a
 * node added for one editor is never missing from another (Markdown written in
 * one must parse in all).
 *
 * The `#` document reference is the eleventh node. It is added by each holder
 * of this list, because React's editor draws it and the Markdown codec does
 * not: `COMPOSER_NODES` (`components/chat/lexical/nodes.ts`) adds the chip,
 * and `CODEC_NODES` here adds the data node.
 *
 * @module lib/editor/lexical/nodes
 */

import type { Klass, LexicalNode } from 'lexical'
import { HeadingNode, QuoteNode } from '@lexical/rich-text'
import { ListNode, ListItemNode } from '@lexical/list'
import { LinkNode } from '@lexical/link'
import { CodeNode, CodeHighlightNode } from '@lexical/code'
import { TableNode, TableCellNode, TableRowNode } from '@lexical/table'

import { DocumentReferenceDataNode } from './doc-reference'

export const RICH_TEXT_NODES: ReadonlyArray<Klass<LexicalNode>> = [
  HeadingNode,
  QuoteNode,
  ListNode,
  ListItemNode,
  LinkNode,
  CodeNode,
  CodeHighlightNode,
  TableNode,
  TableCellNode,
  TableRowNode,
]

/** The node set of the view-less editor the Markdown codec converts in. */
export const CODEC_NODES: ReadonlyArray<Klass<LexicalNode>> = [...RICH_TEXT_NODES, DocumentReferenceDataNode]
