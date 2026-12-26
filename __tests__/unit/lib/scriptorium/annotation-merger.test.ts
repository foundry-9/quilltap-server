/** Two notes signed with one name are both shown (#1017). */

import { mergeAnnotations, stripAnnotations } from '@/lib/scriptorium/annotation-merger'
import type { ConversationAnnotation } from '@/lib/schemas/types'

const MARKDOWN = '### Message 0\n\nGood evening.\n\n### Message 1\n\nIs anyone in?\n'
const note = (id: string, participantId: string | null, content: string, createdAt: string): ConversationAnnotation => ({
  id, chatId: 'chat-1', messageIndex: 0, participantId, characterName: 'Tobias Wren', content, createdAt, updatedAt: createdAt,
})

it('shows both notes of two seats with one name, the older first', () => {
  const merged = mergeAnnotations(MARKDOWN, [
    note('b', 'seat-2', 'Second.', '2026-12-02T10:00:00.000Z'),
    note('a', 'seat-1', 'First.', '2026-12-01T10:00:00.000Z'),
  ])
  expect(merged.match(/```annotation:Tobias Wren\n(.*)\n```/g)).toEqual([
    '```annotation:Tobias Wren\nFirst.\n```',
    '```annotation:Tobias Wren\nSecond.\n```',
  ])
  expect(merged).not.toContain('seat-')
  expect(merged.indexOf('Second.')).toBeLessThan(merged.indexOf('### Message 1'))
  expect(stripAnnotations(merged)).not.toContain('Tobias Wren')
})
