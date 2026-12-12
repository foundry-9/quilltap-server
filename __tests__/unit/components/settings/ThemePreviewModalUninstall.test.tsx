/**
 * The preview's Uninstall button deletes an installed theme's files, so it
 * asks first through the destructive-confirmation door (as the plugin and
 * refused-theme uninstalls do, #613): cancel leaves the theme alone, confirm
 * removes it.
 */

import React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { ThemePreviewModal } from '@/components/settings/appearance/components/ThemePreviewModal'
import { showConfirmation } from '@/lib/alert'

jest.mock('@/lib/alert', () => ({ showConfirmation: jest.fn() }))
jest.mock('@/components/providers/theme-provider', () => ({ useTheme: () => ({ defaultTheme: null }) }))
jest.mock('@/components/settings/appearance/hooks/useThemePreview', () => ({
  useThemePreview: () => ({ preview: { css: '', choices: {} }, icons: [], images: [], isLoading: false, error: null }),
}))
jest.mock('@/components/settings/appearance/components/ThemePreviewPanel', () => ({ ThemePreviewPanel: () => null }))
jest.mock('@/components/ui/icon', () => ({ Icon: () => null }))
jest.mock('@/components/ui/brand-name', () => ({ BrandName: () => null }))

const THEME = {
  id: 'ornate',
  name: 'Ornate',
  description: 'Gilt edges',
  source: 'bundle',
  supportsDarkMode: true,
  previewColors: null,
} as never

function renderModal(onUninstall: jest.Mock) {
  render(
    <ThemePreviewModal
      theme={THEME}
      isActive={false}
      isOpen
      onClose={jest.fn()}
      onApply={jest.fn()}
      onUninstall={onUninstall}
    />
  )
}

beforeEach(() => {
  jest.clearAllMocks()
})

describe('ThemePreviewModal uninstall', () => {
  it('asks first, and cancelling leaves the theme installed', async () => {
    jest.mocked(showConfirmation).mockResolvedValue(false)
    const onUninstall = jest.fn()
    renderModal(onUninstall)

    fireEvent.click(screen.getByTitle('Uninstall theme'))

    await waitFor(() => expect(showConfirmation).toHaveBeenCalledWith(
      expect.objectContaining({ confirmLabel: 'Uninstall theme', tone: 'danger', body: expect.stringContaining('Ornate') }),
    ))
    expect(onUninstall).not.toHaveBeenCalled()
  })

  it('uninstalls once confirmed', async () => {
    jest.mocked(showConfirmation).mockResolvedValue(true)
    const onUninstall = jest.fn()
    renderModal(onUninstall)

    fireEvent.click(screen.getByTitle('Uninstall theme'))

    await waitFor(() => expect(onUninstall).toHaveBeenCalledTimes(1))
  })
})
