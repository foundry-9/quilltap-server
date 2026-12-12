'use client'

import { useRef, useEffect, useCallback, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from '@/components/ui/icon'
import { useDialogFocus } from '@/hooks/useDialogFocus'
import { useDialogPlacement } from '@/components/workspace/pane-dialog-layer'
import { eventReachesDialog } from '@/components/ui/dialog-routing'
import { useNarrowLayout } from '@/hooks/useNarrowLayout'

export interface SlideOverPanelProps {
  isOpen: boolean
  onClose: () => void
  title: string
  children: ReactNode
  width?: string
  className?: string
  ariaLabel?: string
  headerActions?: ReactNode
}

/**
 * A reusable slide-over panel that slides in from the right edge of the pane
 * it was opened from (inside the workspace, #645) or of the viewport (outside
 * it). Portal-based, placed as BaseModal is (`useDialogPlacement`). On a
 * narrow viewport (below 640 pixels, `useNarrowLayout()`) it takes the full
 * width, whatever `width` the caller asks for. The default width reads the
 * container: the pane's host, or the viewport on the body.
 *
 * Uses qt-slide-over-overlay/qt-slide-over-panel/qt-slide-over-header CSS classes
 * for full theme compatibility.
 */
export function SlideOverPanel({
  isOpen,
  onClose,
  title,
  children,
  width = 'min(480px, 85cqw)',
  className = '',
  ariaLabel,
  headerActions,
}: SlideOverPanelProps) {
  const panelRef = useRef<HTMLDivElement>(null)
  // Portaled into its pane's dialog host (or the body), so a panel opened in a
  // kept-alive workspace tab would float over whichever tab the user moved
  // to. While its tab is hidden it stands down (Escape included); the
  // caller's state is untouched (#278).
  const placement = useDialogPlacement(isOpen)
  const shown = placement.shown
  const handleKeyDown = useDialogFocus(panelRef, shown)
  const narrow = useNarrowLayout()

  // Escape key handler
  useEffect(() => {
    if (!shown) return

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // In a pane, only an Escape pressed in that pane (#645).
        if (!eventReachesDialog(panelRef.current, e)) return
        e.stopPropagation()
        onClose()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [shown, onClose])

  // Click scrim to close
  const handleScrimClick = useCallback((e: React.MouseEvent) => {
    if (e.target === e.currentTarget) {
      onClose()
    }
  }, [onClose])

  if (!placement.container) return null

  return createPortal(
    <>
      {/* Scrim backdrop */}
      <div
        className="qt-slide-over-overlay"
        data-open={shown}
        onClick={handleScrimClick}
        aria-hidden="true"
      />

      {/* Panel */}
      <div
        ref={panelRef}
        className={`qt-slide-over-panel ${className}`}
        data-open={shown}
        style={{ width: narrow ? '100%' : width }}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel || title}
        tabIndex={-1}
        onKeyDown={handleKeyDown}
        // Closed, the panel stays mounted (parked off-screen so it can slide)
        // but must be neither focusable nor announced: without `inert` its
        // controls sat in the Tab order beyond the viewport edge, and the
        // focus trap held keyboard users there (WCAG 2.1.2, 2.4.3).
        inert={!shown}
      >
        <div className="qt-slide-over-header">
          <h2 className="text-base font-semibold qt-text truncate">{title}</h2>
          <div className="flex items-center gap-2">
            {headerActions}
            <button
              type="button"
              onClick={onClose}
              className="qt-text-secondary hover:qt-text transition-colors p-1"
              aria-label="Close panel"
            >
              <Icon name="close" className="w-5 h-5" />
            </button>
          </div>
        </div>

        {children}
      </div>
    </>,
    placement.container
  )
}

export default SlideOverPanel
