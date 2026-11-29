'use client'

/**
 * Time Zone settings
 *
 * The instance's default time zone (`ChatSettings.timezone`): the zone chat
 * timestamps, the memory calendar and Markdown transcript exports use when a
 * chat names none of its own. Empty means "no default", which falls through
 * to the QUILLTAP_TIMEZONE environment variable and then the server's zone.
 *
 * @module components/settings/chat-settings/TimeZoneSettings
 */

import { useId, useState } from 'react'
import type { ChatSettings } from './types'

export interface TimeZoneSettingsProps {
  settings: ChatSettings
  saving: boolean
  onTimezoneChange: (timezone: string | null) => Promise<void>
}

function browserTimeZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null
  } catch {
    return null
  }
}

function supportedTimeZones(): string[] {
  try {
    return Intl.supportedValuesOf('timeZone')
  } catch {
    return []
  }
}

function isKnownTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

export function TimeZoneSettings({ settings, saving, onTimezoneChange }: TimeZoneSettingsProps) {
  const saved = settings.timezone ?? ''
  // Keyed on the saved value so the field resets only when what is stored changes.
  return <TimeZoneField key={saved} saved={saved} saving={saving} onTimezoneChange={onTimezoneChange} />
}

function TimeZoneField({
  saved,
  saving,
  onTimezoneChange,
}: {
  saved: string
  saving: boolean
  onTimezoneChange: (timezone: string | null) => Promise<void>
}) {
  const id = useId()
  const [draft, setDraft] = useState(saved)
  const trimmed = draft.trim()
  const invalid = trimmed !== '' && !isKnownTimeZone(trimmed)

  // Typing commits on blur, so a half-typed zone name is never sent.
  const commit = (next: string) => {
    const value = next.trim()
    if (value === saved) return
    if (value !== '' && !isKnownTimeZone(value)) return
    void onTimezoneChange(value === '' ? null : value)
  }

  return (
    <div className="space-y-2">
      <label className="block qt-text-label" htmlFor={`${id}-timezone`}>
        Default time zone
      </label>
      <p className="qt-text-small">
        The clock every chat keeps unless it names a zone of its own: message timestamps, the dates the
        Commonplace Book reckons by, and exported transcripts. Leave it empty and the house falls back
        upon the server&rsquo;s own clock.
      </p>
      <div className="flex gap-2">
        <input
          id={`${id}-timezone`}
          type="text"
          list={`${id}-timezone-options`}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => commit(draft)}
          placeholder={browserTimeZone() ?? 'e.g., America/New_York'}
          disabled={saving}
          aria-invalid={invalid}
          aria-describedby={`${id}-timezone-status`}
          className="qt-input flex-1"
        />
        <button
          type="button"
          onClick={() => {
            const detected = browserTimeZone()
            if (!detected) return
            setDraft(detected)
            commit(detected)
          }}
          disabled={saving}
          className="qt-button-secondary whitespace-nowrap"
          title="Use the time zone this browser reports"
        >
          Detect
        </button>
        {saved !== '' && (
          <button
            type="button"
            onClick={() => {
              setDraft('')
              commit('')
            }}
            disabled={saving}
            className="qt-button-secondary whitespace-nowrap"
            title="Clear the default and use the server's time zone"
          >
            Clear
          </button>
        )}
      </div>
      <datalist id={`${id}-timezone-options`}>
        {supportedTimeZones().map((tz) => (
          <option key={tz} value={tz} />
        ))}
      </datalist>
      <p id={`${id}-timezone-status`} className={invalid ? 'qt-text-xs qt-text-danger' : 'qt-text-xs qt-text-secondary'}>
        {invalid
          ? 'That is not a time zone this house recognises. Choose one from the list, such as America/New_York.'
          : saved
            ? `Keeping time by ${saved}.`
            : 'No default set. Chats keep the server’s time unless they name their own.'}
      </p>
    </div>
  )
}
