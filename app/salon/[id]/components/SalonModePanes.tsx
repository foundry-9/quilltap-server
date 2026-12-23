'use client'

/**
 * SalonModePanes — routes the Salon's Document/Terminal panes either to the
 * legacy in-chat {@link SplitLayout} (when rendered on the old `/salon/[id]`
 * route) or to sibling workspace tabs (when rendered inside the tabbed
 * workspace).
 *
 * In the workspace branch the chat fills its own tab and each open document
 * gets its own child tab — its editor pane is **portaled** into that tab's DOM
 * host. The panes stay children of the Salon view's React tree (so their hooks
 * and the live editors are never remounted) while appearing in their own
 * (possibly other-pane) tabs. Opening a document spawns its child tab; closing
 * the document closes the tab; closing the tab closes the document. The Terminal
 * pane follows the same single-pane pattern. See
 * `docs/developer/features/complete/tabbed-workspace.md`.
 *
 * This view is not the view of its child tabs, so it names them itself
 * (`setTabTitle` with {@link entityTabTitle}) and renames them when the chat's
 * title or a document's title changes.
 *
 * The legacy branch is single-document: it shows the focused document only,
 * matching the previous behavior so the old route is unaffected.
 *
 * @module app/salon/[id]/components/SalonModePanes
 */

import { useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import SplitLayout from './SplitLayout'
import { useWorkspaceOptional } from '@/components/providers/workspace-provider'
import {
  useWorkspaceTabId,
  useWorkspacePortalRegistry,
  portalKey,
} from '@/components/workspace/workspace-tab-context'
import { useTabCloseGuard } from '@/components/workspace/useTabCloseGuard'
import { DialogPaneScopeForTab } from '@/components/workspace/pane-dialog-layer'
import { entityTabTitle } from '@/lib/workspace/tab-meta'
import { documentPaneFor, findTabByIdentity } from '@/lib/workspace/child-tabs'

/** One open document's editor pane, ready to portal into its tab. */
export interface DocumentPaneDescriptor {
  docId: string
  displayTitle: string
  content: ReactNode
}

export interface SalonModePanesProps {
  parentChatId: string
  chatTitle?: string | null
  /** Combined legacy mode (normal/split/focus) — only used by SplitLayout. */
  mode: 'normal' | 'split' | 'focus'
  dividerPosition: number
  onDividerPositionChange: (position: number) => void
  rightPaneVerticalSplit: number
  onRightPaneVerticalSplitChange: (position: number) => void
  chatContent: ReactNode
  /** One descriptor per open document (each gets its own tab + portal). */
  documentPanes: DocumentPaneDescriptor[]
  /** The focused document — the one the legacy single-pane route shows. */
  focusedDocId: string | null
  terminalContent: ReactNode | null
  /** Whether Terminal mode is currently showing a pane. */
  terminalActive: boolean
  /** Close a specific document (called when its child tab is closed). */
  onCloseDocument: (docId: string) => void
  /** Save every open document before the chat's own tab closes; the first one held open, or null. */
  onSettleDocuments: () => Promise<string | null>
  onCloseTerminal: () => void
}

// Moved to `lib/` (5.0 port, L8); re-exported for this module's callers.
export { documentPaneFor }

export function SalonModePanes(props: SalonModePanesProps) {
  const {
    parentChatId,
    chatTitle,
    mode,
    dividerPosition,
    onDividerPositionChange,
    rightPaneVerticalSplit,
    onRightPaneVerticalSplitChange,
    chatContent,
    documentPanes,
    focusedDocId,
    terminalContent,
    terminalActive,
    onCloseDocument,
    onSettleDocuments,
    onCloseTerminal,
  } = props

  // Hooks are called unconditionally; they return null outside the workspace.
  const ws = useWorkspaceOptional()
  const parentTabId = useWorkspaceTabId()
  const registry = useWorkspacePortalRegistry()
  const inWorkspace = Boolean(ws && parentTabId && registry)

  // docId -> tabId for the document child tabs this view opened.
  const docTabsRef = useRef<Map<string, string>>(new Map())
  const termTabRef = useRef<string | null>(null)

  // Closing the chat's own tab takes its documents down with it. One held open
  // (a refused save, a version yet to be chosen) holds the chat, and its tab
  // comes forward.
  useTabCloseGuard(async () => {
    const held = await onSettleDocuments()
    if (held === null) return true
    const displayTitle = documentPanes.find((p) => p.docId === held)?.displayTitle
    ws?.openTab('document', { chatId: parentChatId, chatDocumentId: held, displayTitle })
    return false
  })

  // Reconcile the Document child tabs with the open-document set.
  useEffect(() => {
    if (!inWorkspace || !ws || !parentTabId) return
    const tabs = ws.state.tabs
    const map = docTabsRef.current
    const openIds = new Set(documentPanes.map((p) => p.docId))

    // 1. A tracked tab that no longer exists → the user closed it → close the doc.
    for (const [docId, tabId] of [...map.entries()]) {
      if (!tabs[tabId]) {
        map.delete(docId)
        if (openIds.has(docId)) onCloseDocument(docId)
      }
    }

    // 2. Open a tab for any document that doesn't have a live one. A tab the
    //    workspace already holds (a restored layout, before this view tracked
    //    it) is adopted in place: opening it again would bring it to the front
    //    on every load. A document the user has just opened has no tab yet, so
    //    its new tab comes to the front as before, in the pane opposite the
    //    chat's — splitting an unsplit workspace — so the chat that opened it
    //    stays in view beside it. The user may move it afterwards.
    for (const pane of documentPanes) {
      const existingTabId = map.get(pane.docId)
      if (existingTabId && tabs[existingTabId]) continue
      const payload = { chatId: parentChatId, chatDocumentId: pane.docId, displayTitle: pane.displayTitle }
      const held = findTabByIdentity(tabs, 'document', payload)
      const tabId = held ?? ws.openTab('document', payload, { parentTabId, pane: documentPaneFor(ws.state, parentTabId) })
      map.set(pane.docId, tabId)
    }

    // 3. Close tabs for documents that are no longer open.
    for (const [docId, tabId] of [...map.entries()]) {
      if (!openIds.has(docId)) {
        if (tabs[tabId]) ws.closeTab(tabId)
        map.delete(docId)
      }
    }
  }, [inWorkspace, ws, parentTabId, parentChatId, documentPanes, onCloseDocument])

  // Reconcile the Terminal child tab with terminal-mode state.
  useEffect(() => {
    if (!inWorkspace || !ws || !parentTabId) return
    const tabs = ws.state.tabs
    if (terminalActive) {
      const existing = termTabRef.current ? tabs[termTabRef.current] : undefined
      if (!existing) {
        if (termTabRef.current) {
          termTabRef.current = null
          onCloseTerminal()
        } else {
          // Adopt a terminal tab the restored layout already holds, without
          // bringing it to the front; open (and focus) one otherwise.
          const payload = { chatId: parentChatId }
          termTabRef.current =
            findTabByIdentity(tabs, 'terminal', payload) ?? ws.openTab('terminal', payload, { parentTabId })
        }
      }
    } else if (termTabRef.current) {
      if (tabs[termTabRef.current]) ws.closeTab(termTabRef.current)
      termTabRef.current = null
    }
  }, [inWorkspace, ws, parentTabId, parentChatId, terminalActive, onCloseTerminal])

  // Name the child tabs after what they show, and follow a rename of the chat
  // or of a document. Runs after the reconcilers above, so a tab they just
  // opened is renamed in the same batch; the reducer ignores an unchanged
  // title or a tab that is gone.
  const setTabTitle = ws?.setTabTitle
  useEffect(() => {
    if (!inWorkspace || !setTabTitle) return
    for (const pane of documentPanes) {
      const tabId = docTabsRef.current.get(pane.docId)
      if (tabId) setTabTitle(tabId, entityTabTitle('document', pane.displayTitle))
    }
    const termTabId = termTabRef.current
    if (termTabId) setTabTitle(termTabId, entityTabTitle('terminal', chatTitle))
  }, [inWorkspace, setTabTitle, chatTitle, documentPanes, terminalActive])

  if (!inWorkspace || !registry) {
    // Legacy single-pane route: show the focused document only.
    const focusedPane =
      documentPanes.find((p) => p.docId === focusedDocId) ?? documentPanes[0] ?? null
    return (
      <SplitLayout
        mode={mode}
        dividerPosition={dividerPosition}
        onDividerPositionChange={onDividerPositionChange}
        rightPaneVerticalSplit={rightPaneVerticalSplit}
        onRightPaneVerticalSplitChange={onRightPaneVerticalSplitChange}
        chatContent={chatContent}
        documentContent={focusedPane?.content ?? null}
        terminalContent={terminalContent}
      />
    )
  }

  const termNode = registry.nodes[portalKey('terminal', parentChatId)] ?? null
  // A portalled pane's dialogs cover the pane its own tab is in, not the
  // Salon's, and show while that tab does (#645).
  const tabs = ws?.state.tabs ?? {}
  const termTabId = findTabByIdentity(tabs, 'terminal', { chatId: parentChatId })

  return (
    <div className="qt-doc-split-layout">
      <div className="qt-doc-chat-pane" style={{ flex: 1, minWidth: 0 }}>
        {chatContent}
      </div>
      {documentPanes.map((pane) => {
        const node = registry.nodes[portalKey('document', parentChatId, pane.docId)] ?? null
        const docTabId = findTabByIdentity(tabs, 'document', { chatId: parentChatId, chatDocumentId: pane.docId })
        return node
          ? createPortal(
              <DialogPaneScopeForTab tabId={docTabId}>
                <div className="qt-salon-portaled-pane">{pane.content}</div>
              </DialogPaneScopeForTab>,
              node,
              pane.docId
            )
          : null
      })}
      {terminalContent && termNode
        ? createPortal(
            <DialogPaneScopeForTab tabId={termTabId}>
              <div className="qt-salon-portaled-pane">{terminalContent}</div>
            </DialogPaneScopeForTab>,
            termNode
          )
        : null}
    </div>
  )
}
