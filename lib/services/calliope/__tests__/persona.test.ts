/**
 * @jest-environment node
 *
 * Calliope works only through her tools, so she never runs on a connection
 * profile with tool use switched off: her engine setting is passed over when
 * it names one, her fallback looks for a profile that allows tools, and
 * `consoleProfileRefusal` refuses the rest.
 */

// ── Subject ─────────────────────────────────────────────────────────────────
import { CALLIOPE_PERSONA, resolveCalliopeConnectionProfile } from '../persona'

// ── Mocks ─────────────────────────────────────────────────────────────────
jest.mock('@/lib/instance-settings', () => ({
  getCalliopeSettings: jest.fn(),
}))
jest.mock('@/lib/services/console-engine/engine', () => {
  const actual = jest.requireActual('@/lib/services/console-engine/engine')
  return {
    consoleProfileRefusal: actual.consoleProfileRefusal,
    resolveConsoleConnectionProfile: actual.resolveConsoleConnectionProfile,
    runConsoleTurn: jest.fn(),
  }
})

import { getCalliopeSettings } from '@/lib/instance-settings'
import { consoleProfileRefusal } from '@/lib/services/console-engine/engine'

const USER = 'user-1'
const NO_TOOLS = { id: 'plain', userId: USER, allowToolUse: false }
const WITH_TOOLS = { id: 'tools', userId: USER, allowToolUse: true }
const HERS = { id: 'hers', userId: USER, allowToolUse: true }

function makeRepos(opts: { byId?: Record<string, unknown>; defaultProfile?: unknown; all?: unknown[] }) {
  return {
    connections: {
      findById: jest.fn(async (id: string) => opts.byId?.[id] ?? null),
      findDefault: jest.fn().mockResolvedValue(opts.defaultProfile ?? null),
      findByUserId: jest.fn().mockResolvedValue(opts.all ?? []),
    },
  }
}

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(getCalliopeSettings).mockResolvedValue({ connectionProfileId: null } as never)
})

describe('Calliope runs only on tool-enabled profiles', () => {
  it('requires tools', () => {
    expect(CALLIOPE_PERSONA.requiresTools).toBe(true)
    expect(consoleProfileRefusal(CALLIOPE_PERSONA, NO_TOOLS as never)).toMatch(/Calliope.*tool use switched off/)
    expect(consoleProfileRefusal(CALLIOPE_PERSONA, WITH_TOOLS as never)).toBeNull()
  })

  it('uses her setting when it names a tool-enabled profile', async () => {
    jest.mocked(getCalliopeSettings).mockResolvedValue({ connectionProfileId: 'hers' } as never)
    const repos = makeRepos({ byId: { hers: HERS }, defaultProfile: WITH_TOOLS })
    expect((await resolveCalliopeConnectionProfile(repos as never, USER, null))?.id).toBe('hers')
  })

  it('passes over her setting when it names a no-tools profile', async () => {
    jest.mocked(getCalliopeSettings).mockResolvedValue({ connectionProfileId: 'plain' } as never)
    const repos = makeRepos({ byId: { plain: NO_TOOLS }, defaultProfile: WITH_TOOLS })
    expect((await resolveCalliopeConnectionProfile(repos as never, USER, null))?.id).toBe('tools')
  })

  it('passes over a no-tools default for the first profile that allows tools', async () => {
    const repos = makeRepos({ defaultProfile: NO_TOOLS, all: [NO_TOOLS, WITH_TOOLS] })
    expect((await resolveCalliopeConnectionProfile(repos as never, USER, null))?.id).toBe('tools')
  })

  it('returns the no-tools default when nothing allows tools, to be refused', async () => {
    const repos = makeRepos({ defaultProfile: NO_TOOLS, all: [NO_TOOLS] })
    const profile = await resolveCalliopeConnectionProfile(repos as never, USER, null)
    expect(profile?.id).toBe('plain')
    expect(consoleProfileRefusal(CALLIOPE_PERSONA, profile as never)).not.toBeNull()
  })
})
