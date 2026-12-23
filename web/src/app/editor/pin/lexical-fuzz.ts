/**
 * The random differential test's hands: a `FuzzAction` performed on a mounted
 * Lexical editor. The same code drives React's mount and the mount
 * `qt-rich-editor` makes (`__tests__/unit/editor-pin/fuzz/`), so whatever
 * jsdom lacks, it lacks on both sides alike.
 *
 * A place in the document is a text block counted from the start and an
 * offset in it (`fuzz-model.ts`). In Lexical that is a point in a text node
 * where one touches the place, else a point on the element. A caret is put at
 * the end of the text before it, as a browser leaves it; a selection's ends
 * are put inside the text it selects (its start at the beginning of the node
 * after, its end at the end of the node before), as a double click or a drag
 * over a word leaves them.
 *
 * Deleted at cutover (C3) with the recorders.
 */

import { $isLinkNode } from '@lexical/link'
import { $isTableCellNode, $isTableNode } from '@lexical/table'
import {
  $createRangeSelection,
  $getRoot,
  $getSelection,
  $isElementNode,
  $isRangeSelection,
  $isTextNode,
  $setSelection,
  CUT_COMMAND,
  REDO_COMMAND,
  type ElementNode,
  type LexicalEditor,
  type LexicalNode,
  type PointType,
} from 'lexical'

import { LEAF, resolveSelect, selectedText, type BlockShape, type FuzzAction, type Place, type PlacedSelection } from './fuzz-model'
import { $takeFormatFromText, perform, step, type Settle } from './lexical-driver'

interface Leaf {
  node: LexicalNode
  size: number
  from: number
}

interface Located {
  shape: BlockShape
  element: ElementNode
  leaves: Leaf[]
}

function isBlock(node: LexicalNode): node is ElementNode {
  return $isElementNode(node) && !node.isInline()
}

/** The elements that hold text and no other block, in document order. */
function $textBlocks(node: ElementNode, into: ElementNode[] = []): ElementNode[] {
  const children = node.getChildren()
  if (children.some(isBlock)) {
    for (const child of children) if (isBlock(child)) $textBlocks(child, into)
  } else if (node !== $getRoot()) {
    into.push(node)
  }
  return into
}

function $located(): Located[] {
  const tables: string[] = []
  return $textBlocks($getRoot()).map((element) => {
    const leaves: Leaf[] = []
    const links: Array<readonly [number, number]> = []
    const formats: Array<readonly [number, number]> = []
    let text = ''
    let at = 0
    const extend = (runs: Array<readonly [number, number]>, from: number, to: number): void => {
      const last = runs[runs.length - 1]
      if (last && last[1] === from) runs[runs.length - 1] = [last[0], to]
      else runs.push([from, to])
    }
    const walk = (parent: ElementNode, inLink: boolean): void => {
      for (const child of parent.getChildren()) {
        if ($isElementNode(child)) {
          walk(child, inLink || $isLinkNode(child))
          continue
        }
        const isText = $isTextNode(child)
        const size = isText ? child.getTextContentSize() : 1
        // A tab and a line break each count as one character of the block's text.
        text += isText ? child.getTextContent().replace(/\n/g, LEAF) : LEAF
        if (inLink) extend(links, at, at + size)
        if (isText && child.getFormat() !== 0) extend(formats, at, at + size)
        leaves.push({ node: child, size, from: at })
        at += size
      }
    }
    walk(element, false)
    let table = -1
    for (let up: LexicalNode | null = element; up; up = up.getParent()) {
      if ($isTableCellNode(up)) continue
      if ($isTableNode(up)) {
        if (!tables.includes(up.getKey())) tables.push(up.getKey())
        table = tables.indexOf(up.getKey())
      }
    }
    return {
      shape: { size: at, text, table, links, formats },
      element,
      leaves,
    }
  })
}

function $setPoint(point: PointType, block: Located, offset: number, prefer: 'before' | 'after'): void {
  const { leaves, element } = block
  const before = leaves.find((leaf) => $isTextNode(leaf.node) && offset > leaf.from && offset <= leaf.from + leaf.size)
  const after = leaves.find((leaf) => $isTextNode(leaf.node) && leaf.from === offset && leaf.size > 0)
  const [first, second] = prefer === 'before' ? [before, after] : [after, before]
  const leaf = first ?? second
  if (leaf) return point.set(leaf.node.getKey(), offset - leaf.from, 'text')
  // Between two leaves that are not text, or in an empty block: a point on the element.
  const next = leaves.find((leaf) => leaf.from >= offset)
  if (!next) {
    const last = leaves[leaves.length - 1]
    const holder = last ? last.node.getParentOrThrow() : element
    return point.set(holder.getKey(), holder.getChildrenSize(), 'element')
  }
  point.set(next.node.getParentOrThrow().getKey(), next.node.getIndexWithinParent(), 'element')
}

