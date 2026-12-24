/**
 * Quick-hide's rules: the menu's tags, the stored selection, and what hides a
 * thing or a chat.
 */

import {
  isChatHidden,
  isHiddenByTags,
  pruneHiddenTags,
  tagIdSetCodec,
  toQuickHideTags,
} from '@/lib/ui/quick-hide'

describe('the stored selection', () => {
  it('round-trips the hidden ids and drops what is not a string', () => {
    const raw = tagIdSetCodec.serialize(new Set(['a', 'b']))
    expect(raw).toBe('["a","b"]')
    expect([...tagIdSetCodec.parse(raw)!]).toEqual(['a', 'b'])
    expect([...tagIdSetCodec.parse('["a",3,null]')!]).toEqual(['a'])
  })

  it('ignores a value of the wrong shape', () => {
    expect(tagIdSetCodec.parse('{"a":true}')).toBeUndefined()
  })

  it('loses the tags no longer on the menu, keeping the set when none left', () => {
    const hidden = new Set(['a', 'b'])
    expect([...pruneHiddenTags(hidden, [{ id: 'b' }, { id: 'c' }])]).toEqual(['b'])
    expect(pruneHiddenTags(hidden, [{ id: 'a' }, { id: 'b' }])).toBe(hidden)
  })
})

describe('toQuickHideTags', () => {
  it('lists only the tags marked for the menu, as id and name', () => {
    const tags = [
      { id: '1', name: 'Work', quickHide: true, extra: 1 },
      { id: '2', name: 'Play', quickHide: false },
      { id: '3', name: 'Rest' },
    ]
    expect(toQuickHideTags(tags)).toEqual([{ id: '1', name: 'Work' }])
  })
})

describe('isHiddenByTags', () => {
  it('hides what carries any hidden tag', () => {
    const hidden = new Set(['b'])
    expect(isHiddenByTags(hidden, ['a', null, 'b'])).toBe(true)
    expect(isHiddenByTags(hidden, ['a', undefined])).toBe(false)
    expect(isHiddenByTags(hidden, [])).toBe(false)
    expect(isHiddenByTags(hidden, undefined)).toBe(false)
  })
})

describe('isChatHidden', () => {
  const none = new Set<string>()

  it('hides by a character tag whatever the danger toggle says', () => {
    const chat = { characterTags: ['t'], conciergeState: 'locked' as const }
    expect(isChatHidden(chat, { tagIds: new Set(['t']), dangerousChats: false })).toBe(true)
  })

  it('hides only the Unmoderated chat under Dangerous Chats', () => {
    const hiding = { tagIds: none, dangerousChats: true }
    expect(isChatHidden({ conciergeState: 'unmoderated' }, hiding)).toBe(true)
    expect(isChatHidden({ conciergeState: 'moderated' }, hiding)).toBe(false)
    expect(isChatHidden({ conciergeState: 'locked' }, hiding)).toBe(false)
    expect(isChatHidden({}, hiding)).toBe(false)
  })

  it('hides nothing while the toggle is off', () => {
    expect(isChatHidden({ conciergeState: 'unmoderated' }, { tagIds: none, dangerousChats: false })).toBe(false)
  })
})
