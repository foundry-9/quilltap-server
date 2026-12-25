/**
 * The Green Room reducer: rooms begun, narrated by stream frames, ended,
 * docked and disclosed.
 */

import { greenRoomReducer, NO_GREEN_ROOMS, type GreenRoomRooms } from '@/lib/ui/salon/green-room'

type Action = Parameters<typeof greenRoomReducer>[1]

const run = (actions: Action[], from: GreenRoomRooms = NO_GREEN_ROOMS) => actions.reduce(greenRoomReducer, from)
const begin = (title = 'Opening', priorMessageIds: string[] = []): Action => ({ type: 'begin', title, priorMessageIds })
const event = (e: Record<string, unknown>): Action => ({ type: 'event', event: e as never })
const slots = (top: string) => ({ top }) as never

afterEach(() => jest.restoreAllMocks())

describe('beginning and ending', () => {
  it('opens a running, undocked, closed room with nothing in it', () => {
    const [room] = run([begin('Opening', ['m-1'])]).rooms
    expect(room).toMatchObject({
      running: true,
      docked: false,
      expanded: false,
      priorMessageIds: ['m-1'],
      title: 'Opening',
      status: '',
      wardrobe: [],
      packed: [],
      logs: [],
    })
  })

  it('docks the room before when another begins, with a new id', () => {
    const { rooms } = run([begin('one'), begin('two')])
    expect(rooms.map((r) => r.docked)).toEqual([true, false])
    expect(rooms[0].id).not.toBe(rooms[1].id)
  })

  it('ends only the newest room, and only once', () => {
    const two = run([begin('one'), begin('two')])
    const ended = run([{ type: 'end' }], two)
    expect(ended.rooms.map((r) => r.running)).toEqual([true, false])
    expect(run([{ type: 'end' }], ended)).toBe(ended)
    expect(run([{ type: 'end' }])).toBe(NO_GREEN_ROOMS)
  })
})

describe('events', () => {
  it('open a room of their own when none was begun', () => {
    const [room] = run([event({ event: 'status', message: 'Dressing' })]).rooms
    expect(room).toMatchObject({ title: 'The Green Room', status: 'Dressing', priorMessageIds: [] })
  })

  it('land on the newest room', () => {
    const { rooms } = run([begin('one'), begin('two'), event({ event: 'status', message: 'x' })])
    expect(rooms.map((r) => r.status)).toEqual(['', 'x'])
  })

  it('log in order with the time, and finish on done', () => {
    jest.spyOn(Date, 'now').mockReturnValue(1234)
    const [room] = run([
      begin(),
      event({ event: 'log', message: 'a', level: 'info' }),
      event({ event: 'phase', phase: 'any' }),
      event({ event: 'log', message: 'b', level: 'warn' }),
      event({ event: 'done' }),
    ]).rooms
    expect(room.logs).toEqual([
      { message: 'a', level: 'info', ts: 1234 },
      { message: 'b', level: 'warn', ts: 1234 },
    ])
    expect(room.running).toBe(false)
  })

  it('show a character choosing, then what was chosen, in place', () => {
    const who = { characterId: 'c-1', characterName: 'Perpetua' }
    const other = { characterId: 'c-2', characterName: 'Barnaby' }
    const [choosing] = run([
      begin(),
      event({ event: 'wardrobeStart', ...who }),
      event({ event: 'wardrobeStart', ...other }),
    ]).rooms
    expect(choosing.wardrobe).toEqual([
      { ...who, slots: null },
      { ...other, slots: null },
    ])

    const chosen = run([event({ event: 'wardrobeResult', ...who, slots: slots('cape') })], { rooms: [choosing] })
    expect(chosen.rooms[0].wardrobe).toEqual([
      { ...who, slots: { top: 'cape' } },
      { ...other, slots: null },
    ])

    const again = run([event({ event: 'wardrobeStart', ...who })], chosen)
    expect(again.rooms[0].wardrobe).toEqual([
      { ...other, slots: null },
      { ...who, slots: null },
    ])
  })

  it('show a choice that had no start', () => {
    const [room] = run([
      begin(),
      event({ event: 'wardrobeResult', characterId: 'c-1', characterName: 'Perpetua', slots: slots('cape') }),
    ]).rooms
    expect(room.wardrobe).toHaveLength(1)
  })

  it('keep one packing list per character', () => {
    const pack = (characterId: string, items: string[]) =>
      event({ event: 'inventory', characterId, characterName: characterId, items })
    const [room] = run([begin(), pack('a', ['map']), pack('b', ['rope']), pack('a', ['key'])]).rooms
    expect(room.packed.map((p) => [p.characterId, p.items])).toEqual([
      ['b', ['rope']],
      ['a', ['key']],
    ])
  })
})

describe('the record', () => {
  it('toggles and docks by id, closing on docking', () => {
    const open = run([begin()])
    const { id } = open.rooms[0]
    const toggled = run([{ type: 'toggle', id }], open)
    expect(toggled.rooms[0].expanded).toBe(true)
    expect(run([{ type: 'toggle', id }], toggled).rooms[0].expanded).toBe(false)

    const docked = run([{ type: 'dock', id }], toggled)
    expect(docked.rooms[0]).toMatchObject({ docked: true, expanded: false })

    // Opened again from the transcript, a second dock leaves it open.
    const reopened = run([{ type: 'toggle', id }, { type: 'dock', id }], docked)
    expect(reopened.rooms[0].expanded).toBe(true)
  })

  it('leaves other rooms alone', () => {
    const two = run([begin('one'), begin('two')])
    const after = run([{ type: 'toggle', id: two.rooms[0].id }], two)
    expect(after.rooms.map((r) => r.expanded)).toEqual([true, false])
  })
})
