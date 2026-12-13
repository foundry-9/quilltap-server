'use client'

/**
 * The pane dialog layer (#645): a dialog covers the workspace pane it was
 * opened from, under that pane's tab strip, and leaves the other pane, both
 * tab strips and the rail usable.
 *
 * - {@link PaneDialogHost}: one per pane, drawn by `WorkspaceHost` in the
 *   pane's content cell, above the pane's content (`qt-pane-dialog-host`). A
 *   dialog in that pane portals into it. It registers itself in the
 *   workspace's portal registry (`WorkspacePortalRegistryProvider`) under
 *   {@link dialogHostKey}.
 * - {@link WorkspaceDialogLayer}: inside the workspace providers, reads the
 *   hosts and the workspace's layout into one {@link DialogLayer} and
 *   publishes it to an outer {@link DialogLayerProvider}, so the dialogs the
 *   app layout mounts outside the workspace store (Help, Shortcuts, the item
 *   families' dialogs) can find a pane too.
 * - {@link DialogPaneProvider}: says which pane a subtree's dialogs belong to
 *   and whether that pane's tab is on screen. `TabView` gives every tab one;
 *   the Salon gives its portalled Document and Terminal panes their own tab's.
 * - {@link DialogOriginScope}: the same, for a window-level provider's dialog
 *   (New Chat), from where it was asked.
 * - {@link WindowDialogScope}: dialogs inside a window-wide surface (the
 *   Console) open window-wide too.
 * - {@link useDialogPlacement}: the one answer the shells read — where a
 *   dialog portals and whether it is shown.
 *
 * Outside the workspace (setup, unlock, a page with no host) there is no
 * layer, and a dialog portals to `document.body` as it always has.
 *
 * @module components/workspace/pane-dialog-layer
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { useWorkspaceOptional } from '@/components/providers/workspace-provider'
import {
  useWorkspacePortalRegistry,
  useWorkspaceTabVisible,
} from '@/components/workspace/workspace-tab-context'
import {
  DIALOG_HOST_ATTR,
  FOCUSED_HOST_ATTR,
  WORKSPACE_PANE_ATTR,
  paneOfFocus,
  windowLayerOpen,
  type DialogOrigin,
} from '@/components/ui/dialog-routing'
import { useNarrowLayout } from '@/hooks/useNarrowLayout'
import type { PaneId } from '@/lib/workspace/types'

// ---------------------------------------------------------------------------
// The layer: the hosts and what the dialogs need of the layout
// ---------------------------------------------------------------------------

/** What a dialog needs to know of the workspace to find its pane. */
export interface DialogLayer {
  /** Each drawn pane's dialog host. */
  hosts: Partial<Record<PaneId, HTMLElement>>
  /** The pane on screen when focus is nowhere in particular. */
  focusedPane: PaneId
  /** The pane a tab is in, or null when the tab is gone. */
  paneOfTab: (tabId: string) => PaneId | null
  /** Whether a tab's view is on screen (`isTabShown`). */
  tabShown: (tabId: string) => boolean
  /** Whether a pane is drawn (both are, unless narrow and split). */
  paneShown: (pane: PaneId) => boolean
}

const DialogLayerContext = createContext<DialogLayer | null>(null)
const DialogLayerPublishContext = createContext<((layer: DialogLayer | null) => void) | null>(null)

/** The dialog layer, or null outside the workspace (dialogs then use the body). */
export function useDialogLayer(): DialogLayer | null {
  return useContext(DialogLayerContext)
}

/** Which panes have a dialog drawn in their host now. */
export type PaneDialogsOpen = Partial<Record<PaneId, boolean>>

const PaneDialogsOpenContext = createContext<PaneDialogsOpen>({})
const PaneDialogsOpenSetterContext = createContext<((pane: PaneId, open: boolean) => void) | null>(null)

/**
 * Whether each pane has a dialog drawn over it (a modal, a confirmation, an
 * open slide-over). The page toolbar's bridge reads it: while the tab in
 * front has a dialog over its pane, that tab's toolbar actions are disabled.
 */
export function usePaneDialogsOpen(): PaneDialogsOpen {
  return useContext(PaneDialogsOpenContext)
}

/** The registry key of a pane's dialog host. */
export function dialogHostKey(pane: PaneId): string {
  return `dialog-host:${pane}`
}

/**
 * Holds the layer {@link WorkspaceDialogLayer} publishes, for the dialogs the
 * app layout mounts outside the workspace providers. Mounted once, above them.
 */
