/**
 * @jest-environment node
 *
 * The pure parts of the running history: the drafter's parser, entry
 * rendering and splitting, what a sweep reads in a chat, Recent History's
 * pick, and the standing-facts section.
 */

import { EMPTY_DRAFT_ANSWER, isEmptyDraftAnswer, parseHistoryDraft } from '@/lib/history/draft'
import { renderEntryDocument, renderEntryDocuments, HISTORY_FOLDER } from '@/lib/history/entry'
import { chatMayHaveUnread, isChatTooRecent, isSweepableChatType, unreadMessages, HISTORY_SWEEP_IDLE_MS } from '@/lib/history/sources'
import { pickRecentHistory } from '@/lib/memory/recall/recent-history'
import { renderStandingFactsSection } from '@/lib/chat/context/standing-facts'
import { cleanProposedBody, composeStandingFile, countWords } from '@/lib/history/standing'
import type { HistoryFiling } from '@/lib/schemas/history.types'
import type { MessageEvent } from '@/lib/schemas/types'

function msg(id: string, at: string, extra: Partial<MessageEvent> = {}): MessageEvent {
  return {
    type: 'message',
    id,
    role: 'USER',
    content: `line ${id}`,
    attachments: [],
    createdAt: at,
    participantId: 'seat-a',
    ...extra,
  } as MessageEvent
}

describe('parseHistoryDraft', () => {
  it('reads items, strips bold from a lead, and keeps a world change', () => {
    const items = parseHistoryDraft(JSON.stringify([
      { lead: '**The mill burned**', text: 'Fire took the mill on the river.', when: 'that night', world_change: 'The mill on the river is gone.' },
      { lead: 'Quiet supper', text: 'Nothing happened.' },
    ]))
    expect(items).toHaveLength(2)
    expect(items[0]).toEqual({
      lead: 'The mill burned',
      text: 'Fire took the mill on the river.',
      timePhrase: 'that night',
      worldChange: 'The mill on the river is gone.',
    })
    expect(items[1].worldChange).toBeNull()
  })

  it('returns no items for an empty list, and accepts an object with items', () => {
    expect(parseHistoryDraft('[]')).toEqual([])
    expect(parseHistoryDraft('{"items":[{"lead":"A","text":"B"}]}')).toHaveLength(1)
  })

  it('names an empty answer, so the sweep can retry the slice in halves', () => {
    expect(() => parseHistoryDraft('')).toThrow(EMPTY_DRAFT_ANSWER)
    expect(() => parseHistoryDraft('  \n')).toThrow(EMPTY_DRAFT_ANSWER)
    expect(isEmptyDraftAnswer(EMPTY_DRAFT_ANSWER)).toBe(true)
    expect(isEmptyDraftAnswer('Unexpected end of JSON input')).toBe(false)
    expect(isEmptyDraftAnswer(undefined)).toBe(false)
  })

  it('drops an item with no lead or no text, and a repeated lead', () => {
    const items = parseHistoryDraft(JSON.stringify([
      { lead: '', text: 'x' },
      { lead: 'Same', text: 'one' },
      { lead: 'same', text: 'two' },
    ]))
    expect(items.map(i => i.text)).toEqual(['one'])
  })
})

