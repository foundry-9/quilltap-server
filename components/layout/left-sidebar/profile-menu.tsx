'use client'

/**
 * Profile Menu
 *
 * The profile button at the foot of the rail. Its menu (Profile, About) is
 * the registry's `NAV_PROFILE`, drawn by the rail's flyout like any group.
 *
 * @module components/layout/left-sidebar/profile-menu
 */

import { useState } from 'react'
import { useSession } from '@/components/providers/session-provider'
import { Icon } from '@/components/ui/icon'
import { NAV_PROFILE } from '@/lib/navigation/registry'
import { useNavRail } from './nav-rail-context'
import { navFlyoutId } from './nav-flyout'

export function ProfileMenu() {
  const { data: session } = useSession()
  const { openMenu, toggleFlyout, openFlyout } = useNavRail()
  // The picture URL that last failed to load. Keyed by URL so choosing a new
  // picture tries again instead of staying on the placeholder.
  const [failedImage, setFailedImage] = useState<string | null>(null)
  const user = session?.user
  if (!user) return null

  const image = user.image && user.image !== failedImage ? user.image : null

  const isOpen = openMenu?.id === NAV_PROFILE.id

  return (
    <button
      type="button"
      onClick={() => toggleFlyout(NAV_PROFILE.id, NAV_PROFILE.id)}
      onKeyDown={(event) => {
        if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
          event.preventDefault()
          openFlyout(NAV_PROFILE.id, NAV_PROFILE.id, { focusFirst: true })
        }
      }}
      className="qt-left-sidebar-profile w-full"
      data-nav={NAV_PROFILE.id}
      title={NAV_PROFILE.label}
      aria-label={`${NAV_PROFILE.label} menu`}
      aria-expanded={isOpen}
      aria-haspopup="menu"
      aria-controls={isOpen ? navFlyoutId(NAV_PROFILE.id) : undefined}
    >
      {image ? (
        <img
          src={image}
          alt=""
          className="qt-left-sidebar-profile-avatar object-cover"
          onError={() => setFailedImage(image)}
        />
      ) : (
        <div className="qt-left-sidebar-profile-avatar flex items-center justify-center">
          <Icon name="profile" className="w-4 h-4 qt-text-secondary" />
        </div>
      )}
      <span className="qt-collapsed-nav-label">{NAV_PROFILE.label}</span>
    </button>
  )
}