export function DialogLayerProvider({ children }: { children: ReactNode }) {
  const [layer, setLayer] = useState<DialogLayer | null>(null)
  return (
    <DialogLayerPublishContext.Provider value={setLayer}>
      <DialogLayerContext.Provider value={layer}>{children}</DialogLayerContext.Provider>
    </DialogLayerPublishContext.Provider>
  )
}

/**
 * Builds the layer from the workspace store and the registered hosts, gives
 * it to the workspace's own subtree and publishes it to an outer
 * {@link DialogLayerProvider}. With no host registered (no `WorkspaceHost`
 * mounted) there is no layer. The layer changes only when a pane's tabs, its
 * front tab, the focused pane, the narrow layout or a host does — not as the
 * divider is dragged.
 */
export function WorkspaceDialogLayer({ children }: { children: ReactNode }) {
  const ws = useWorkspaceOptional()
  const registry = useWorkspacePortalRegistry()
  const narrow = useNarrowLayout()
  const publish = useContext(DialogLayerPublishContext)

  const left = registry?.nodes[dialogHostKey('left')] ?? null
  const right = registry?.nodes[dialogHostKey('right')] ?? null
  const state = ws?.state ?? null
  const leftOrder = state ? state.panes.left.order.join('\n') : ''
  const rightOrder = state?.panes.right ? state.panes.right.order.join('\n') : null
  const leftActive = state?.panes.left.activeTabId ?? null
  const rightActive = state?.panes.right?.activeTabId ?? null
  const focused: PaneId = state?.focusedPane === 'right' && state.panes.right ? 'right' : 'left'
  const hasState = state !== null

  const layer = useMemo<DialogLayer | null>(() => {
    if (!hasState || (!left && !right)) return null
    const leftTabs = leftOrder ? leftOrder.split('\n') : []
    const rightTabs = rightOrder ? rightOrder.split('\n') : []
    const split = rightOrder !== null
    const paneOfTab = (tabId: string): PaneId | null =>
      leftTabs.includes(tabId) ? 'left' : rightTabs.includes(tabId) ? 'right' : null
    const paneShown = (pane: PaneId): boolean => {
      if (pane === 'right' && !split) return false
      return !narrow || !split || pane === focused
    }
    const tabShown = (tabId: string): boolean => {
      const pane = paneOfTab(tabId)
      if (!pane) return false
      const active = pane === 'left' ? leftActive : rightActive
      return active === tabId && paneShown(pane)
    }
    const hosts: Partial<Record<PaneId, HTMLElement>> = {}
    if (left) hosts.left = left
    if (right) hosts.right = right
    return { hosts, focusedPane: focused, paneOfTab, tabShown, paneShown }
  }, [hasState, left, right, leftOrder, rightOrder, leftActive, rightActive, focused, narrow])

  useEffect(() => {
    publish?.(layer)
  }, [publish, layer])
  useEffect(() => () => publish?.(null), [publish])

  // Which hosts hold a drawn dialog, as each host reports it.
  const [openPanes, setOpenPanes] = useState<PaneDialogsOpen>({})
  const setPaneOpen = useCallback((pane: PaneId, open: boolean) => {
    setOpenPanes((prev) => (Boolean(prev[pane]) === open ? prev : { ...prev, [pane]: open }))
  }, [])

  return (
    <DialogLayerContext.Provider value={layer}>
      <PaneDialogsOpenSetterContext.Provider value={setPaneOpen}>
        <PaneDialogsOpenContext.Provider value={openPanes}>{children}</PaneDialogsOpenContext.Provider>
      </PaneDialogsOpenSetterContext.Provider>
    </DialogLayerContext.Provider>
  )
}

/** What in a host counts as a dialog drawn over the pane. */
const DRAWN_DIALOG = '[data-qt-modal], .qt-slide-over-panel[data-open="true"]'

// ---------------------------------------------------------------------------
// The host
// ---------------------------------------------------------------------------

/**
 * A pane's dialog host: an empty layer over the pane's content cell (grid row
 * 2, under the tab strip), above everything in the pane's views — a sticky
 * toolbar included — and below nothing but the window-wide surfaces. It lets
 * every press through except on a dialog or its backdrop. Not drawn while its
 * pane is not (narrow, the other pane).
 */
