/**
 * @jest-environment node
 *
 * `findToolEnabledProfile`: the fallback profile of a tool-driven surface is
 * the default only if it allows tools, else the first profile that does.
 * `profileAllowsTools` is the rule; `findToolEnabledProfileOrDefault` is the
 * consoles' last resort; `resolveConsolePinnedProfile` is what their routes
 * pin.
 */

import {
  findToolEnabledProfile,
  findToolEnabledProfileOrDefault,
  profileAllowsTools,
} from '../tool-profile'
import { resolveConsolePinnedProfile } from '../engine'

const NO_TOOLS = { id: 'plain', userId: 'user-1', allowToolUse: false }
const WITH_TOOLS = { id: 'tools', userId: 'user-1', allowToolUse: true }

function makeRepos(defaultProfile: unknown, all: unknown[]) {
  return {
    connections: {
      findDefault: jest.fn().mockResolvedValue(defaultProfile),
      findByUserId: jest.fn().mockResolvedValue(all),
    },
  }
}

describe('findToolEnabledProfile', () => {
  it('returns the default profile when it allows tools, without listing the rest', async () => {
    const repos = makeRepos(WITH_TOOLS, [])
    expect((await findToolEnabledProfile(repos as never, 'user-1'))?.id).toBe('tools')
    expect(repos.connections.findByUserId).not.toHaveBeenCalled()
  })

  it('treats a profile that does not say as tool-enabled', async () => {
    const repos = makeRepos({ id: 'legacy', userId: 'user-1' }, [])
    expect((await findToolEnabledProfile(repos as never, 'user-1'))?.id).toBe('legacy')
  })

  it('passes over a no-tools default for the first profile that allows tools', async () => {
    const repos = makeRepos(NO_TOOLS, [NO_TOOLS, WITH_TOOLS])
    expect((await findToolEnabledProfile(repos as never, 'user-1'))?.id).toBe('tools')
  })

  it('looks past a missing default', async () => {
    const repos = makeRepos(null, [WITH_TOOLS])
    expect((await findToolEnabledProfile(repos as never, 'user-1'))?.id).toBe('tools')
  })

  it('returns null when no profile allows tools', async () => {
    const repos = makeRepos(NO_TOOLS, [NO_TOOLS])
    expect(await findToolEnabledProfile(repos as never, 'user-1')).toBeNull()
  })
})

describe('profileAllowsTools', () => {
  it('is false only for a profile that switches tool use off', () => {
    expect(profileAllowsTools({ allowToolUse: false })).toBe(false)
    expect(profileAllowsTools({ allowToolUse: true })).toBe(true)
    expect(profileAllowsTools({} as never)).toBe(true)
  })
})

describe('findToolEnabledProfileOrDefault', () => {
  it('prefers a tool-enabled profile', async () => {
    const repos = makeRepos(NO_TOOLS, [NO_TOOLS, WITH_TOOLS])
    expect((await findToolEnabledProfileOrDefault(repos as never, 'user-1'))?.id).toBe('tools')
  })

  it('returns the no-tools default when nothing allows tools, to be refused', async () => {
    const repos = makeRepos(NO_TOOLS, [NO_TOOLS])
    expect((await findToolEnabledProfileOrDefault(repos as never, 'user-1'))?.id).toBe('plain')
  })

  it('returns null with no profiles at all', async () => {
    const repos = makeRepos(null, [])
    expect(await findToolEnabledProfileOrDefault(repos as never, 'user-1')).toBeNull()
  })
})

describe('resolveConsolePinnedProfile', () => {
  const persona = {
    label: 'Test Console',
    requiresTools: true,
    defaultConnectionProfile: jest.fn(),
  }
  const reposWith = (byId: Record<string, unknown>) => ({
    connections: { findById: jest.fn(async (id: string) => byId[id] ?? null) },
  })

  beforeEach(() => {
    persona.defaultConnectionProfile.mockReset()
  })

  it('pins the profile asked for when the user owns it and it allows tools', async () => {
    const result = await resolveConsolePinnedProfile(persona, reposWith({ tools: WITH_TOOLS }) as never, 'user-1', 'tools')
    expect(result).toEqual({ ok: true, profile: WITH_TOOLS })
    expect(persona.defaultConnectionProfile).not.toHaveBeenCalled()
  })

  it('refuses a profile that is missing or another user\'s', async () => {
    const theirs = { ...WITH_TOOLS, userId: 'someone-else' }
    for (const id of ['gone', 'theirs']) {
      const result = await resolveConsolePinnedProfile(persona, reposWith({ theirs }) as never, 'user-1', id, { noProfileMessage: 'none' })
      expect(result).toEqual({ ok: false, message: 'Connection profile not found' })
    }
  })

  it('refuses a profile with tool use switched off with the console\'s own sentence', async () => {
    const result = await resolveConsolePinnedProfile(persona, reposWith({ plain: NO_TOOLS }) as never, 'user-1', 'plain')
    expect(result.ok).toBe(false)
    expect(!result.ok && result.message).toMatch(/^The Test Console does its work with tools.*tool use switched off/)
  })

  it('falls back on the persona\'s profile when none is asked for', async () => {
    persona.defaultConnectionProfile.mockResolvedValue(WITH_TOOLS)
    const result = await resolveConsolePinnedProfile(persona, reposWith({}) as never, 'user-1', undefined, { noProfileMessage: 'none' })
    expect(result).toEqual({ ok: true, profile: WITH_TOOLS })
  })

  it('answers with the fallback\'s sentence when there is nothing to fall back on', async () => {
    persona.defaultConnectionProfile.mockResolvedValue(null)
    const result = await resolveConsolePinnedProfile(persona, reposWith({}) as never, 'user-1', null, { noProfileMessage: 'Establish one first.' })
    expect(result).toEqual({ ok: false, message: 'Establish one first.' })
  })

  it('refuses a no-tools fallback', async () => {
    persona.defaultConnectionProfile.mockResolvedValue(NO_TOOLS)
    const result = await resolveConsolePinnedProfile(persona, reposWith({}) as never, 'user-1', undefined, { noProfileMessage: 'none' })
    expect(result.ok).toBe(false)
  })

  it('never falls back without a fallback (a model switch must name a profile)', async () => {
    const result = await resolveConsolePinnedProfile(persona, reposWith({}) as never, 'user-1', undefined)
    expect(result).toEqual({ ok: false, message: 'Connection profile not found' })
    expect(persona.defaultConnectionProfile).not.toHaveBeenCalled()
  })
})
