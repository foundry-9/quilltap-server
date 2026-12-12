/**
 * The touch Return setting on the Composition Mode card (workspace-navigation
 * spec §5.5): on by default, kept in this browser under
 * `quilltap:composer:touch-return` ('newline' | 'send'), and held once per
 * page by `TouchReturnProvider`, so the composer sees a change made on the
 * card at once (the workspace keeps both mounted).
 */
import { TouchReturnSettings } from '@/components/settings/chat-settings/TouchReturnSettings'
import { TouchReturnProvider, useTouchReturn } from '@/components/providers/touch-return-provider'
import { TOUCH_RETURN_STORAGE_KEY } from '@/lib/keyboard/touch-return'

import React from 'react'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'

function ComposerProbe() {
  return <output aria-label="Composer sees">{useTouchReturn().touchReturn}</output>
}

function renderCard() {
  return render(
    <TouchReturnProvider>
      <section aria-label="Composition Mode">
        <TouchReturnSettings />
      </section>
      <ComposerProbe />
    </TouchReturnProvider>,
  )
}

describe('TouchReturnSettings', () => {
  afterEach(() => localStorage.clear())

  it('is on by default', () => {
    renderCard()
    const card = screen.getByRole('region', { name: 'Composition Mode' })

    expect(within(card).getByRole('checkbox', { name: /On touch screens, Return adds a new line/ })).toBeChecked()
    expect(within(card).getByText(/Saved in this browser only/)).toBeInTheDocument()
    expect(screen.getByLabelText('Composer sees')).toHaveTextContent('newline')
  })

  it('reads what this browser saved', async () => {
    localStorage.setItem(TOUCH_RETURN_STORAGE_KEY, 'send')
    renderCard()
    const card = screen.getByRole('region', { name: 'Composition Mode' })

    await waitFor(() => expect(within(card).getByRole('checkbox')).not.toBeChecked())
    expect(screen.getByLabelText('Composer sees')).toHaveTextContent('send')
  })

  it('saves a change in this browser, and the composer sees it at once', async () => {
    renderCard()
    const card = screen.getByRole('region', { name: 'Composition Mode' })

    fireEvent.click(within(card).getByRole('checkbox'))

    await waitFor(() => expect(localStorage.getItem(TOUCH_RETURN_STORAGE_KEY)).toBe('send'))
    expect(screen.getByLabelText('Composer sees')).toHaveTextContent('send')

    fireEvent.click(within(card).getByRole('checkbox'))
    await waitFor(() => expect(localStorage.getItem(TOUCH_RETURN_STORAGE_KEY)).toBe('newline'))
  })

  it('ignores a stored value it does not know', async () => {
    localStorage.setItem(TOUCH_RETURN_STORAGE_KEY, 'sometimes')
    renderCard()

    await waitFor(() => expect(localStorage.getItem(TOUCH_RETURN_STORAGE_KEY)).toBe('newline'))
    expect(within(screen.getByRole('region', { name: 'Composition Mode' })).getByRole('checkbox')).toBeChecked()
  })
})
