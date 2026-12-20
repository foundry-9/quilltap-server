'use client'

import { useState } from 'react'
import { Terminal } from '@/components/terminal/Terminal'
import { TerminalEmbedActions, useTerminalEmbedControls } from '@/components/terminal/useTerminalEmbedControls'
import { CallBoardDialog } from './CallBoardDialog'

/** How the session stands, in words, for the entry. */
export function terminalStateText(exited: boolean, state: string): string {
  if (exited) return 'The session has ended.'
  if (state === 'live') return 'The session is running.'
  if (state === 'connecting') return 'Reaching the session…'
  return 'The session cannot be reached.'
}

/**
 * An Ariel terminal announced on the Call Board. The column is too narrow for
 * a terminal, so the entry shows the session's state and a button that opens
 * it in a wide dialog. The `Terminal` is mounted only while the dialog is open
 * — one live terminal per session at a time — and closing the dialog leaves
 * the session running. When the Salon's Terminal Mode pane already shows the
 * session, the button goes to that pane instead.
 */
export function TerminalDialogLauncher({ sessionId, chatId }: { sessionId: string; chatId: string }) {
  const { session, isInTerminalPane, handleKill, handlePopOut, handleFocusPane, title } =
    useTerminalEmbedControls(sessionId, chatId)
  const [open, setOpen] = useState(false)
  // The server closes the socket after an exit, which the session hook reports
  // as an error; the exit record says it ended.
  const exited = session.state === 'exited' || !!session.exitInfo

  return (
    <div className="qt-call-board-terminal">
      <span className="qt-call-board-terminal-state">
        {terminalStateText(exited, session.state)}
      </span>
      {isInTerminalPane ? (
        <button type="button" className="qt-button qt-button-secondary qt-button-sm" onClick={handleFocusPane}>
          Go to the terminal pane
        </button>
      ) : (
        <button type="button" className="qt-button qt-button-secondary qt-button-sm" onClick={() => setOpen(true)}>
          Open the terminal
        </button>
      )}
      <CallBoardDialog
        isOpen={open && !isInTerminalPane}
        onClose={() => setOpen(false)}
        title={title}
        headerActions={<TerminalEmbedActions exited={exited} onPopOut={handlePopOut} onKill={handleKill} />}
      >
        {open && !isInTerminalPane && (
          <div className="qt-terminal-surface qt-call-board-dialog-terminal">
            <Terminal sessionId={sessionId} className="h-full w-full" />
          </div>
        )}
      </CallBoardDialog>
    </div>
  )
}
