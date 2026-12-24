/**
 * A Foundry subsystem as the active theme shows it.
 */

import { CHILD_SUBSYSTEM_IDS, DEFAULT_SUBSYSTEM_DEFINITIONS } from '@/lib/foundry/subsystem-defaults'
import { resolveAllSubsystemInfo, resolveSubsystemInfo, subsystemBackgroundStyle } from '@/lib/ui/theme/subsystem-info'

const defaults = DEFAULT_SUBSYSTEM_DEFINITIONS.aurora

describe('resolveSubsystemInfo', () => {
  it('is the default with no theme override', () => {
    for (const subsystems of [null, undefined, {}, { salon: { name: 'Parlour' } } as Record<string, { name: string }>]) {
      expect(resolveSubsystemInfo('aurora', subsystems)).toEqual(defaults)
    }
  })

  it('takes each overridden field and keeps the rest', () => {
    expect(
      resolveSubsystemInfo('aurora', {
        aurora: { name: 'Dawn', description: 'Faces', thumbnail: '/t.png', backgroundImage: '/b.png' },
      }),
    ).toEqual({ ...defaults, name: 'Dawn', description: 'Faces', thumbnail: '/t.png', backgroundImage: '/b.png' })
    expect(resolveSubsystemInfo('aurora', { aurora: {} })).toEqual(defaults)
  })

  it("shows no image where the theme says 'none'", () => {
    const got = resolveSubsystemInfo('aurora', { aurora: { thumbnail: 'none', backgroundImage: 'none' } })
    expect([got.thumbnail, got.backgroundImage]).toEqual(['', ''])
  })
})

describe('resolveAllSubsystemInfo', () => {
  it('resolves the hub cards in their order, overrides included', () => {
    const all = resolveAllSubsystemInfo({ aurora: { name: 'Dawn' } })
    expect(all.map((s) => s.id)).toEqual([...CHILD_SUBSYSTEM_IDS])
    expect(all.find((s) => s.id === 'aurora')?.name).toBe('Dawn')
  })
})

describe('subsystemBackgroundStyle', () => {
  it('sets the story background, or nothing for no image', () => {
    expect(subsystemBackgroundStyle('/b.png')).toEqual({ '--story-background-url': 'url(/b.png)' })
    expect(subsystemBackgroundStyle('')).toBeUndefined()
  })
})