export function PaneDialogHost({
  pane,
  column,
  drawn,
  focused,
  onPress,
}: {
  pane: PaneId
  column: number
  drawn: boolean
  focused: boolean
  /** A press inside one of the host's dialogs: the pane takes focus, as a press in its view does. */
  onPress: (pane: PaneId) => void
}) {
  const registry = useWorkspacePortalRegistry()
  const setNode = registry?.setNode
  const setPaneOpen = useContext(PaneDialogsOpenSetterContext)
  const key = dialogHostKey(pane)
  const onPressRef = useRef(onPress)
  useEffect(() => {
    onPressRef.current = onPress
  }, [onPress])

  // A dialog portalled here is a React child of whatever opened it, so the
  // pane's own onMouseDownCapture does not see a press in it; a native
  // listener does. Whether a dialog is drawn here is read from the host
  // itself, so a confirmation mounted in its own React root counts too.
  // Stable ref callback, so the registry is written once.
  const attachedRef = useRef<{ el: HTMLElement; press: () => void; watcher: MutationObserver | null } | null>(null)
  const mountRef = useCallback(
    (el: HTMLElement | null) => {
      const previous = attachedRef.current
      if (previous) {
        previous.el.removeEventListener('mousedown', previous.press, true)
        previous.watcher?.disconnect()
        setPaneOpen?.(pane, false)
      }
      attachedRef.current = null
      if (el) {
        const press = () => onPressRef.current(pane)
        el.addEventListener('mousedown', press, true)
        let watcher: MutationObserver | null = null
        if (setPaneOpen && typeof MutationObserver !== 'undefined') {
          const report = () => setPaneOpen(pane, el.querySelector(DRAWN_DIALOG) !== null)
          watcher = new MutationObserver(report)
          watcher.observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-open'] })
          report()
        }
        attachedRef.current = { el, press, watcher }
      }
      setNode?.(key, el)
    },
    [setNode, setPaneOpen, key, pane],
  )

  return (
    <div
      ref={mountRef}
      className="qt-pane-dialog-host"
      {...{ [DIALOG_HOST_ATTR]: '', [WORKSPACE_PANE_ATTR]: pane }}
      {...(focused ? { [FOCUSED_HOST_ATTR]: '' } : {})}
      style={{ gridColumn: column, gridRow: 2, display: drawn ? undefined : 'none' }}
    />
  )
}

// ---------------------------------------------------------------------------
// Which pane a dialog belongs to
// ---------------------------------------------------------------------------

/** The pane a subtree's dialogs open in, and whether it (or the tab they belong to) is on screen. */
export interface DialogPaneScope {
  pane: PaneId
  shown: boolean
}

const DialogPaneContext = createContext<DialogPaneScope | null>(null)

/** Gives a subtree's dialogs their pane: a tab's view, or a pane portalled into a tab. */
export function DialogPaneProvider({
  pane,
  shown,
  children,
}: {
  pane: PaneId
  shown: boolean
  children: ReactNode
}) {
  const value = useMemo<DialogPaneScope>(() => ({ pane, shown }), [pane, shown])
  return <DialogPaneContext.Provider value={value}>{children}</DialogPaneContext.Provider>
}

/**
 * The pane and visibility a dialog asked for from `origin` resolves to now. A
 * dialog bound to a tab follows the tab and shows while it does; one bound to
 * a pane shows while the pane does. When the tab is gone, the pane decides;
 * when the pane is gone too (the split closed), the focused pane does, for
 * where it is drawn and for whether it is.
 */
function resolveOrigin(layer: DialogLayer, origin: DialogOrigin): DialogPaneScope {
  const tabPane = origin.tabId ? layer.paneOfTab(origin.tabId) : null
  if (tabPane && origin.tabId) {
    return { pane: tabPane, shown: layer.tabShown(origin.tabId) }
  }
  const pane = origin.pane && layer.hosts[origin.pane] ? origin.pane : layer.focusedPane
  return { pane, shown: layer.paneShown(pane) }
}

/**
 * Where a dialog with no tab is being asked for, now: the pane of the focused
 * element when it is in the workspace, else the focused pane. Bound to the
 * pane, not a tab, so switching that pane's tab never hides it (and opening it
 * again always shows it). Read it at the moment of asking and keep it while
 * the dialog is open.
 */
function captureOrigin(layer: DialogLayer | null): DialogOrigin | null {
  if (!layer) return null
  return { tabId: null, pane: paneOfFocus() ?? layer.focusedPane }
}

/**
 * For a window-level provider: returns a function that reads where a dialog
 * is being asked for — the given tab, else the focused element's pane, else
 * the focused pane. Call it on every opening.
 */
export function useCaptureDialogOrigin(): (tabId?: string | null) => DialogOrigin | null {
  const layer = useDialogLayer()
  const layerRef = useRef(layer)
  useEffect(() => {
    layerRef.current = layer
  }, [layer])
  return useCallback((tabId?: string | null) => {
    const current = layerRef.current
    if (!current) return null
    if (tabId) return { tabId, pane: current.paneOfTab(tabId) ?? current.focusedPane }
    return captureOrigin(current)
  }, [])
}

