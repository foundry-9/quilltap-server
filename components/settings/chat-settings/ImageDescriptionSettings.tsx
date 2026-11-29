'use client'

import { useId } from 'react'
import Link from 'next/link'
import { SettingsCard } from '@/components/ui/SettingsCard'
import { ProfileOption } from '@/components/ui/ProfileOption'
import { ChatSettings, ConnectionProfile } from './types'
import { settingsCardHref } from '@/lib/settings/hrefs'

export interface ImageDescriptionSettingsProps {
  settings: ChatSettings
  saving: boolean
  loadingProfiles: boolean
  connectionProfiles: ConnectionProfile[]
  onProfileChange: (profileId: string | null) => Promise<void>
}

/**
 * ImageDescriptionSettings Component
 * Manages image description profile selection for vision-capable LLMs.
 *
 * The uncensored fallback (used when this profile refuses) is the
 * Concierge's vision profile, set on the Concierge tab.
 */
export function ImageDescriptionSettings({
  settings,
  saving,
  loadingProfiles,
  connectionProfiles,
  onProfileChange,
}: ImageDescriptionSettingsProps) {
  const id = useId()
  const visionProfiles = connectionProfiles.filter(profile => profile.supportsImageUpload === true)

  return (
    <SettingsCard
      title="Image Description Profiles"
      subtitle="This profile describes, in text, every image you attach to a chat. A model that cannot see images reads the description in the picture's place, and it is kept with the file for search and the gallery, whatever the chat's own model can do."
    >
      <div className="space-y-4">
        <div>
          <label className="block qt-text-label mb-2" htmlFor={`${id}-profile`}>
            Primary image description profile
          </label>
          <p className="qt-text-xs mb-2">
            Select a vision-capable profile (like gpt-4o-mini, a Claude Haiku model, or gemini-2.0-flash) to describe images.
            If not set, the system will automatically use any available vision-capable profile.
          </p>
          <select
            id={`${id}-profile`}
            value={settings?.imageDescriptionProfileId || ''}
            onChange={(e) => onProfileChange(e.target.value || null)}
            disabled={saving || loadingProfiles}
            className="qt-select"
          >
            <option value="">Auto-select vision-capable profile</option>
            {visionProfiles.map((profile) => (
              <ProfileOption key={profile.id} profile={profile} />
            ))}
          </select>
          {visionProfiles.length === 0 && (
            <p className="mt-1 text-xs qt-text-warning">
              No vision-capable profiles found. Edit a connection profile and enable &ldquo;Supports image attachments&rdquo;, or create a new one.
            </p>
          )}
        </div>

        <p className="qt-text-xs">
          The uncensored fallback, for when this profile refuses to describe an image, now keeps company with the
          Concierge: see its vision profile under{' '}
          <Link href={settingsCardHref('uncensored-desk')} className="qt-link">
            The Concierge → The Uncensored Desk
          </Link>.
        </p>
      </div>
    </SettingsCard>
  )
}