function $place(point: PointType, blocks: Located[]): Place {
  const node = point.getNode()
  for (let block = 0; block < blocks.length; block++) {
    const { leaves, element, shape } = blocks[block]
    if (point.type === 'text') {
      const leaf = leaves.find((candidate) => candidate.node.getKey() === node.getKey())
      if (leaf) return { block, offset: leaf.from + point.offset }
      continue
    }
    if (node.getKey() !== element.getKey() && !leaves.some((leaf) => leaf.node.getParent()?.getKey() === node.getKey())) {
      continue
    }
    // A point on the block or on a link inside it: before its child at that index.
    const child = $isElementNode(node) ? node.getChildAtIndex(point.offset) : null
    if (!child) {
      if (node.getKey() === element.getKey()) return { block, offset: shape.size }
      const last = [...leaves].reverse().find((leaf) => leaf.node.getParent()?.getKey() === node.getKey())
      return { block, offset: last ? last.from + last.size : shape.size }
    }
    const first = leaves.find((leaf) => leaf.node.getKey() === child.getKey() || leaf.node.getParents().some((up) => up.getKey() === child.getKey()))
    return { block, offset: first ? first.from : shape.size }
  }
  return { block: 0, offset: 0 }
}

/** The document's text blocks and the selection, as `fuzz-model.ts` describes them. */
export function shapesAndSelection(editor: LexicalEditor): {
  shapes: BlockShape[]
  selection: PlacedSelection | null
} {
  let out: { shapes: BlockShape[]; selection: PlacedSelection | null } = {
    shapes: [],
    selection: null,
  }
  editor.getEditorState().read(() => {
    const blocks = $located()
    const selection = $getSelection()
    out = {
      shapes: blocks.map((block) => block.shape),
      selection: $isRangeSelection(selection)
        ? {
            anchor: $place(selection.anchor, blocks),
            focus: $place(selection.focus, blocks),
          }
        : null,
    }
  })
  return out
}

function cutEvent(): ClipboardEvent {
  const Klass = (globalThis as unknown as { ClipboardEvent: typeof Event }).ClipboardEvent
  const event = new Klass('cut', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', {
    value: {
      types: [],
      files: [],
      clearData: () => {},
      setData: () => {},
      getData: () => '',
    },
  })
  return event as ClipboardEvent
}

/** Perform `action` on a mounted editor. Returns why it could not be, or null when it was performed. */
export async function performFuzz(editor: LexicalEditor, action: FuzzAction, settle: Settle): Promise<string | null> {
  if ('select' in action) {
    await step(editor, () => {
      const blocks = $located()
      const { anchor, focus } = resolveSelect(
        blocks.map((block) => block.shape),
        action.select,
      )
      const selection = $createRangeSelection()
      const collapsed = anchor.block === focus.block && anchor.offset === focus.offset
      const forward = anchor.block < focus.block || (anchor.block === focus.block && anchor.offset < focus.offset)
      $setPoint(selection.anchor, blocks[anchor.block], anchor.offset, collapsed || !forward ? 'before' : 'after')
      $setPoint(selection.focus, blocks[focus.block], focus.offset, collapsed || forward ? 'before' : 'after')
      $setSelection(selection)
      $takeFormatFromText(selection)
    }, settle)
    return null
  }
  const { shapes, selection } = shapesAndSelection(editor)
  if (!selection) return 'no selection'
  if ('echo' in action) {
    await perform(editor, { type: `${selectedText(shapes, selection) ?? ''}ox` }, settle)
  } else if ('cut' in action) {
    await settle(async () => {
      editor.dispatchCommand(CUT_COMMAND, cutEvent())
      // The cut copies first and removes the text when the copy has settled.
      for (let turn = 0; turn < 5; turn++) await Promise.resolve()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    await settle(async () => {
      editor.update(() => {}, { discrete: true })
    })
  } else if ('redo' in action) {
    await settle(async () => {
      editor.dispatchCommand(REDO_COMMAND, undefined)
      await Promise.resolve()
    })
  } else {
    await perform(editor, action, settle)
  }
  return null
}