/** A window-level provider's dialog, placed in the pane it was asked from. */
export function DialogOriginScope({ origin, children }: { origin: DialogOrigin | null; children: ReactNode }) {
  const layer = useDialogLayer()
  if (!layer || !origin) return <>{children}</>
  const scope = resolveOrigin(layer, origin)
  return (
    <DialogPaneProvider pane={scope.pane} shown={scope.shown}>
      {children}
    </DialogPaneProvider>
  )
}

/** A pane portalled into another tab (the Salon's Document and Terminal panes): its dialogs follow that tab. */
export function DialogPaneScopeForTab({ tabId, children }: { tabId: string | null; children: ReactNode }) {
  const layer = useDialogLayer()
  const pane = layer && tabId ? layer.paneOfTab(tabId) : null
  if (!layer || !tabId || !pane) return <>{children}</>
  return (
    <DialogPaneProvider pane={pane} shown={layer.tabShown(tabId)}>
      {children}
    </DialogPaneProvider>
  )
}

const WindowScopeContext = createContext(false)

/**
 * Dialogs opened inside a window-wide surface (the Console's floating window,
 * an image viewer) open window-wide, on the body, so they paint above it.
 */
export function WindowDialogScope({ children }: { children: ReactNode }) {
  return <WindowScopeContext.Provider value>{children}</WindowScopeContext.Provider>
}

/**
 * The container an imperatively mounted dialog renders into (`lib/alert.tsx`):
 * a pane's host, or null for the body. Set around its own React root.
 */
export const DialogTargetContext = createContext<{ container: HTMLElement | null } | null>(null)

// ---------------------------------------------------------------------------
// The shells' one question
// ---------------------------------------------------------------------------

export interface DialogPlacement {
  /** Whether the dialog is drawn: open, and its pane (or tab) on screen. */
  shown: boolean
  /** Where it portals: a pane's host, or `document.body`; null before there is a document. */
  container: HTMLElement | null
}

interface Pin {
  open: boolean
  window: boolean
  origin: DialogOrigin | null
}

/**
 * Where a dialog portals and whether it is drawn — the one door for the
 * shells (`BaseModal`, `SlideOverPanel`). In order:
 * 1. an imperatively mounted dialog renders where it was told;
 * 2. inside a window-wide surface, with no workspace, or opened while a
 *    window-wide surface is up: the body, shown while open (and while its
 *    workspace tab is, as before);
 * 3. in a pane scope (a tab's view, a portalled pane, a provider's origin):
 *    that pane's host, shown while the scope is;
 * 4. otherwise (the rail, the page toolbar, a dialog the app layout mounts):
 *    the pane it was asked from, read when it opens (or, opened before the
 *    workspace's hosts were there, when they arrive) and kept while it is
 *    open; shown while that pane is.
 * A pane that is gone falls back to the focused pane; with no host at all, the body.
 */
export function useDialogPlacement(isOpen: boolean): DialogPlacement {
  const target = useContext(DialogTargetContext)
  const windowScope = useContext(WindowScopeContext)
  const layer = useDialogLayer()
  const scope = useContext(DialogPaneContext)
  const tabVisible = useWorkspaceTabVisible()

  // What is read at the moment of opening is kept while open. Adjusted during
  // render, as useDialogFocus reads its opener, so it is read before an
  // autoFocus field inside the dialog moves focus.
  const [pin, setPin] = useState<Pin>({ open: false, window: false, origin: null })
  if (pin.open !== isOpen) {
    if (isOpen) {
      setPin({
        open: true,
        window: layer !== null && windowLayerOpen(),
        origin: scope ? null : captureOrigin(layer),
      })
    } else {
      // Closed, a parked slide-over stays where it was.
      setPin({ ...pin, open: false })
    }
  } else if (isOpen && !pin.window && pin.origin === null && !scope && layer !== null) {
    // Opened before the panes' hosts registered: read its pane now.
    setPin({ ...pin, origin: captureOrigin(layer) })
  }

  const body = typeof document === 'undefined' ? null : document.body

  if (target) {
    return { shown: isOpen, container: target.container ?? body }
  }
  if (windowScope || !layer || pin.window) {
    return { shown: isOpen && tabVisible, container: body }
  }

  // A slide-over parked before its first opening waits in the left pane, so
  // it is not moved (and remounted) each time focus changes pane.
  const placed: DialogPaneScope = scope
    ?? (pin.origin ? resolveOrigin(layer, pin.origin) : { pane: 'left', shown: false })
  const host = layer.hosts[placed.pane] ?? layer.hosts[layer.focusedPane] ?? layer.hosts.left ?? null
  return {
    shown: isOpen && placed.shown,
    container: host ?? body,
  }
}
