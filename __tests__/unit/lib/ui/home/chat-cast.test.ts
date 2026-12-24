/**
 * Who the home page says is in a chat: the active characters in seat order,
 * a crowd counted, every character's tags, and the message count.
 */

import { activeCast, castNames, chatCharacterTags, messageCountLabel } from '@/lib/ui/home/chat-cast'
import type { RecentChat } from '@/lib/services/home-data.types'

const seat = (name: string | null, displayOrder: number, extra: Record<string, unknown> = {}) => ({
  type: 'CHARACTER',
  isActive: true,
  displayOrder,
  character: name ? { id: name, name, tags: [`tag-${name}`] } : null,
  ...extra,
})
const chat = (...participants: unknown[]) => ({ participants }) as unknown as RecentChat

describe('activeCast', () => {
  it('lists active characters in seat order', () => {
    const cast = activeCast(
      chat(
        seat('Brin', 2),
        seat('Ada', 1),
        seat('Gone', 0, { isActive: false }),
        seat('Persona', 0, { type: 'PERSONA' }),
        seat(null, 0),
      ),
    )
    expect(cast.map((c) => c.name)).toEqual(['Ada', 'Brin'])
  })
})

describe('castNames', () => {
  const cast = (...names: string[]) => names.map((name) => ({ name })) as never

  it('spells out up to four, then counts', () => {
    expect(castNames(cast())).toBe('Unknown')
    expect(castNames(cast('Ada'))).toBe('Ada')
    expect(castNames(cast('Ada', 'Brin', 'Cato', 'Dell'))).toBe('Ada + Brin + Cato + Dell')
    expect(castNames(cast('Ada', 'Brin', 'Cato', 'Dell', 'Eve', 'Finn'))).toBe('Ada + Brin + Cato + Dell + 2 more')
  })
})

describe('chatCharacterTags', () => {
  it('gathers every character’s tags, active or not', () => {
    const tags = chatCharacterTags(chat(seat('Ada', 1), seat('Gone', 2, { isActive: false }), seat(null, 3)))
    expect(tags).toEqual(['tag-Ada', 'tag-Gone'])
  })
})

describe('messageCountLabel', () => {
  it('counts in words that agree', () => {
    expect(messageCountLabel(0)).toBe('0 messages')
    expect(messageCountLabel(1)).toBe('1 message')
    expect(messageCountLabel(93)).toBe('93 messages')
  })
})