describe('entry rendering', () => {
  const part = (chatId: string, n: number) => ({
    chatId,
    chatTitle: `Chat ${chatId}`,
    fromDay: '2026-12-01',
    toDay: '2026-12-02',
    items: Array.from({ length: n }, (_, i) => ({ lead: `Lead ${chatId}-${i}`, text: 'Something happened that the rubric calls significant, in a sentence or two.' })),
  })

  it('writes frontmatter, a heading naming the span and conversations, and bold leads', () => {
    const doc = renderEntryDocument({ parts: [part('a', 2)], origin: 'sweep', filedAt: '2026-12-03T10:00:00.000Z' })
    expect(doc.content).toMatch(/^---\nkind: history-entry\norigin: sweep\n/)
    expect(doc.content).toContain('# 2026-12-01 – 2026-12-02: Chat a')
    expect(doc.content).toContain('- **Lead a-0**. Something happened')
    expect(doc.day).toBe('2026-12-02')
    expect(doc.leads).toEqual(['Lead a-0', 'Lead a-1'])
  })

  it('carries the close id, title and story date for an entry a close wrote', () => {
    const doc = renderEntryDocument({
      parts: [part('a', 1)],
      origin: 'close',
      filedAt: '2026-12-03T10:00:00.000Z',
      close: { sceneCloseId: 'close-1', title: 'The fair', storyDate: '1923-06-01' },
    })
    expect(doc.content).toContain('sceneCloseId: close-1')
    expect(doc.content).toContain('storyDate: 1923-06-01')
    expect(doc.content).toContain('# 2026-12-01 – 2026-12-02: The fair')
  })

  it('splits an entry too long for recall by chat, then by items', () => {
    const docs = renderEntryDocuments({ parts: [part('a', 2), part('b', 30)], origin: 'sweep', filedAt: '2026-12-03T10:00:00.000Z', tokenBudget: 200 })
    expect(docs.length).toBeGreaterThan(2)
    expect(docs.every(d => d.parts.length === 1)).toBe(true)
    expect(docs.reduce((n, d) => n + d.itemCount, 0)).toBe(32)
    expect(HISTORY_FOLDER).toBe('Knowledge/History')
  })

  it('writes nothing for parts with no items', () => {
    expect(renderEntryDocuments({ parts: [part('a', 0)], origin: 'sweep', filedAt: '2026-12-03T10:00:00.000Z' })).toEqual([])
  })
})

describe('what a sweep reads', () => {
  const all = [
    msg('m1', '2026-12-01T09:00:00.000Z'),
    msg('m2', '2026-12-01T10:00:00.000Z'),
    msg('m3', '2026-12-01T11:00:00.000Z'),
  ]

  it('reads past the cursor, never before sweepFrom', () => {
    expect(unreadMessages(all, { sweepFrom: '2026-12-01T09:30:00.000Z' }, undefined).map(m => m.id)).toEqual(['m2', 'm3'])
    expect(unreadMessages(all, { sweepFrom: '2026-01-01T00:00:00.000Z' }, { lastMessageId: 'm2', lastMessageAt: '2026-12-01T10:00:00.000Z' }).map(m => m.id)).toEqual(['m3'])
  })

  it('falls back to the cursor time when its message was deleted', () => {
    const cursor = { lastMessageId: 'gone', lastMessageAt: '2026-12-01T09:30:00.000Z' }
    expect(unreadMessages(all, { sweepFrom: '2026-01-01T00:00:00.000Z' }, cursor).map(m => m.id)).toEqual(['m2', 'm3'])
  })

  it('leaves a chat alone for two hours after its last message', () => {
    const now = Date.parse('2026-12-01T12:00:00.000Z')
    expect(isChatTooRecent({ lastMessageAt: new Date(now - HISTORY_SWEEP_IDLE_MS + 1000).toISOString() }, now)).toBe(true)
    expect(isChatTooRecent({ lastMessageAt: new Date(now - HISTORY_SWEEP_IDLE_MS - 1000).toISOString() }, now)).toBe(false)
  })

  it('judges unread from the row alone', () => {
    const history = { sweepFrom: '2026-12-01T00:00:00.000Z' }
    expect(chatMayHaveUnread({ lastMessageAt: '2026-12-02T00:00:00.000Z' }, history, undefined)).toBe(true)
    expect(chatMayHaveUnread({ lastMessageAt: '2026-11-30T00:00:00.000Z' }, history, undefined)).toBe(false)
  })

  it('reads Salon chats and autonomous rooms, never help or console chats', () => {
    expect(isSweepableChatType('salon')).toBe(true)
    expect(isSweepableChatType('autonomous')).toBe(true)
    expect(isSweepableChatType('help')).toBe(false)
    expect(isSweepableChatType('brahma')).toBe(false)
    expect(isSweepableChatType('calliope')).toBe(false)
  })
})

