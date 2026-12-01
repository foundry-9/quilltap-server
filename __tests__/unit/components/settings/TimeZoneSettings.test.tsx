/**
 * The Time Zone settings card (issue #378): the instance default time zone
 * had readers and an unused save handler, but no control. The field saves on
 * blur, refuses a zone the runtime does not know, and can be cleared.
 */

import React from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import { TimeZoneSettings } from '@/components/settings/chat-settings/TimeZoneSettings'
import type { ChatSettings } from '@/components/settings/chat-settings/types'

function renderCard(timezone: string | null) {
  const onTimezoneChange = jest.fn(async () => undefined)
  render(
    <TimeZoneSettings
      settings={{ timezone } as unknown as ChatSettings}
      saving={false}
      onTimezoneChange={onTimezoneChange}
    />,
  )
  return { onTimezoneChange, field: screen.getByLabelText('Default time zone') as HTMLInputElement }
}

describe('TimeZoneSettings', () => {
  it('shows the saved zone', () => {
    const { field } = renderCard('Europe/Paris')
    expect(field.value).toBe('Europe/Paris')
    expect(screen.getByText('Keeping time by Europe/Paris.')).toBeTruthy()
  })

  it('saves a typed zone when the field loses focus, not on each keystroke', () => {
    const { field, onTimezoneChange } = renderCard(null)

    fireEvent.change(field, { target: { value: 'America/Chicago' } })
    expect(onTimezoneChange).not.toHaveBeenCalled()

    fireEvent.blur(field)
    expect(onTimezoneChange).toHaveBeenCalledTimes(1)
    expect(onTimezoneChange).toHaveBeenCalledWith('America/Chicago')
  })

  it('does not save a zone the runtime does not know, and says so', () => {
    const { field, onTimezoneChange } = renderCard(null)

    fireEvent.change(field, { target: { value: 'Mars/Olympus_Mons' } })
    fireEvent.blur(field)

    expect(onTimezoneChange).not.toHaveBeenCalled()
    expect(field.getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByText(/not a time zone this house recognises/)).toBeTruthy()
  })

  it('does not save when nothing changed', () => {
    const { field, onTimezoneChange } = renderCard('Europe/Paris')
    fireEvent.blur(field)
    expect(onTimezoneChange).not.toHaveBeenCalled()
  })

  it('clears a saved zone with null, and offers Clear only when one is saved', () => {
    const { onTimezoneChange } = renderCard('Europe/Paris')
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    expect(onTimezoneChange).toHaveBeenCalledWith(null)
  })

  it('offers no Clear button when no zone is saved', () => {
    renderCard(null)
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull()
  })

  it('Detect saves the zone the browser reports', () => {
    const { onTimezoneChange } = renderCard(null)
    const detected = Intl.DateTimeFormat().resolvedOptions().timeZone
    fireEvent.click(screen.getByRole('button', { name: 'Detect' }))
    expect(onTimezoneChange).toHaveBeenCalledWith(detected)
  })
})
