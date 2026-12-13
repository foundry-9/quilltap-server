'use client'

/**
 * WorkspaceHost — the two-pane tab host.
 *
 * Renders **every open tab's view at once** as a flat list of siblings in one
 * CSS grid; each view is positioned into its pane via `grid-column` and hidden
 * (not unmounted) when it is not its pane's active tab. Because no view ever
 * changes its React parent — moving a tab between panes only changes a CSS
 * column — the keep-alive constraint holds and a streaming Salon survives every
 * tab switch and the split. See `docs/developer/features/complete/tabbed-workspace.md`.
 *
 * On a narrow viewport (`useNarrowLayout`) a split shows one pane at a time:
 * the grid is one column holding the focused pane's chrome and tabs, the other
 * pane's are hidden (`display: none`, still mounted), and the focused strip
 * ends with the pane switch. The saved layout is untouched, so widening the
 * window restores the split as it was. `isTabShown` says which views are on
 * screen.
 *
 * Each drawn pane also has a dialog host over its content cell
 * ({@link PaneDialogHost}): a dialog opened in that pane portals into it and
 * covers only that pane, under its tab strip (#645). The pane's chrome, views
 * and host carry `data-qt-workspace-pane`, so a dialog asked for without a
 * React parent can find the pane it was asked from
 * (`components/ui/dialog-routing.ts`).
 *
 * @module components/workspace/WorkspaceHost
 */

import { useCallback, useMemo, useRef, useState } from 'react'
import { useWorkspace } from '@/components/providers/workspace-provider'
import { focusedPaneId, isActiveInItsPane, isTabShown, paneOfTab } from '@/lib/workspace/workspace-reducer'
import { useNarrowLayout } from '@/hooks/useNarrowLayout'
import { DEFAULT_SPLIT_RATIO, type PaneId, type WorkspaceState } from '@/lib/workspace/types'
import { TabStrip } from './TabStrip'
import { TabView } from './TabView'
import { WorkspaceDivider } from './WorkspaceDivider'
import { WorkspaceBackdrop } from './workspace-backdrop'
import { useWorkspaceShortcuts } from './useWorkspaceShortcuts'
import { WorkspaceDocumentTitle } from './WorkspaceDocumentTitle'
import { PaneDialogHost } from './pane-dialog-layer'
import { WORKSPACE_PANE_ATTR } from '@/components/ui/dialog-routing'

/** Divider column thickness (px). */
const DIVIDER_PX = 8

