/**
 * `terminalStateText` (`lib/ui/terminal/embed`).
 */

import { terminalStateText } from '@/lib/ui/terminal/embed'

describe('terminalStateText', () => {
  it('reads an exit record as ended even after the socket closes', () => {
    expect(terminalStateText(true, 'error')).toBe('The session has ended.')
    expect(terminalStateText(false, 'live')).toBe('The session is running.')
    expect(terminalStateText(false, 'connecting')).toBe('Reaching the session…')
    expect(terminalStateText(false, 'error')).toBe('The session cannot be reached.')
  })
})
