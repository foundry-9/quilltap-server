/**
 * The text-replacement rules' routes, through the real middleware: what is
 * refused changes nothing, a clash is a 409, and an unknown action on DELETE
 * is never a deletion.
 */

import { POST } from '@/server/routes/v1/settings/text-replacements/route'
import { DELETE, PATCH } from '@/server/routes/v1/settings/text-replacements/[id]/route'
import { getServerSession } from '@/lib/auth/session'
import { TextReplacementRuleConflictError } from '@/lib/database/repositories/text-replacement-rules.repository'
import { getRepositories, getRepositoriesSafe } from '@/lib/repositories/factory'

jest.mock('@/lib/database/repositories', () => ({ getRepositories: () => jest.requireMock<typeof import('@/lib/repositories/factory')>('@/lib/repositories/factory').getRepositories() }))

const rules = { create: jest.fn(), bulkReplace: jest.fn(), update: jest.fn(), delete: jest.fn() }
const URL_ = 'http://localhost/api/v1/settings/text-replacements'
const send = (method: string, url: string, body?: unknown) =>
  new Request(url, { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
const one = { params: Promise.resolve({ id: 'rule-1' }) }

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(getServerSession).mockResolvedValue({ user: { id: 'u1' } } as never)
  const repos = { users: { findById: async () => ({ id: 'u1' }) }, textReplacementRules: rules } as never
  jest.mocked(getRepositories).mockReturnValue(repos)
  jest.mocked(getRepositoriesSafe).mockResolvedValue(repos)
})

it('creates a rule with its defaults, and says 409 for one that clashes', async () => {
  rules.create.mockImplementation(async (rule: object) => ({ id: 'rule-1', ...rule }))
  const made = await POST(send('POST', URL_, { fromText: 'teh', toText: 'the' }))
  expect(made.status).toBe(201)
  expect(rules.create).toHaveBeenCalledWith({ fromText: 'teh', toText: 'the', caseSensitive: false, enabled: true, sortOrder: 0 })

  rules.create.mockRejectedValue(new TextReplacementRuleConflictError('teh', false))
  expect((await POST(send('POST', URL_, { fromText: 'teh', toText: 'the' }))).status).toBe(409)
})

it('replaces the whole list, or nothing when one rule in it is bad', async () => {
  const good = { fromText: 'teh', toText: 'the' }
  const refused = await POST(send('POST', `${URL_}?action=bulk-replace`, { rules: [good, { fromText: ' adn', toText: 'and' }] }))
  expect(refused.status).toBe(400)
  expect((await refused.json()).error).toContain('Invalid rule at index 1: fromText')
  expect((await POST(send('POST', `${URL_}?action=bulk-replace`, { rule: good }))).status).toBe(400)
  expect(rules.bulkReplace).not.toHaveBeenCalled()

  rules.bulkReplace.mockImplementation(async (list: object[]) => list)
  const done = await POST(send('POST', `${URL_}?action=bulk-replace`, { rules: [good] }))
  expect(await done.json()).toMatchObject({ count: 1, rules: [good] })
  expect(rules.create).not.toHaveBeenCalled()
})

it('patches only what it is sent', async () => {
  rules.update.mockResolvedValueOnce({ id: 'rule-1', enabled: false }).mockResolvedValueOnce(null)
  expect((await PATCH(send('PATCH', `${URL_}/rule-1`, { enabled: false }), one)).status).toBe(200)
  expect(rules.update).toHaveBeenCalledWith('rule-1', { enabled: false })
  expect((await PATCH(send('PATCH', `${URL_}/rule-1`, { enabled: true }), one)).status).toBe(404)
  expect((await PATCH(send('PATCH', `${URL_}/rule-1`, { toText: '' }), one)).status).toBe(400)
  expect(rules.update).toHaveBeenCalledTimes(2)
})

it('deletes a rule, and nothing for an action it does not know', async () => {
  expect((await DELETE(send('DELETE', `${URL_}/rule-1?action=disable`), one)).status).toBe(400)
  expect(rules.delete).not.toHaveBeenCalled()
  rules.delete.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
  expect((await DELETE(send('DELETE', `${URL_}/rule-1`), one)).status).toBe(204)
  expect((await DELETE(send('DELETE', `${URL_}/rule-1`), one)).status).toBe(404)
})
