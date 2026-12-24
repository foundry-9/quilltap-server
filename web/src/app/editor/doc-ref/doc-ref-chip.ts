/**
 * The chip a `#` document reference draws.
 *
 * The node is a data node (`lib/editor/lexical/doc-reference.ts`), which
 * decorates with nothing; this listens for the node being made or changed and
 * draws the chip into the node's own `span.qt-doc-ref`.
 *
 * The chip does not ask whether its document is there, and a click does not
 * open it. An address that does not parse is marked missing. A click selects
 * the chip, as `useLexicalNodeSelection` does.
 */

import {
  $createNodeSelection,
  $getNodeByKey,
  $getSelection,
  $isNodeSelection,
  $setSelection,
  mergeRegister,
  type LexicalEditor,
  type NodeKey,
} from 'lexical'

import { parseQtapUri } from '@/lib/doc-edit/qtap-uri'
import { DocumentReferenceDataNode } from '@/lib/editor/lexical/doc-reference'

const SELECTED = 'qt-doc-ref-chip-selected'

function isMissing(uri: string): boolean {
  try {
    parseQtapUri(uri)
    return false
  } catch {
    return true
  }
}

/** The chip's element for a reference. */
function chipElement(document: Document, uri: string, displayName: string): HTMLElement {
  const missing = isMissing(uri)
  const chip = document.createElement('span')
  chip.className = missing ? 'qt-doc-ref-chip qt-doc-ref-chip-missing' : 'qt-doc-ref-chip'
  chip.title = missing ? `Missing document: ${displayName}` : displayName
  chip.setAttribute('data-doc-ref-uri', uri)

  const icon = document.createElement('span')
  icon.className = 'qt-icon qt-doc-ref-chip-icon'
  icon.setAttribute('data-icon', missing ? 'alert-triangle' : 'file')
  icon.setAttribute('aria-hidden', 'true')
  chip.appendChild(icon)

  const label = document.createElement('span')
  label.className = 'qt-doc-ref-chip-label'
  label.textContent = displayName
  chip.appendChild(label)

  if (missing) {
    const note = document.createElement('span')
    note.className = 'qt-doc-ref-chip-note'
    note.textContent = 'Missing document'
    chip.appendChild(note)
  }
  return chip
}

/** Draw every document reference's chip, and keep each chip's selected class in step. */
export function registerDocReferenceChips(editor: LexicalEditor): () => void {
  const drawn = new Set<NodeKey>()

  const markSelected = (): void => {
    editor.getEditorState().read(() => {
      const selection = $getSelection()
      for (const key of drawn) {
        const chip = editor.getElementByKey(key)?.firstElementChild
        if (!chip) continue
        const node = $getNodeByKey(key)
        chip.classList.toggle(SELECTED, node !== null && selection !== null && node.isSelected(selection))
      }
    })
  }

  /** `setSelected(true)` after `clearSelection()` of `useLexicalNodeSelection`. */
  const select = (key: NodeKey): void => {
    editor.update(() => {
      const node = $getNodeByKey(key)
      const current = $getSelection()
      if (!node || ($isNodeSelection(current) && current.has(key) && current.getNodes().length === 1)) return
      const selection = $createNodeSelection()
      selection.add(key)
      $setSelection(selection)
    })
  }

  return mergeRegister(
    editor.registerMutationListener(
      DocumentReferenceDataNode,
      (mutations) => {
        editor.getEditorState().read(() => {
          for (const [key, mutation] of mutations) {
            if (mutation === 'destroyed') {
              drawn.delete(key)
              continue
            }
            const host = editor.getElementByKey(key)
            const node = $getNodeByKey(key)
            if (!host || !(node instanceof DocumentReferenceDataNode)) continue
            const chip = chipElement(host.ownerDocument, node.getUri(), node.getDisplayName())
            chip.addEventListener('click', (event) => {
              event.preventDefault()
              select(key)
            })
            host.replaceChildren(chip)
            drawn.add(key)
          }
        })
        markSelected()
      },
      { skipInitialization: false },
    ),
    editor.registerUpdateListener(markSelected),
  )
}