describe('pickRecentHistory', () => {
  const filing = (id: string, filedAt: string, leads: string[], extra: Partial<HistoryFiling> = {}): HistoryFiling => ({
    id,
    historyId: 'h1',
    kind: 'entry',
    origin: 'sweep',
    leads,
    sources: [],
    itemCount: leads.length,
    facts: [],
    status: 'unreviewed',
    filedAt,
    createdAt: filedAt,
    updatedAt: filedAt,
    ...extra,
  } as HistoryFiling)

  it('orders newest first, counts one run as one place, and shows no lead twice', () => {
    const picked = pickRecentHistory([
      filing('f1', '2026-12-01T00:00:00.000Z', ['Old news']),
      filing('f2', '2026-12-03T00:00:00.000Z', ['A wedding'], { runId: 'run-1' }),
      filing('f3', '2026-12-03T00:00:01.000Z', ['A duel'], { runId: 'run-1' }),
      filing('f4', '2026-12-02T00:00:00.000Z', ['A duel', 'A storm'], { runId: 'run-2' }),
    ], 5)
    expect(picked.map(p => p.leads)).toEqual([['A duel', 'A wedding'], ['A storm'], ['Old news']])
  })

  it('stops at the limit of places', () => {
    const picked = pickRecentHistory([
      filing('f1', '2026-12-01T00:00:00.000Z', ['One']),
      filing('f2', '2026-12-02T00:00:00.000Z', ['Two']),
    ], 1)
    expect(picked.map(p => p.leads)).toEqual([['Two']])
  })

  it('dates a place by the days its entries are about, not the day they were filed', () => {
    const picked = pickRecentHistory([
      filing('f1', '2026-12-14T09:00:00.000Z', ['An envelope'], { runId: 'run-1', path: 'Knowledge/History/2026-10-19.md' }),
      filing('f2', '2026-12-14T09:00:00.000Z', ['A disguise'], { runId: 'run-1', path: 'Knowledge/History/2026-12-05-2.md' }),
      filing('f3', '2026-12-14T08:00:00.000Z', ['A renamed file'], { path: 'Knowledge/History/notes.md' }),
    ], 5)
    expect(picked.map(p => p.days)).toEqual([['2026-10-19', '2026-12-05'], ['2026-12-14']])
  })
})

describe('standing facts', () => {
  it('renders nothing with no sources, so the prompt is unchanged', () => {
    expect(renderStandingFactsSection([], 1000)).toEqual({ section: null, truncated: null })
  })

  it('renders project, groups and General in order, and names the file cut short', () => {
    const { section, truncated } = renderStandingFactsSection([
      { kind: 'project', name: 'Harbour', facts: 'The harbour is closed.' },
      { kind: 'group', name: 'Crew', facts: Array.from({ length: 60 }, (_, i) => `Fact ${i}.`).join('\n') },
      { kind: 'general', name: 'Quilltap General', facts: 'Never reached.' },
    ], 50)
    expect(section).toContain('[STANDING FACTS]')
    expect(section!.indexOf('Harbour')).toBeLessThan(section!.indexOf('Crew'))
    expect(section).toContain('cut short')
    expect(section).not.toContain('Never reached.')
    expect(truncated).toBe('Crew')
  })

  it('cleans a proposal and keeps the file\'s frontmatter', () => {
    expect(cleanProposedBody('```markdown\n# Facts\n- One\n```')).toBe('# Facts\n- One\n')
    const file = composeStandingFile('---\nkind: history-standing\nembed: false\n---\n\n# Old\n', '# New\n- Fact', 'Harbour')
    expect(file).toMatch(/^---\n/)
    expect(file).toContain('embed: false')
    expect(file).toContain('# New')
    expect(countWords(file)).toBe(4)
  })
})
