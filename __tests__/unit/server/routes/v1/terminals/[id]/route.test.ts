/**
 * One terminal session's route, through the real middleware: reading a live or
 * an ended session, its three actions, and its deletion.
 */

import { DELETE, GET, POST } from '@/server/routes/v1/terminals/[id]/route'
import { getServerSession } from '@/lib/auth/session'
import { getRepositories, getRepositoriesSafe } from '@/lib/repositories/factory'
import { ptyManager } from '@/lib/terminal/pty-manager'

jest.mock('@/lib/terminal/pty-manager', () => ({
  ptyManager: { get: jest.fn(), getRingBuffer: jest.fn(), terminate: jest.fn(), kill: jest.fn(), write: jest.fn() },
}))

const pty = jest.mocked(ptyManager)
const sessions = { findById: jest.fn(), delete: jest.fn() }
const params = { params: Promise.resolve({ id: 'term-1' }) }
const request = (method: string, query = '', body?: unknown) =>
  new Request(`http://localhost/api/v1/terminals/term-1${query}`, {
    method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(getServerSession).mockResolvedValue({ user: { id: 'u1' } } as never)
  const repos = { users: { findById: async () => ({ id: 'u1' }) }, terminalSessions: sessions } as never
  jest.mocked(getRepositories).mockReturnValue(repos)
  jest.mocked(getRepositoriesSafe).mockResolvedValue(repos)
})

it('reads a live session with its output, an ended one from its row, and says 404 for neither', async () => {
  pty.get.mockReturnValueOnce({ meta: { id: 'term-1', exitedAt: null } } as never)
  pty.getRingBuffer.mockReturnValue('$ ls')
  expect(await (await GET(request('GET'), params)).json()).toEqual({ session: { id: 'term-1', exitedAt: null }, ringBuffer: '$ ls' })
  expect(sessions.findById).not.toHaveBeenCalled()

  sessions.findById.mockResolvedValueOnce({ id: 'term-1', exitCode: 0, createdAt: 'a', updatedAt: 'b' }).mockResolvedValueOnce(null)
  expect(await (await GET(request('GET'), params)).json()).toEqual({ session: { id: 'term-1', exitCode: 0 }, ringBuffer: null })
  expect((await GET(request('GET'), params)).status).toBe(404)
})

it('kills, signals and writes, each to its own session', async () => {
  expect((await POST(request('POST', '?action=kill'), params)).status).toBe(200)
  expect(pty.terminate).toHaveBeenCalledWith('term-1')
  expect((await POST(request('POST', '?action=signal', { signal: 'SIGINT' }), params)).status).toBe(200)
  expect(pty.kill).toHaveBeenCalledWith('term-1', 'SIGINT')
  pty.write.mockReturnValueOnce(true).mockReturnValueOnce(false)
  expect((await POST(request('POST', '?action=write', { data: 'ls\n' }), params)).status).toBe(200)
  expect(pty.write).toHaveBeenCalledWith('term-1', 'ls\n')
  expect((await POST(request('POST', '?action=write', { data: 'ls\n' }), params)).status).toBe(404)
})

it('refuses a signal it does not offer, and a POST with no action', async () => {
  expect((await POST(request('POST', '?action=signal', { signal: 'SIGKILL' }), params)).status).toBe(400)
  expect((await POST(request('POST'), params)).status).toBe(400)
  expect(pty.kill).not.toHaveBeenCalled()
  expect(pty.terminate).not.toHaveBeenCalled()
})

it('ends a live session and deletes its row, and does neither for an unknown action or session', async () => {
  pty.get.mockReturnValue({ meta: {} } as never)
  expect((await DELETE(request('DELETE', '?action=pause'), params)).status).toBe(400)
  pty.get.mockReturnValueOnce(undefined as never)
  expect((await DELETE(request('DELETE'), params)).status).toBe(404)
  expect(pty.terminate).not.toHaveBeenCalled()
  expect(sessions.delete).not.toHaveBeenCalled()

  expect((await DELETE(request('DELETE'), params)).status).toBe(200)
  expect(pty.terminate).toHaveBeenCalledWith('term-1')
  expect(sessions.delete).toHaveBeenCalledWith('term-1')
})
