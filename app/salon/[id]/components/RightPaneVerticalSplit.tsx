'use client'

/**
 * RightPaneVerticalSplit
 *
 * Renders the right-pane content of the salon split layout when both Document
 * Mode and Terminal Mode are active. Top child is the document pane, bottom is
 * the terminal pane, with a draggable horizontal divider between them.
 *
 * Shares SplitLayout's drag/keyboard logic (useResizableDivider) on the height axis.
 */

import { type ReactNode } from 'react'
import { clampRowDivider, ROW_DIVIDER_BOUNDS } from '@/lib/ui/document-mode/pane-dividers'
import { useResizableDivider } from './useResizableDivider'

interface RightPaneVerticalSplitProps {
  /** Top pane height as a percentage of the right-pane height (20-80). */
  position: number
  /** Called on drag-end with the new clamped position. */
  onPositionChange: (position: number) => void
  topContent: ReactNode
  bottomContent: ReactNode
}

export default function RightPaneVerticalSplit({
  position,
  onPositionChange,
  topContent,
  bottomContent,
}: RightPaneVerticalSplitProps) {
  const { containerRef, isDragging, splitPos, handleMouseDown, handleKeyDown } = useResizableDivider({
    axis: 'y',
    position,
    onPositionChange,
    clamp: clampRowDivider,
    bounds: ROW_DIVIDER_BOUNDS,
  })

  return (
    <div ref={containerRef} className="qt-doc-vertical-split-layout">
      <div className="qt-doc-vertical-pane qt-doc-vertical-pane-top" style={{ height: `${splitPos}%` }}>
        {topContent}
      </div>

      <div
        className={`qt-doc-vertical-divider ${isDragging ? 'qt-doc-vertical-divider-active' : ''}`}
        onMouseDown={handleMouseDown}
        role="separator"
        aria-label="Resize document and terminal panes"
        aria-orientation="horizontal"
        aria-valuenow={splitPos}
        aria-valuemin={ROW_DIVIDER_BOUNDS.min}
        aria-valuemax={ROW_DIVIDER_BOUNDS.max}
        tabIndex={0}
        onKeyDown={handleKeyDown}
      >
        <div className="qt-doc-vertical-divider-grip">
          <span />
          <span />
          <span />
        </div>
      </div>

      <div className="qt-doc-vertical-pane qt-doc-vertical-pane-bottom" style={{ height: `${100 - splitPos}%` }}>
        {bottomContent}
      </div>
    </div>
  )
}
