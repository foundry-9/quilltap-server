/**
 * S13.P6: "Read the Themes help page" on a refused theme opens the Themes page
 * in the Guide (openHelpTopic), not the Help dialog's front page.
 */

import React from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { RefusedThemes } from '@/components/settings/appearance/components/RefusedThemes'
import { useHelpChatOptional } from '@/components/providers/help-chat-provider'
import type { RefusedTheme } from '@/lib/themes/refused'
import { showConfirmation } from '@/lib/alert'

jest.mock('@/components/providers/help-chat-provider', () => ({ useHelpChatOptional: jest.fn() }))
jest.mock('@/components/ui/icon', () => ({ Icon: () => null }))
jest.mock('@/lib/alert', () => ({ showConfirmation: jest.fn() }))

const mockOpenHelpTopic = jest.fn()
const mockOpenHelpChat = jest.fn()

const refused: RefusedTheme[] = [
  { id: 'brass-lamp', name: 'Brass Lamp', version: '1.0.0', reason: 'earlier-format', source: 'bundle', message: 'Made for an older Quilltap.' },
]

describe('RefusedThemes help link', () => {
  beforeEach(() => {
    mockOpenHelpTopic.mockReset()
    mockOpenHelpChat.mockReset()
    jest.mocked(useHelpChatOptional).mockReturnValue({
      openHelpTopic: mockOpenHelpTopic,
      openHelpChat: mockOpenHelpChat,
    } as unknown as ReturnType<typeof useHelpChatOptional>)
  })

  it('opens the Themes help page', () => {
    render(<RefusedThemes refused={refused} onUninstall={jest.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Read the Themes help page' }))
    expect(mockOpenHelpTopic).toHaveBeenCalledWith('themes')
    expect(mockOpenHelpChat).not.toHaveBeenCalled()
  })

  describe('Uninstall asks first (#613)', () => {
    it('does not uninstall when the confirmation is cancelled', async () => {
      jest.mocked(showConfirmation).mockResolvedValue(false)
      const onUninstall = jest.fn()
      render(<RefusedThemes refused={refused} onUninstall={onUninstall} />)

      fireEvent.click(screen.getByRole('button', { name: 'Uninstall' }))

      await waitFor(() => expect(showConfirmation).toHaveBeenCalledWith(
        expect.objectContaining({ confirmLabel: 'Uninstall theme', tone: 'danger' }),
      ))
      expect(onUninstall).not.toHaveBeenCalled()
    })

    it('uninstalls once the red button is pressed', async () => {
      jest.mocked(showConfirmation).mockResolvedValue(true)
      const onUninstall = jest.fn()
      render(<RefusedThemes refused={refused} onUninstall={onUninstall} />)

      fireEvent.click(screen.getByRole('button', { name: 'Uninstall' }))

      await waitFor(() => expect(onUninstall).toHaveBeenCalledWith('brass-lamp'))
    })
  })
})
