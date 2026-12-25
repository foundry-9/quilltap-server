/**
 * GET /api/v1/terminals?chatId= lists a chat's stored terminal sessions, each
 * with `live`: true while this server's PTY manager is running it (#559). A
 * stored row whose shell died with an earlier server process still has
 * `exitedAt: null`, so `live` is what tells it from a running one.
 *
 * The middleware is replaced with a pass-through; the PTY manager and the
 * repositories are stand-ins.
 */

import { GET } from '@/server/routes/v1/terminals/route'
import { getRepositories } from '@/lib/repositories/factory'
import { ptyManager } from '@/lib/terminal/pty-manager'

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  }
  logger.child = jest.fn(() => logger)
  return { logger }
})

jest.mock('@/lib/api/middleware', () => ({
  createContextHandler:
    (handler: (req: unknown, ctx: unknown) => Promise<unknown>) =>
    async (req: unknown) =>
      handler(req, { user: { id: 'user-1' } }),
}))

jest.mock('@/lib/terminal/pty-manager', () => ({
  ptyManager: { get: jest.fn(), list: jest.fn(), spawn: jest.fn() },
}))

jest.mock('@/lib/services/ariel-notifications', () => ({
  postArielSessionOpenedAnnouncement: jest.fn(),
}))

const CHAT_ID = 'chat-1'

function row(id: string, exitedAt: string | null) {
  return {
    id,
    chatId: CHAT_ID,
    label: null,
    shell: '/bin/zsh',
    cwd: '/tmp',
    startedAt: '2026-12-01T10:00:00.000Z',
    exitedAt,
    exitCode: exitedAt ? 0 : null,
    transcriptPath: null,
    cols: 80,
    rows: 24,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
  }
}

const mockFindByChatId = jest.fn()

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(getRepositories).mockReturnValue({
    terminalSessions: { findByChatId: mockFindByChatId },
  } as never)
})

const list = async (chatId: string | null) => {
  const url = new URL('http://localhost/api/v1/terminals')
  if (chatId) url.searchParams.set('chatId', chatId)
  const res = (await GET({ url: url.href } as never)) as Response
  return { status: res.status, body: await res.json() }
}

describe('GET /api/v1/terminals (#559)', () => {
  it('answers the stored sessions, each flagged live only while the PTY manager runs it', async () => {
    mockFindByChatId.mockResolvedValue([
      row('running', null),
      row('orphaned', null), // died with an earlier server: no PTY here
      row('exited-but-watched', '2026-12-01T11:00:00.000Z'),
      row('closed', '2026-12-01T09:00:00.000Z'),
    ])
    jest.mocked(ptyManager.get).mockImplementation(((id: string) => {
      if (id === 'running') return { meta: { ...row('running', null) } }
      // An exited session stays in the map while a subscriber still watches it.
      if (id === 'exited-but-watched') return { meta: { ...row('exited-but-watched', '2026-12-01T11:00:00.000Z') } }
      return undefined
    }) as never)

    const { status, body } = await list(CHAT_ID)

    expect(status).toBe(200)
    expect(mockFindByChatId).toHaveBeenCalledWith(CHAT_ID)
    expect(body.sessions.map((s: { id: string; live: boolean }) => [s.id, s.live])).toEqual([
      ['running', true],
      ['orphaned', false],
      ['exited-but-watched', false],
      ['closed', false],
    ])
    // The stored fields come through unchanged beside the flag.
    expect(body.sessions[0]).toMatchObject({ id: 'running', chatId: CHAT_ID, shell: '/bin/zsh', exitedAt: null })
  })

  it('does not list a live session whose stored row is gone (a DELETE while its shell exits)', async () => {
    mockFindByChatId.mockResolvedValue([])
    jest.mocked(ptyManager.list).mockReturnValue([{ ...row('deleted', null) }] as never)
    jest.mocked(ptyManager.get).mockReturnValue({ meta: { ...row('deleted', null) } } as never)

    const { body } = await list(CHAT_ID)

    expect(body.sessions).toEqual([])
  })

  it('needs a chatId', async () => {
    const { status } = await list(null)
    expect(status).toBe(400)
  })
})
