/**
 * Which connection profile an agent run starts on (`pickToolProfileId`):
 * the preferred profile when the list holds it (whether or not it can use
 * tools), else the default if it can use tools, else the first that can,
 * else the first profile, else ''. Pinned before the default pick moved onto
 * `pickProfileId` (profile-kernel spec §5.9); the answers must not change.
 */

import { pickToolProfileId } from '@/components/agent-stream/pick-tool-profile'

const p = (id: string, isDefault: boolean, allowToolUse: boolean) => ({ id, isDefault, allowToolUse })

describe('pickToolProfileId', () => {
  it('takes the preferred profile when the list holds it, tools or not', () => {
    const profiles = [p('a', true, true), p('b', false, false)]
    expect(pickToolProfileId(profiles, 'b')).toBe('b')
    expect(pickToolProfileId(profiles, 'a')).toBe('a')
  })

  it('ignores a preferred id the list does not hold', () => {
    expect(pickToolProfileId([p('a', false, false), p('b', true, true)], 'gone')).toBe('b')
  })

  it('takes the default when it can use tools', () => {
    expect(pickToolProfileId([p('a', false, true), p('b', true, true)])).toBe('b')
  })

  it('passes over a default that cannot use tools for the first that can', () => {
    expect(pickToolProfileId([p('a', true, false), p('b', false, false), p('c', false, true)])).toBe('c')
  })

  it('takes the first default that can use tools when two are marked', () => {
    expect(pickToolProfileId([p('a', true, false), p('b', false, true), p('c', true, true)])).toBe('c')
  })

  it('falls to the first profile when none can use tools', () => {
    expect(pickToolProfileId([p('a', false, false), p('b', true, false)])).toBe('a')
  })

  it('answers an empty string for an empty list', () => {
    expect(pickToolProfileId([])).toBe('')
    expect(pickToolProfileId([], 'a')).toBe('')
  })

  it('treats a missing flag as false', () => {
    expect(pickToolProfileId([{ id: 'a', isDefault: true }, { id: 'b', allowToolUse: true }])).toBe('b')
  })
})
