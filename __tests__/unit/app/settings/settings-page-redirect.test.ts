/**
 * The old `/settings` address redirects into the workspace's Settings tab and
 * carries every deep-link param with it, `kind` included: a toolbar chip's
 * link (`/settings?section=tasks-queue&kind=image`) must still open the Tasks
 * Queue filtered when it is followed as a full page load.
 */

jest.mock('next/navigation', () => ({
  redirect: jest.fn(() => {
    // Next's redirect throws NEXT_REDIRECT; callers rely on it never returning.
    throw new Error('NEXT_REDIRECT')
  }),
}))

import SettingsPage from '@/app/settings/page'
import { redirect } from 'next/navigation'
import { tasksQueueHref } from '@/lib/settings/hrefs'

const mockRedirect = redirect as unknown as jest.Mock

/** Run the page and hand back the query it redirected with. */
async function redirectedQuery(searchParams: Record<string, string>): Promise<URLSearchParams> {
  await expect(SettingsPage({ searchParams: Promise.resolve(searchParams) })).rejects.toThrow('NEXT_REDIRECT')
  const target = mockRedirect.mock.calls[0][0] as string
  expect(target.startsWith('/workspace?')).toBe(true)
  return new URLSearchParams(target.split('?')[1])
}

beforeEach(() => {
  jest.clearAllMocks()
})

describe('the /settings redirect', () => {
  it('carries kind beside section', async () => {
    const query = await redirectedQuery({ section: 'tasks-queue', kind: 'image' })

    expect(query.get('open')).toBe('settings')
    expect(query.get('section')).toBe('tasks-queue')
    expect(query.get('kind')).toBe('image')
  })

  it('carries every param a chip link holds', async () => {
    const link = new URL(tasksQueueHref('memory'), 'http://localhost')
    const query = await redirectedQuery(Object.fromEntries(link.searchParams))

    for (const [key, value] of link.searchParams) {
      expect(query.get(key)).toBe(value)
    }
  })

  it('still carries the older params and adds no empty kind', async () => {
    const query = await redirectedQuery({ group: 'ai', section: 'profiles', provider: 'openai', q: 'key' })

    expect(query.get('group')).toBe('ai')
    expect(query.get('section')).toBe('profiles')
    expect(query.get('provider')).toBe('openai')
    expect(query.get('q')).toBe('key')
    expect(query.has('kind')).toBe(false)
  })
})
