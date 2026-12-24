/**
 * The group list and group page: member counts, the edit form, the body a save
 * sends, the Members card's line and the delete question.
 */

import {
  deleteGroupQuestion,
  groupMembersDescription,
  groupUpdateBody,
  toGroupForm,
  withMemberCount,
  type Group,
} from '@/lib/groups/group-page'

const group: Group = { id: 'g1', name: 'The Rowing Club', createdAt: '2026-01-01', updatedAt: '2026-01-01' }
const empty = { name: '', description: '', instructions: '', color: '', icon: '', iconSvg: '' }

describe('group page', () => {
  it('takes the member count from _count, else nought', () => {
    const rows = withMemberCount([{ ...group, _count: { members: 3 } }, group])
    expect(rows.map((r) => r.memberCount)).toEqual([3, 0])
  })

  it('fills the form from a group, blanks where unset', () => {
    expect(toGroupForm(null)).toEqual(empty)
    expect(toGroupForm({ ...group, description: null })).toEqual({ ...empty, name: 'The Rowing Club' })
    const full = { name: 'N', description: 'D', instructions: 'I', color: '#123456', icon: 'oar', iconSvg: '<svg/>' }
    expect(toGroupForm({ ...group, ...full })).toEqual(full)
  })

  it('sends a cleared field as null and trims the glyph', () => {
    expect(groupUpdateBody({ ...empty, name: 'Rowers' })).toEqual({
      name: 'Rowers',
      description: null,
      instructions: null,
      color: null,
      icon: null,
      iconSvg: null,
    })
    expect(groupUpdateBody({ ...empty, iconSvg: '   ' }).iconSvg).toBeNull()
    expect(
      groupUpdateBody({ name: 'N', description: 'D', instructions: 'I', color: 'red', icon: 'oar', iconSvg: ' <svg/> ' }),
    ).toEqual({ name: 'N', description: 'D', instructions: 'I', color: 'red', icon: 'oar', iconSvg: '<svg/>' })
  })

  it('counts members and, when some are archived, who can speak', () => {
    const a = { id: 'a', name: 'Ottoline' }
    const b = { id: 'b', name: 'Percival', archivedAt: '2026-02-02' }
    expect(groupMembersDescription([])).toBe('0 members')
    expect(groupMembersDescription([a])).toBe('1 member')
    expect(groupMembersDescription([a, b])).toBe('2 members / 1 can speak (1 archived)')
  })

  it('names the group it asks to delete (#272)', () => {
    expect(deleteGroupQuestion('g1', [group])).toBe('Shall the group "The Rowing Club" be dissolved? This cannot be undone.')
    expect(deleteGroupQuestion('gone', [group])).toContain('"this group"')
  })
})
