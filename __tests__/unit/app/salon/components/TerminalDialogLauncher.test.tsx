/**
 * An Ariel terminal announced on the Call Board (#780) opens in a dialog: the
 * column mounts no terminal, the dialog mounts one only while it is open, and
 * a session already in the Terminal Mode pane is sent there instead.
 */

import React from 'react'
import { fireEvent, render, screen } from '@testing-library/react'

import { TerminalDialogLauncher, terminalStateText } from '@/app/salon/[id]/components/TerminalDialogLauncher'

const mockControls = {
  session: { state: 'live', exitInfo: null as null | { code: number } },
  exited: false,
  isInTerminalPane: false,
  handleKill: jest.fn(),
  handlePopOut: jest.fn(),
  handleFocusPane: jest.fn(),
  title: 'Terminal — zsh',
}
jest.mock('@/components/terminal/useTerminalEmbedControls', () => ({
  useTerminalEmbedControls: () => mockControls,
  TerminalEmbedActions: () => null,
}))
jest.mock('@/components/terminal/Terminal', () => ({
  Terminal: ({ sessionId }: { sessionId: string }) => <div data-testid="live-terminal">{sessionId}</div>,
}))
jest.mock('@/app/salon/[id]/components/CallBoardDialog', () => ({
  CallBoardDialog: ({ isOpen, onClose, children }: { isOpen: boolean; onClose: () => void; children: React.ReactNode }) =>
    isOpen ? (
      <div role="dialog">
        {children}
        <button type="button" onClick={onClose}>Close</button>
      </div>
    ) : null,
}))

describe('terminalStateText', () => {
  it('reads an exit record as ended even after the socket closes', () => {
    expect(terminalStateText(true, 'error')).toBe('The session has ended.')
    expect(terminalStateText(false, 'live')).toBe('The session is running.')
    expect(terminalStateText(false, 'connecting')).toBe('Reaching the session…')
    expect(terminalStateText(false, 'error')).toBe('The session cannot be reached.')
  })
})

describe('TerminalDialogLauncher', () => {
  beforeEach(() => {
    mockControls.isInTerminalPane = false
    mockControls.handleFocusPane.mockReset()
  })

  it('mounts no terminal until its dialog opens, and none after it closes', () => {
    render(<TerminalDialogLauncher sessionId="pty-1" chatId="chat-1" />)
    expect(screen.queryByTestId('live-terminal')).toBeNull()
    expect(screen.getByText('The session is running.')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Open the terminal' }))
    expect(screen.getByTestId('live-terminal').textContent).toBe('pty-1')

    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByTestId('live-terminal')).toBeNull()
  })

  it('goes to the Terminal Mode pane when the session is already showing there', () => {
    mockControls.isInTerminalPane = true
    render(<TerminalDialogLauncher sessionId="pty-1" chatId="chat-1" />)
    fireEvent.click(screen.getByRole('button', { name: 'Go to the terminal pane' }))
    expect(mockControls.handleFocusPane).toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
