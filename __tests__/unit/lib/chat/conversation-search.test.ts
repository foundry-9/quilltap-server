/**
 * In-conversation search matcher: markdown-blind, case-insensitive, newest
 * first, TOOL rows skipped, limit capping the list but not the total.
 */

import {
  conversationQueryPattern,
  findConversationMatches,
  searchableQuery,
  toSearchableText,
  type SearchableMessage,
} from '@/lib/chat/conversation-search'

function msg(id: string, content: string, extra: Partial<SearchableMessage> = {}): SearchableMessage {
  return { id, role: 'ASSISTANT', content, createdAt: `2026-10-29T00:00:0${id}Z`, ...extra }
}

describe('toSearchableText', () => {
  it('strips emphasis, links and headings so rendered text matches', () => {
    expect(toSearchableText('# Title\n\na *fine* **morning** at [the club](https://x.test)'))
      .toBe('Title a fine morning at the club')
  })

  it('collapses whitespace and drops code fences', () => {
    expect(toSearchableText('```js\nconst  a = 1\n```')).toBe('const a = 1')
  })

  it.each([
    ['Set config_path first', 'Set config_path first'],
    ['2 * 3 and 2 ** 3', '2 * 3 and 2 ** 3'],
    ['_fine_ __bold__ ***both*** _**mixed**_ ~~gone~~', 'fine bold both mixed gone'],
    ['(_fine_), *so*.', '(fine), so.'],
    ['Use `config_path` and `*`', 'Use config_path and *'],
    ['```py\nmy_var = a_b * 2\n```', 'my_var = a_b * 2'],
    ['config\\_path is 2 \\* 3, \\*not emphasis\\*', 'config_path is 2 * 3, *not emphasis*'],
    ['for _ in list, and ____ too', 'for _ in list, and ____ too'],
    ['cre\u0300_me', 'cre\u0300_me'],
  ])('keeps marks that are text and drops those that are emphasis: %j', (source, expected) => {
    expect(toSearchableText(source)).toBe(expected)
  })

  it.each(['***', '* * *', '___', '_ _ _', '*****', '> ***'])('drops the scene break %j', (rule) => {
    expect(toSearchableText(`Dusk.\n\n${rule}\n\nDawn.`)).toBe('Dusk. Dawn.')
  })
})

describe('conversationQueryPattern', () => {
  it('refuses queries under two characters', () => {
    expect(conversationQueryPattern('a')).toBeNull()
    expect(conversationQueryPattern('  a ')).toBeNull()
  })

  it('treats regex metacharacters literally', () => {
    const pattern = conversationQueryPattern('(a+b)')!
    expect(pattern.test('x (a+b) y')).toBe(true)
  })

  it.each(['**', '__', '``', '~~', '*_'])('makes of %j neither an error nor a match for everything', (query) => {
    expect('plain words'.match(conversationQueryPattern(query)!)).toBeNull()
  })
})

describe('searchableQuery', () => {
  it.each([
    [' *fine* ', 'fine'],
    ['*fi', 'fi'],
    ['`config_path`', 'config_path'],
    ['2 * 3', '2 * 3'],
    ['a _ b', 'a _ b'],
    ['a*', 'a*'],
    ['**', '**'],
  ])('reduces %j to %j', (query, expected) => {
    expect(searchableQuery(query)).toBe(expected)
  })
})

describe('findConversationMatches', () => {
  const messages: SearchableMessage[] = [
    msg('1', 'The *fine* morning began.'),
    msg('2', '{"tool": "fine"}', { role: 'TOOL' }),
    msg('3', 'A FINE day, a fine day indeed.', { systemSender: 'host' }),
    msg('4', 'Nothing here.'),
  ]

  it('returns matches newest first, skipping TOOL rows', () => {
    const { matches, total } = findConversationMatches(messages, 'fine', { limit: 10 })
    expect(matches.map(m => m.messageId)).toEqual(['3', '1'])
    expect(total).toBe(2)
  })

  it('counts occurrences case-insensitively and flags announcements', () => {
    const { matches } = findConversationMatches(messages, 'fine', { limit: 10 })
    expect(matches[0]).toMatchObject({ occurrences: 2, isAnnouncement: true })
    expect(matches[1]).toMatchObject({ occurrences: 1, isAnnouncement: false })
  })

  it('matches across markdown emphasis', () => {
    const { matches } = findConversationMatches(messages, 'fine morning', { limit: 10 })
    expect(matches.map(m => m.messageId)).toEqual(['1'])
  })

  it.each([
    ['config_path', 'Set config_path first'],
    ['config_', 'Set config_path first'],
    ['config_path', 'Set `config_path` first'],
    ['config_path', '```\nconfig_path = 1\n```'],
    ['config_path', 'Set config\\_path first'],
    ['`config_path`', 'Set `config_path` first'],
    ['2 * 3', 'So 2 * 3 is six'],
    ['a*b', 'So a*b is c'],
    ['for _ in list', 'Write `for _ in list` here'],
    ['a ` b', 'So a ` b is odd'],
    ['__init__', 'Call `__init__` first'],
    ['*fine*', 'a *fine* morning'],
    ['*fine*', 'a fine morning'],
    ['*fi', 'a *fine* morning'],
    ['_fine_', 'a _fine_ morning'],
    ['**fine** morning', 'a **fine** morning'],
    ['fine morning', 'a _fine_ morning'],
  ])('finds %j once in %j', (query, content) => {
    const { matches } = findConversationMatches([msg('1', content)], query, { limit: 10 })
    expect(matches.map(m => m.occurrences)).toEqual([1])
  })

  it('caps the list at the limit but reports the full total', () => {
    const { matches, total } = findConversationMatches(messages, 'fine', { limit: 1 })
    expect(matches).toHaveLength(1)
    expect(total).toBe(2)
  })

  it('names the speaker through the callback', () => {
    const { matches } = findConversationMatches(messages, 'morning', {
      limit: 10,
      speakerOf: m => `speaker-${m.id}`,
    })
    expect(matches[0].speaker).toBe('speaker-1')
  })

  it('excerpts around the first occurrence with ellipses', () => {
    const long = `${'x '.repeat(60)}needle${' y'.repeat(100)}`
    const { matches } = findConversationMatches([msg('1', long)], 'needle', { limit: 1 })
    expect(matches[0].snippet.startsWith('…')).toBe(true)
    expect(matches[0].snippet.endsWith('…')).toBe(true)
    expect(matches[0].snippet).toContain('needle')
  })
})
