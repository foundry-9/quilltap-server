/**
 * An undeclared `?action=` is a 400 on every verb of every route (#521).
 *
 * Over the whole registry, `checkDeclaredAction` answers an invented action
 * with the unknown-action 400 listing the verb's declared names, and passes
 * each declared one. End to end, three routes that used to run their default
 * for any action — `POST /api/v1/tags` created a tag, `PUT /api/v1/memories/[id]`
 * updated the memory, `POST /api/v1/system/backup` wrote a backup — now refuse
 * before their handler touches anything.
 */

jest.mock('@/lib/auth/session')
jest.mock('@/lib/repositories/factory')
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isReady: jest.fn().mockReturnValue(true),
    waitForReady: jest.fn().mockResolvedValue(true),
    getPhase: jest.fn().mockReturnValue('ready'),
    isPepperResolved: jest.fn().mockReturnValue(true),
    getPepperState: jest.fn().mockReturnValue('resolved'),
    isLockedMode: jest.fn().mockReturnValue(false),
    getStartupStop: jest.fn().mockReturnValue(null),
  },
}))

import { NextRequest } from 'next/server'
import { API, type ApiPath } from '@/lib/api/contract'
import { checkDeclaredAction } from '@/lib/api/contract/check'
import type { RouteSpec, VerbSpec } from '@/lib/api/contract/define'
import { getServerSession } from '@/lib/auth/session'
import { getRepositoriesSafe } from '@/lib/repositories/factory'

const INVENTED = 'zzz-invented-action'

function canonicalUrl(routePath: string): string {
  return `http://localhost${routePath.replace(/\[\[?(\.\.\.)?[^\]]+\]\]?/g, 'x')}`
}

describe('checkDeclaredAction over the registry', () => {
  const entries = (Object.keys(API) as ApiPath[]).flatMap((routePath) =>
    (Object.entries(API[routePath] as RouteSpec) as Array<[string, VerbSpec]>).map(([verb, spec]) => ({ routePath, verb, spec }))
  )

  it('covers every route and verb', () => {
    expect(entries.length).toBeGreaterThan(300)
  })

  it('refuses an invented action on every verb with the verb\'s declared names', () => {
    const problems: string[] = []
    for (const { routePath, verb, spec } of entries) {
      const check = checkDeclaredAction({ method: verb, url: `${canonicalUrl(routePath)}?action=${INVENTED}` })
      const declared = Object.keys(spec.actions ?? {})
      if (check.ok) {
        problems.push(`${verb} ${routePath}: passed`)
      } else if (
        check.status !== 400 ||
        check.body.error !== `Unknown action: ${INVENTED}` ||
        check.body.availableActions.join() !== declared.join()
      ) {
        problems.push(`${verb} ${routePath}: ${JSON.stringify(check.body)}`)
      }
    }
    expect(problems).toEqual([])
  })

  it('passes every declared action and a request with none', () => {
    const problems: string[] = []
    for (const { routePath, verb, spec } of entries) {
      if (!checkDeclaredAction({ method: verb, url: canonicalUrl(routePath) }).ok) problems.push(`${verb} ${routePath}: no action refused`)
      for (const action of Object.keys(spec.actions ?? {})) {
        const url = `${canonicalUrl(routePath)}?action=${encodeURIComponent(action)}`
        if (!checkDeclaredAction({ method: verb, url }).ok) problems.push(`${verb} ${routePath}?action=${action}: refused`)
      }
    }
    expect(problems).toEqual([])
  })

  it('checks HEAD as GET', () => {
    expect(checkDeclaredAction({ method: 'HEAD', url: 'http://localhost/api/v1/characters/c1?action=export' }).ok).toBe(true)
    expect(checkDeclaredAction({ method: 'HEAD', url: `http://localhost/api/v1/characters/c1?action=${INVENTED}` }).ok).toBe(false)
  })
})

describe('the routes that used to run their default for any action', () => {
  const repos = {
    users: { findById: jest.fn().mockResolvedValue({ id: 'u1' }) },
    tags: { create: jest.fn(), findByName: jest.fn(), findAll: jest.fn() },
    memories: { update: jest.fn(), findById: jest.fn(), updateForCharacter: jest.fn() },
  }

  beforeEach(() => {
    jest.clearAllMocks()
    jest.mocked(getServerSession).mockResolvedValue({ user: { id: 'u1' } } as never)
    jest.mocked(getRepositoriesSafe).mockResolvedValue(repos as never)
  })

  it('POST /api/v1/tags?action=zzz is a 400 and creates no tag', async () => {
    const { POST } = await import('@/app/api/v1/tags/route')
    const response = await POST(
      new NextRequest('http://localhost/api/v1/tags?action=zzz', { method: 'POST', body: JSON.stringify({ name: 'Merge' }) })
    )
    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toEqual({ error: 'Unknown action: zzz', availableActions: [] })
    expect(repos.tags.create).not.toHaveBeenCalled()
    expect(getRepositoriesSafe).not.toHaveBeenCalled()
  })

  it('PUT /api/v1/memories/m1?action=zzz is a 400 and updates nothing', async () => {
    const { PUT } = await import('@/app/api/v1/memories/[id]/route')
    const response = await PUT(
      new NextRequest('http://localhost/api/v1/memories/m1?action=zzz', { method: 'PUT', body: JSON.stringify({ content: 'x' }) }),
      { params: Promise.resolve({ id: 'm1' }) }
    )
    expect(response.status).toBe(400)
    expect(repos.memories.findById).not.toHaveBeenCalled()
    expect(repos.memories.update).not.toHaveBeenCalled()
    expect(getRepositoriesSafe).not.toHaveBeenCalled()
  })

  it('POST /api/v1/system/backup?action=zzz is a 400 and writes no backup', async () => {
    const { POST } = await import('@/app/api/v1/system/backup/route')
    const response = await POST(new NextRequest('http://localhost/api/v1/system/backup?action=zzz', { method: 'POST' }))
    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toEqual({ error: 'Unknown action: zzz', availableActions: [] })
    expect(getRepositoriesSafe).not.toHaveBeenCalled()
  })
})
