/**
 * A chat's scene closes as the Salon draws them: the divider's words and
 * place, which messages may still be closed through, and the items filed.
 */

import {
  closeDividersByMessage,
  isClosableAfter,
  sceneCloseLabel,
  sceneCloseTime,
  sceneRecordItems,
} from '@/lib/ui/salon/scene-closes'

const at = (minute: number) => `2026-03-04T10:${String(minute).padStart(2, '0')}:00.000Z`
const close = (throughMessageId: string, minute: number): any => ({ throughMessageId, throughAt: at(minute) })
const message = (id: string, minute?: number) => ({ id, createdAt: minute === undefined ? null : at(minute) })

describe('the divider', () => {
  it('says closed or dismissed, with the title when there is one', () => {
    expect(sceneCloseLabel({ kind: 'closed', title: 'The quay' } as any)).toBe('Scene closed: The quay')
    expect(sceneCloseLabel({ kind: 'closed', title: '' } as any)).toBe('Scene closed')
    expect(sceneCloseLabel({ kind: 'dismissed', title: 'The quay' } as any)).toBe('Dismissed: The quay')
    expect(sceneCloseLabel({ kind: 'dismissed', title: null } as any)).toBe('Dismissed')
  })

  it('dates the end, keeping an unreadable stamp', () => {
    expect(sceneCloseTime(at(5))).toBe(new Date(at(5)).toLocaleString())
    expect(sceneCloseTime('later')).toBe('later')
  })
})

describe('isClosableAfter', () => {
  const closes = [close('m-1', 1), close('m-5', 5)]

  it('allows any message before the first close', () => {
    expect(isClosableAfter([], message('m-1', 1))).toBe(true)
  })

  it('allows only messages after the latest close', () => {
    expect(isClosableAfter(closes, message('m-3', 3))).toBe(false)
    expect(isClosableAfter(closes, message('m-6', 6))).toBe(true)
    expect(isClosableAfter(closes, message('twin', 5))).toBe(false)
  })

  it('never offers the message closed through, even if stamped later', () => {
    expect(isClosableAfter(closes, message('m-5', 9))).toBe(false)
  })

  it('refuses what cannot be dated on either side', () => {
    expect(isClosableAfter(closes, message('m-7'))).toBe(false)
    expect(isClosableAfter([{ throughMessageId: 'x', throughAt: 'never' } as any], message('m', 9))).toBe(false)
  })
})

describe('closeDividersByMessage', () => {
  const shown = [message('a', 1), message('b', 3), message('undated'), message('c', 7)]
  const places = (closes: any[], messages = shown) =>
    [...closeDividersByMessage(closes, messages)].map(([id, list]) => [id, list.map((c) => c.throughMessageId)])

  it('follows the message closed through', () => {
    expect(places([close('b', 99)])).toEqual([['b', ['b']]])
  })

  it('falls after the last shown message at or before its time when that one is hidden', () => {
    expect(places([close('hidden', 5)])).toEqual([['b', ['hidden']]])
    expect(places([close('hidden', 3)])).toEqual([['b', ['hidden']]])
  })

  it('stacks closes that fall on one message, in order', () => {
    expect(places([close('hidden', 4), close('b', 3)])).toEqual([['b', ['hidden', 'b']]])
  })

  it('draws nothing for a close before everything shown', () => {
    expect(places([close('hidden', 0)])).toEqual([])
  })
})

describe('sceneRecordItems', () => {
  const scope = { kind: 'general' } as any
  const scopes = new Map<string, any>([['general', { key: 'general', scope }]])
  const item = (over: object = {}): any => ({
    key: 'k',
    lead: ' The oath ',
    text: ' They swore it. ',
    timePhrase: 'at dusk',
    firstMessageId: 'a',
    lastMessageId: 'b',
    witnessCharacterIds: ['c-1'],
    scopeKeys: ['general', 'gone'],
    suggestedScopes: [],
    worldChange: ' The bridge is down. ',
    worldChangeOn: true,
    fromEstablishedFact: false,
    ...over,
  })

  it('files the trimmed fields with the scopes still on offer', () => {
    expect(sceneRecordItems([item()], scopes)).toStrictEqual([
      {
        lead: 'The oath',
        text: 'They swore it.',
        timePhrase: 'at dusk',
        firstMessageId: 'a',
        lastMessageId: 'b',
        witnessCharacterIds: ['c-1'],
        scopes: [scope],
        worldChange: 'The bridge is down.',
      },
    ])
  })

  it('files a world change only when it is switched on and says something', () => {
    const changes = sceneRecordItems(
      [item({ worldChangeOn: false }), item({ worldChange: '  ' }), item({ worldChange: null })],
      scopes,
    ).map((i) => i.worldChange)
    expect(changes).toEqual([null, null, null])
  })

  it('drops an item lacking a lead or a text', () => {
    expect(sceneRecordItems([item({ lead: '  ' }), item({ text: '' })], scopes)).toEqual([])
  })
})
