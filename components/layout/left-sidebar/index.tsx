'use client'

/**
 * Left Sidebar
 *
 * The rail, drawn from the navigation registry (`lib/navigation/registry.ts`):
 * Home and Characters, the four group menus, then the pinned Help,
 * Quick-hide, Settings and profile buttons. `NavRailProvider` holds which
 * flyout is open and registers the Electron shell's native-menu handler.
 *
 * On a narrow viewport the rail is a drawer (`narrow-drawer.tsx`): off-canvas
 * (`data-drawer="closed"`, and `inert` so nothing in it takes focus) until the
 * page toolbar's Menu button opens it, with a scrim behind it. Open, it holds
 * focus (`useDialogFocus`: in on open, Tab kept inside, back to the Menu
 * button on close); Escape, the scrim and a choice close it, and each button
 * shows its label beside its icon. A group's flyout is a bottom sheet stacked
 * above it. The rail sits outside `.qt-workspace`, so it needs no portal.
 *
 * @module components/layout/left-sidebar
 */

import { useCallback, useRef, type KeyboardEvent } from 'react'
import { useDialogFocus } from '@/hooks/useDialogFocus'
import { NARROW_DRAWER_ID, useNarrowDrawerOptional } from '../narrow-drawer'
import { SidebarFooter } from './sidebar-footer'
import { CollapsedNav } from './collapsed-nav'
import { NavFlyout } from './nav-flyout'
import { NavRailProvider } from './nav-rail-context'

export function LeftSidebar() {
  const drawer = useNarrowDrawerOptional()
  const narrow = drawer?.narrow ?? false
  const open = drawer?.open ?? false
  const close = drawer?.close
  const asideRef = useRef<HTMLElement>(null)
  const trapTab = useDialogFocus(asideRef, open)

  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      if (!open) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        close?.()
        return
      }
      trapTab(event)
    },
    [open, close, trapTab],
  )

  return (
    <NavRailProvider>
      {open && <div className="qt-narrow-drawer-scrim" onClick={close} aria-hidden="true" />}
      <aside
        ref={asideRef}
        id={NARROW_DRAWER_ID}
        className="qt-left-sidebar qt-left-sidebar-collapsed"
        aria-label="Main navigation"
        data-drawer={open ? 'open' : 'closed'}
        inert={narrow && !open ? true : undefined}
        tabIndex={narrow ? -1 : undefined}
        onKeyDown={onKeyDown}
      >
        <div className="qt-left-sidebar-content">
          <CollapsedNav />
        </div>

        <SidebarFooter />
      </aside>
      <NavFlyout />
    </NavRailProvider>
  )
}
