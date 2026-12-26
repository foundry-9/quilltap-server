/**
 * In-conversation search matcher: markdown-blind, case-insensitive, newest
 * first, TOOL rows skipped, limit capping the list but not the total.
 */

import {
  conversationQueryInForce,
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
    ['Work out 5*3 first', 'Work out 5*3 first'],
    ['the _id of *.ts files', 'the _id of *.ts files'],
    ['Call `__init__` on `*.ts`', 'Call __init__ on *.ts'],
    ['Use `` a`*b*`c `` here', 'Use a`*b*`c here'],
    ['*see `a*b` now*', 'see a*b now'],
    ['*`code`* and *<b>bold</b>*', 'code and bold'],
    ['a ` b *c* ` d', 'a b *c* d'],
    ['one ` tick and *fine*', 'one ` tick and fine'],
    ['\\`*fine*\\`', '`fine`'],
    ['C:\\\\*fine*', 'C:\\fine'],
    ['1\\. \\[so\\]', '1. [so]'],
    ['**fine*', '*fine'],
    ['~one~ ~~two~~ ~~~three~~~ ~5', 'one two ~~~three~~~ ~5'],
    ['*one\n\ntwo*', '*one two*'],
    ['- *one\n- two*', '*one two*'],
    ['# *one\ntwo*', '*one two*'],
    ['> *one\n>\n> two*', '*one two*'],
    ['> *one\n> two*', 'one two'],
    ['| a | b |\n|---|---|\n| 5*3 | 4*2 |\n| *x* | y |', '| a | b | |---|---| | 5*3 | 4*2 | | x | y |'],
    ['```\n*.ts and __init__\n\n# *kept*\n```\n*fine*', '*.ts and __init__ # *kept* fine'],
    ['~~~\n```\n*a*\n~~~\n*b*', '``` *a* b'],
    ['```js\n*a*', '*a*'],
    ['> ```\n> *a*\n> ```\n> *b*', '*a* b'],
    ['> ```\n> *a*\n*b*', '*a* b'],
    ['- ```\n  *a*\n  ```\n- *b*', '*a* b'],
    ['Say ```*a*``` now', 'Say *a* now'],
    ['a\uFDD00\uFDD1b `c`', 'a0b c'],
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
    ['*fi', '*fi'],
    ['_id', '_id'],
    ['5*3', '5*3'],
    ['*.ts', '*.ts'],
    ['__init__', 'init'],
    ['`__init__`', '__init__'],
    ['two   words', 'two words'],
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
    ['_id', 'Use the `_id` column'],
    ['_id', 'Use the _id column'],
    ['5*3', 'Work out 5*3 first'],
    ['*.ts', 'Open `*.ts` now'],
    ['*.ts', '```\n*.ts\n```'],
    ['_fine_', 'a _fine_ morning'],
    ['**fine** morning', 'a **fine** morning'],
    ['fine morning', 'a _fine_ morning'],
  ])('finds %j once in %j', (query, content) => {
    const { matches } = findConversationMatches([msg('1', content)], query, { limit: 10 })
    expect(matches.map(m => m.occurrences)).toEqual([1])
  })

  it.each([
    ['_id', 'She said the candid idea was hers.'],
    ['53', 'Work out 5*3 first'],
    ['*fi', 'a *fine* morning'],
  ])('does not find %j in %j', (query, content) => {
    expect(findConversationMatches([msg('1', content)], query, { limit: 10 })).toEqual({ matches: [], total: 0 })
  })

  it.each([
    ['5*3', 'Work out 5*3 first'],
    ['__init__', 'Call `__init__` first'],
    ['ts', 'Open `*.ts` now'],
  ])('excerpts for %j what %j shows', (query, content) => {
    const { matches } = findConversationMatches([msg('1', content)], query, { limit: 10 })
    expect(matches[0].snippet).toBe(content.replace(/`/g, ''))
  })

  it('takes a query as typed when a message holds it so, and only then', () => {
    const plain = msg('1', 'The initial plan')
    const literal = msg('2', 'Call `__init__` first')
    const search = (of: SearchableMessage[]) =>
      findConversationMatches(of, '__init__', { limit: 10 }).matches.map(m => m.messageId)
    expect(search([literal, plain])).toEqual(['2'])
    expect(search([plain])).toEqual(['1'])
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

describe('conversationQueryInForce', () => {
  const literal = msg('1', 'Call `__INIT__` first')

  it.each([
    ['__init__', [literal], '__init__'],
    ['__init__', [msg('1', 'The initial plan')], 'init'],
    ['__init__', [{ ...literal, role: 'TOOL' }], 'init'],
    ['*fine*', [msg('1', 'a *fine* morning')], 'fine'],
    [' _id ', [], '_id'],
    [' a ', [literal], null],
  ])('gives for %j over %j the form %j', (query, messages, expected) => {
    expect(conversationQueryInForce(messages, query)).toBe(expected)
  })
})
