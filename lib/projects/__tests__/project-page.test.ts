import {
  PROJECT_SETTING_SAVES,
  allProjectCards,
  disabledToolSummary,
  nextProjectChatsOffset,
  projectChatCard,
  projectChatTagIds,
  projectHeaderPatch,
  projectVisitedKey,
  rosterCandidates,
  visibleRoster,
  withProjectCounts,
  type Project,
  type ProjectChat,
  type ProjectSummaryRow,
} from '../project-page'

const nobodyHidden = () => false

describe('lib/projects/project-page', () => {
  it('lifts the counts out of _count, and reads a missing one as none', () => {
    const rows = [{ id: 'a', _count: { chats: 2, files: 3, characters: 4 } }, { id: 'b' }] as ProjectSummaryRow[]
    expect(withProjectCounts(rows)).toEqual([
      expect.objectContaining({ id: 'a', chatCount: 2, fileCount: 3, characterCount: 4 }),
      expect.objectContaining({ id: 'b', chatCount: 0, fileCount: 0, characterCount: 0 }),
    ])
  })

  it('sends a cleared header field as null', () => {
    expect(projectHeaderPatch({ name: 'Kites', description: '', icon: ' ', iconSvg: ' <svg/> ' })).toEqual({
      name: 'Kites',
      description: null,
      icon: null,
      iconSvg: '<svg/>',
    })
  })

  it('names each of a tri-state setting’s three outcomes', () => {
    const said = [null, true, false].map((value) => PROJECT_SETTING_SAVES.agentMode(value).success)
    expect(said).toEqual([
      'Agent mode set to inherit from global/character',
      'Agent mode enabled by default for project',
      'Agent mode disabled by default for project',
    ])
    expect(PROJECT_SETTING_SAVES.answerConfirmation('OFF')).toMatchObject({
      patch: { answerConfirmationOverride: 'OFF' },
      success: 'Answer confirmation disabled by default for project',
    })
  })

  it('words the roster switch by what was saved', () => {
    const { success } = PROJECT_SETTING_SAVES.allowAnyCharacter(true)
    expect(typeof success === 'function' && success({ allowAnyCharacter: false } as Project)).toBe(
      'Only roster characters may use the project files and wardrobe',
    )
  })

  it('counts the disabled tools and groups', () => {
    expect(disabledToolSummary(0, 0)).toBe('All tools enabled')
    expect(disabledToolSummary(1, 2)).toBe('1 tool disabled, 2 groups disabled')
    expect(disabledToolSummary(0, 1)).toBe('1 group disabled')
  })

  it('shows a repeated roster entry once, and none that is hidden', () => {
    const roster = [
      { id: 'a', name: 'Ada', chatCount: 0 },
      { id: 'a', name: 'Ada', chatCount: 0 },
      { id: 'b', name: 'Bertram', chatCount: 0, tags: ['secret'] },
    ]
    expect(visibleRoster(roster, (tags) => tags.includes('secret')).map((one) => one.id)).toEqual(['a'])
  })

  it('offers those not on the roster, by name or title, in name order', () => {
    const cast = [
      { id: 'c', name: 'Cornelius', title: 'Pilot' },
      { id: 'b', name: 'Bertram' },
      { id: 'a', name: 'Ada' },
    ]
    const roster = [{ id: 'a', name: 'Ada', chatCount: 0 }]
    expect(rosterCandidates(cast, roster, '', nobodyHidden).map((one) => one.id)).toEqual(['b', 'c'])
    expect(rosterCandidates(cast, roster, ' PILOT ', nobodyHidden).map((one) => one.id)).toEqual(['c'])
  })

  it('pages the chats by how many came, and stops after the last', () => {
    const chats = [{}, {}] as ProjectChat[]
    const pagination = { total: 9, offset: 4, limit: 2, hasMore: true }
    expect(nextProjectChatsOffset({ chats, pagination }, 4)).toBe(6)
    expect(nextProjectChatsOffset({ chats, pagination: { ...pagination, hasMore: false } }, 4)).toBeUndefined()
  })

  it('reads a chat for its card, and gathers every tag in it', () => {
    const chat: ProjectChat = {
      id: 'c1',
      title: '',
      messageCount: 2,
      participants: [{ id: 'a', name: 'Ada', tags: ['t2'] }, { id: 'b', name: 'Bertram' }],
      tags: [{ tag: { id: 't1', name: 'Tides' } }],
      createdAt: '',
      updatedAt: '',
      storyBackground: { id: 'f1', filepath: '/files/tide.webp' },
    }
    expect(projectChatCard(chat)).toMatchObject({ id: 'c1', title: null, project: null, storyBackgroundUrl: '/files/tide.webp' })
    expect(projectChatTagIds(chat)).toEqual(['t1', 't2'])
  })

  it('opens or shuts all twelve cards, remembered for each project', () => {
    expect(Object.values(allProjectCards(false))).toEqual(Array(12).fill(false))
    expect(projectVisitedKey('p1')).toBe('quilltap_project_visited_p1')
  })
})
