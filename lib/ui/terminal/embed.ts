/**
 * The words and the page-wide actions of a terminal shown in a chat: its
 * titles, how it stands, telling the Salon that it ended, and going to the
 * Terminal Mode pane. Shared by the React and the Angular app.
 *
 * @module lib/ui/terminal/embed
 */

/** What a title reads of a session. */
interface TitledSession {
  shell: string
  label?: string | null
}

/** The title of a terminal shown from an announcement. */
export function terminalEmbedTitle(meta: TitledSession | null, label?: string | null): string {
  return label || (meta ? `Terminal — ${meta.shell}` : 'Terminal')
}

/** The title of the Terminal Mode pane. */
export function terminalPaneTitle(meta: TitledSession | null): string {
  return meta
    ? `Terminal — ${meta.shell}${meta.label ? ` (${meta.label})` : ''}`
    : 'Terminal'
}

/** How the session stands, in words, for the entry. */
export function terminalStateText(exited: boolean, state: string): string {
  if (exited) return 'The session has ended.'
  if (state === 'live') return 'The session is running.'
  if (state === 'connecting') return 'Reaching the session…'
  return 'The session cannot be reached.'
}

/** When a session was started, for its row in the picker. */
export function formatStartedAt(iso: string): string {
  try {
    const date = new Date(iso)
    return date.toLocaleString()
  } catch {
    return iso
  }
}

/** Tells the Salon that a session's shell has ended, so it reads its transcript again. */
export function announceTerminalExited(chatId: string, sessionId: string): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('quilltap:terminal-exited', {
        detail: { chatId, sessionId },
      }),
    )
  }
}

/** Brings the Terminal Mode pane to view and puts the caret in it. */
export function focusTerminalPane(): void {
  if (typeof document === 'undefined') return
  const pane = document.querySelector('.qt-doc-pane')
  if (pane && 'scrollIntoView' in pane) {
    try {
      (pane as HTMLElement).scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    } catch {
      // ignore
    }
  }
  const xtermTextarea = pane?.querySelector('.xterm-helper-textarea') as HTMLTextAreaElement | null
  xtermTextarea?.focus()
}
