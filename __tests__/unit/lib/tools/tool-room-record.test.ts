/**
 * The tool-room record (#777): what each character's last turn left out for
 * room, which the Tools dialog marks.
 */

import {
  MAX_TOOL_ROOM_CHATS,
  clearToolRoomRecords,
  recordToolRoom,
  toolRoomRecordsFor,
} from '@/lib/tools/tool-room-record'
import { describeNoRoom } from '@/components/tools/tool-settings/ToolSettingsContent'

const wren = { characterId: 'c-wren', characterName: 'Wren', modelName: 'qwen-mini', withheld: ['whisper', 'rng'] }

describe('tool-room record', () => {
  beforeEach(() => clearToolRoomRecords())

  it('holds a character\'s cut for its chat', () => {
    recordToolRoom('chat-1', wren)
    expect(toolRoomRecordsFor('chat-1')).toEqual([wren])
    expect(toolRoomRecordsFor('chat-2')).toEqual([])
  })

  it('keeps one entry per character and replaces it on the next turn', () => {
    recordToolRoom('chat-1', wren)
    recordToolRoom('chat-1', { ...wren, characterId: 'c-ansel', characterName: 'Ansel', modelName: 'big', withheld: ['doc_write_file'] })
    recordToolRoom('chat-1', { ...wren, withheld: ['rng'] })
    const records = toolRoomRecordsFor('chat-1')
    expect(records).toHaveLength(2)
    expect(records.find(r => r.characterId === 'c-wren')?.withheld).toEqual(['rng'])
  })

  it('clears a character whose slate fit whole', () => {
    recordToolRoom('chat-1', wren)
    recordToolRoom('chat-1', { ...wren, withheld: [] })
    expect(toolRoomRecordsFor('chat-1')).toEqual([])
  })

  it('forgets the chat untouched longest once it holds too many', () => {
    recordToolRoom('first', wren)
    for (let i = 0; i < MAX_TOOL_ROOM_CHATS; i++) recordToolRoom(`chat-${i}`, wren)
    expect(toolRoomRecordsFor('first')).toEqual([])
    expect(toolRoomRecordsFor(`chat-${MAX_TOOL_ROOM_CHATS - 1}`)).toHaveLength(1)
  })
})

describe('describeNoRoom', () => {
  it('names each character and model that left the tool out', () => {
    expect(describeNoRoom({ withheldForRoom: [{ characterName: 'Wren', modelName: 'qwen-mini' }] }))
      .toBe("Left out of the last turn for Wren (qwen-mini): the model's context window had no room for it.")
  })

  it('is null for a tool every model was offered', () => {
    expect(describeNoRoom({})).toBeNull()
    expect(describeNoRoom({ withheldForRoom: [] })).toBeNull()
  })
})