export function WorkspaceHost() {
  const { state, setActive, requestCloseTab, moveTab, splitTo, setFocusedPane, setSplitRatio } =
    useWorkspace()
  useWorkspaceShortcuts()
  const gridRef = useRef<HTMLDivElement | null>(null)
  const [draggingId, setDraggingId] = useState<string | null>(null)

  const narrow = useNarrowLayout()
  const split = state.panes.right != null
  // Narrow and split: one pane on screen, in the grid's only column.
  const onePane = narrow && split
  const shownPane: PaneId = focusedPaneId(state)
  const otherPane: PaneId = shownPane === 'left' ? 'right' : 'left'
  const ratio = state.splitRatio

  const gridTemplateColumns = useMemo(() => {
    if (!split || onePane) return '1fr'
    return `minmax(0, ${ratio}fr) ${DIVIDER_PX}px minmax(0, ${1 - ratio}fr)`
  }, [split, onePane, ratio])

  /** A pane's grid column; a pane not on screen keeps its column but is not drawn. */
  const columnOf = (pane: PaneId) => (onePane || pane === 'left' ? 1 : 3)
  /** Whether a pane is drawn at all (both are, unless narrow and split). */
  const paneDrawn = (pane: PaneId) => !onePane || pane === shownPane
  const otherTabCount = onePane ? (getPaneOrder(state, otherPane)?.length ?? 0) : 0
  const paneSwitch = onePane ? (
    <NarrowPaneSwitch count={otherTabCount} onSwitch={() => setFocusedPane(otherPane)} />
  ) : null

  const onDragStartTab = useCallback((id: string) => setDraggingId(id), [])
  const onDragEndTab = useCallback(() => setDraggingId(null), [])

  const moveIntoLeft = useCallback((id: string, idx: number) => moveTab(id, 'left', idx), [moveTab])
  const moveIntoRight = useCallback((id: string, idx: number) => moveTab(id, 'right', idx), [moveTab])

  // The user's close goes through the tabs' close guards (#222): a document
  // with unsaved text saves first and stays open if the save is refused.
  const onCloseTab = useCallback((id: string) => {
    void requestCloseTab(id)
  }, [requestCloseTab])

  const onResetRatio = useCallback(() => setSplitRatio(DEFAULT_SPLIT_RATIO), [setSplitRatio])

  // A press inside a dialog in a pane focuses that pane, as a press in its view does.
  const focusedPaneRaw = state.focusedPane
  const onDialogPress = useCallback((pane: PaneId) => {
    if (focusedPaneRaw !== pane) setFocusedPane(pane)
  }, [focusedPaneRaw, setFocusedPane])

  const allTabs = Object.values(state.tabs)

  return (
    <div
      ref={gridRef}
      className="qt-workspace"
      style={{ gridTemplateColumns, gridTemplateRows: 'auto minmax(0, 1fr)' }}
    >
      {/* ---- The browser's title, from the tab in front ---- */}
      <WorkspaceDocumentTitle />

      {/* ---- Single arbitrated background behind both panes ---- */}
      <WorkspaceBackdrop />

      {/* ---- Left pane chrome (strip + contextual toolbar) ---- */}
      <div
        className="qt-workspace-pane-chrome"
        data-pane="left"
        {...{ [WORKSPACE_PANE_ATTR]: 'left' }}
        style={{ gridColumn: 1, gridRow: 1, display: paneDrawn('left') ? undefined : 'none' }}
      >
        <TabStrip
          pane="left"
          paneState={state.panes.left}
          tabs={state.tabs}
          draggingId={draggingId}
          onDragStartTab={onDragStartTab}
          onDragEndTab={onDragEndTab}
          onSelect={(id) => setActive('left', id)}
          onClose={onCloseTab}
          onMove={moveIntoLeft}
        />
        {shownPane === 'left' && paneSwitch}
      </div>

      {/* ---- Divider + right pane chrome (only when split) ---- */}
      {split && state.panes.right && (
        <>
          <div
            style={{ gridColumn: 2, gridRow: '1 / 3', display: onePane ? 'none' : undefined }}
            className="qt-workspace-divider-cell"
          >
            <WorkspaceDivider
              containerRef={gridRef}
              ratio={ratio}
              onRatioChange={setSplitRatio}
              onReset={onResetRatio}
            />
          </div>
          <div
            className="qt-workspace-pane-chrome"
            data-pane="right"
            {...{ [WORKSPACE_PANE_ATTR]: 'right' }}
            style={{ gridColumn: columnOf('right'), gridRow: 1, display: paneDrawn('right') ? undefined : 'none' }}
          >
            <TabStrip
              pane="right"
              paneState={state.panes.right}
              tabs={state.tabs}
              draggingId={draggingId}
              onDragStartTab={onDragStartTab}
              onDragEndTab={onDragEndTab}
              onSelect={(id) => setActive('right', id)}
              onClose={onCloseTab}
              onMove={moveIntoRight}
            />
            {shownPane === 'right' && paneSwitch}
          </div>
        </>
      )}

      {/* ---- Flat, always-mounted content list ---- */}
      {allTabs.map((tab) => {
        const pane: PaneId = paneOfTab(state, tab.id) ?? 'left'
        const visible = isTabShown(state, tab.id, narrow)
        // Mount (but don't show) a Salon view whenever one of its child
        // (terminal/document) tabs is its pane's active tab, so it can portal
        // that pane into the child even while the Salon tab itself is hidden.
        const childActive =
          tab.kind === 'salon' &&
          allTabs.some((t) => t.parentTabId === tab.id && isActiveInItsPane(state, t.id))
        const mounted = visible || childActive
        const column = columnOf(pane)
        return (
          <div
            key={tab.id}
            className={'qt-tab-pane' + (visible ? '' : ' hidden')}
            data-pane={pane}
            data-tab-kind={tab.kind}
            {...{ [WORKSPACE_PANE_ATTR]: pane }}
            aria-hidden={!visible}
            style={{ gridColumn: column, gridRow: 2, display: visible ? undefined : 'none' }}
            onMouseDownCapture={() => {
              if (state.focusedPane !== pane) setFocusedPane(pane)
            }}
          >
            <TabView tab={tab} pane={pane} active={mounted} visible={visible} />
          </div>
        )
      })}

      {/* ---- Each drawn pane's dialog host, over its content cell (#645) ---- */}
      {(['left', 'right'] as PaneId[]).map((p) =>
        p === 'right' && !split ? null : (
          <PaneDialogHost
            key={`dialog-host-${p}`}
            pane={p}
            column={columnOf(p)}
            drawn={paneDrawn(p)}
            focused={shownPane === p}
            onPress={onDialogPress}
          />
        ),
      )}

      {/* ---- Empty-pane affordance (defensive: the reducer keeps a home tab, but
              guard any transient state where a pane has no resolvable view) ---- */}
      {(['left', 'right'] as PaneId[]).map((p) => {
        const ps = p === 'left' ? state.panes.left : state.panes.right
        if (!ps || !paneDrawn(p)) return null
        const hasView = ps.activeTabId != null && state.tabs[ps.activeTabId] != null
        if (hasView) return null
        return (
          <div
            key={`empty-${p}`}
            className="qt-workspace-empty"
            style={{ gridColumn: columnOf(p), gridRow: 2 }}
          >
            <p className="qt-workspace-empty-hint">
              This half of the desk is clear. Drag a tab across, or summon one from the rail.
            </p>
          </div>
        )
      })}

      {/* ---- Split drop-zone: drag a tab here (unsplit) to open the right pane ---- */}
      {!split && draggingId && (
        <div
          className="qt-tab-drop-zone"
          style={{ gridColumn: 1, gridRow: 2 }}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault()
            if (draggingId) splitTo(draggingId, 'right')
            setDraggingId(null)
          }}
        >
          <span className="qt-tab-drop-zone-hint">Release here to split the workspace</span>
        </div>
      )}

    </div>
  )
}

function getPaneOrder(state: WorkspaceState, pane: PaneId): string[] | null {
  return (pane === 'left' ? state.panes.left : state.panes.right)?.order ?? null
}

/**
 * The end of the focused strip on a narrow split: shows the other pane, with
 * how many tabs it holds. It changes only which pane is focused.
 */
function NarrowPaneSwitch({ count, onSwitch }: { count: number; onSwitch: () => void }) {
  const tabs = `${count} ${count === 1 ? 'tab' : 'tabs'}`
  return (
    <button
      type="button"
      className="qt-narrow-pane-switch"
      onClick={onSwitch}
      aria-label={`Show the other pane (${tabs})`}
    >
      Other pane · {tabs}
    </button>
  )
}
