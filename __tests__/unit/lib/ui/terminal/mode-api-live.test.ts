/**
 * The Salon's Terminal Mode treats a listed session as running only when the
 * server says it is (#559): a stored row whose shell died with an earlier
 * server has no `exitedAt` but answers `live: false`, and is not offered in
 * the "Open Terminal Mode" picker.
 */

import { isLiveSession } from '@/lib/ui/terminal/mode-api'
import type { TerminalSessionMeta } from '@/lib/ui/terminal/mode-api'

jest.mock('@/lib/chat/patch-chat', () => ({ patchChat: jest.fn() }))

const base: TerminalSessionMeta = {
  id: 's-1',
  chatId: 'chat-1',
  shell: '/bin/zsh',
  cwd: '/tmp',
  startedAt: '2026-12-01T10:00:00.000Z',
  exitedAt: null,
}

describe('isLiveSession', () => {
  it('is false for a listed session the server is not running, even with no exitedAt', () => {
    expect(isLiveSession({ ...base, live: false })).toBe(false)
  })

  it('is true for a listed session the server is running', () => {
    expect(isLiveSession({ ...base, live: true })).toBe(true)
  })

  it('falls back to exitedAt when the answer carries no flag (a single session GET)', () => {
    expect(isLiveSession(base)).toBe(true)
    expect(isLiveSession({ ...base, exitedAt: '2026-12-01T11:00:00.000Z' })).toBe(false)
    expect(isLiveSession(null)).toBe(false)
  })
})
