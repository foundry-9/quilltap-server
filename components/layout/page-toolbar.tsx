'use client'

/**
 * Page Toolbar
 *
 * Top toolbar for pages with centered search bar and full-width toggle.
 * Replaces the app header in the new layout. On a narrow viewport its left
 * group starts with the Menu button that opens the rail's drawer; it belongs
 * to this one bridged toolbar, not to any tab's content.
 *
 * @module components/layout/page-toolbar
 */

import { SearchBar } from '@/components/search/search-bar'
import { NavContentWidthToggle } from '@/components/dashboard/nav-content-width-toggle'
import { AutonomousRoomBadges } from '@/components/layout/autonomous-room-badges'
import { QueueStatusBadges } from '@/components/layout/queue-status-badges'
import { usePageToolbarOptional } from '@/components/providers/page-toolbar-provider'
import { NarrowMenuButton } from '@/components/layout/narrow-drawer'

export function PageToolbar() {
  const pageToolbar = usePageToolbarOptional()

  return (
    <div className="qt-page-toolbar">
      {/* Left section: page-specific content */}
      <div className="qt-page-toolbar-left">
        {/* The rail's drawer (narrow viewport only; hidden by CSS otherwise) */}
        <NarrowMenuButton />
        {/* Page-specific left content (e.g., project link in chat) */}
        {pageToolbar?.leftContent}
      </div>

      {/* Center section: search bar */}
      <div className="qt-page-toolbar-center">
        <SearchBar />
      </div>

      {/* Right section: autonomous rooms + queue status + page-specific content + full-width toggle */}
      <div className="qt-page-toolbar-right">
        <AutonomousRoomBadges />
        <QueueStatusBadges />
        {pageToolbar?.rightContent}
        <NavContentWidthToggle />
      </div>
    </div>
  )
}
