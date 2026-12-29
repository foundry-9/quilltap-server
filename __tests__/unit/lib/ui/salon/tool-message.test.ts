/**
 * What a tool call's card says: the result read from a TOOL message, the
 * wardrobe and Inventory notices, and the request and response as text.
 */

import {
  buildInventoryActionSummary,
  buildWardrobeActionSummary,
  formatRequestContent,
  formatResultContent,
  getPreviewText,
  normalizePath,
  readToolResult,
  type ToolResult,
} from '@/lib/ui/salon/tool-message'

const call = (toolName: string, result: unknown, success = true) => ({ toolName, result, success }) as ToolResult

describe('buildWardrobeActionSummary', () => {
  const lines = (toolName: string, result: object) => buildWardrobeActionSummary(call(toolName, result))?.lines

  it('says what was put on and what is now worn', () => {
    expect(
      buildWardrobeActionSummary(
        call('wardrobe_wear', {
          operations: [{ effect_summary: 'Layered "Velvet Coat" into top.' }, { error: 'no' }],
          coverage_summary: 'Wearing a velvet coat.',
        }),
      ),
    ).toEqual({ label: 'Wardrobe', lines: ['Layered "Velvet Coat" into top.', 'Wearing a velvet coat.'] })
    expect(lines('wardrobe_take_off', { coverage_summary: 'Barefoot.' })).toEqual(['Barefoot.'])
  })

  it('tells of a return to an earlier outfit and what could not go back', () => {
    expect(
      lines('wardrobe_rollback', {
        restored_index: 0,
        skipped: [{ title: 'Cape', reason: 'archived' }, { item_id: 'x-1', reason: 'gone' }, {}],
        coverage_summary: 'Wearing boots.',
      }),
    ).toEqual([
      'Returned to outfit 0.',
      'Cape could not be put back on (archived).',
      'x-1 could not be put back on (no longer exists).',
      'An item could not be put back on (no longer exists).',
      'Wearing boots.',
    ])
    expect(lines('wardrobe_rollback', { restored_index: 0, unverified_item_ids: ['x-1', 'x-2'] })).toEqual([
      'Returned to outfit 0.',
      '2 items were put back on without being found: part of the wardrobe could not be read just now.',
    ])
    expect(lines('wardrobe_rollback', {})).toBeUndefined()
  })

  it('tells of a new item, made, worn or given', () => {
    expect(lines('wardrobe_create', { title: 'Cape' })).toEqual(['Created "Cape" and added it to the wardrobe.'])
    expect(lines('wardrobe_create', { title: 'Cape', equipped: true })).toEqual(['Created and equipped "Cape".'])
    expect(lines('wardrobe_create', { title: 'Cape', recipient_name: 'Imogen' })).toEqual(['Gifted "Cape" to Imogen.'])
    expect(lines('wardrobe_create', { title: 'Cape', recipient_name: 'Imogen', equipped: true })).toEqual([
      'Gifted "Cape" to Imogen.',
      'Imogen put it on immediately.',
    ])
  })

  it('tells of an edit and an archive', () => {
    expect(lines('wardrobe_update', { title: 'Cape' })).toEqual(['Updated "Cape".'])
    expect(lines('wardrobe_archive', { title: 'Cape' })).toEqual(['Archived "Cape" (a human can restore it).'])
  })

  it.each(['wardrobe_wear', 'wardrobe_create', 'wardrobe_update', 'wardrobe_archive'])(
    'says nothing of a %s with nothing to tell',
    (tool) => {
      expect(buildWardrobeActionSummary(call(tool, {}))).toBeNull()
    },
  )

  it.each([
    ['a failed call', call('wardrobe_update', { title: 'Cape' }, false)],
    ['another tool', call('rng', { title: 'Cape' })],
    ['a call naming no tool', { success: true, result: {} } as ToolResult],
    ['a plain-text result', call('wardrobe_update', 'done')],
    ['no result', call('wardrobe_update', undefined)],
  ])('gives no notice for %s', (_what, data) => {
    expect(buildWardrobeActionSummary(data)).toBeNull()
  })
})

describe('buildInventoryActionSummary', () => {
  const line = (toolName: string, result: object) => buildInventoryActionSummary(call(toolName, result))?.lines[0] ?? null
  const bow = { name: 'magic bow', title: null }
  const sword = { name: 'sword', title: ' Excalibur ' }

  it.each([
    ['inventory_equip', { equipped: [sword, bow, {}] }, 'Equipped Excalibur, magic bow.'],
    ['inventory_unequip', { unequipped: [bow] }, 'Set down magic bow.'],
    ['inventory_pick_up', { item: bow }, 'Picked up a magic bow.'],
    ['inventory_pick_up', { item: { name: 'amulet' }, equipped: true }, 'Picked up an amulet and equipped it.'],
    ['inventory_pick_up', { item: sword }, 'Picked up Excalibur.'],
    ['inventory_pick_up', { item: {} }, 'Picked up an object.'],
    ['inventory_create', { item: sword }, 'Made "Excalibur".'],
    ['inventory_create', { item: bow, equipped: true }, 'Made "magic bow" and equipped it.'],
    ['inventory_update', { item: bow }, 'Updated "magic bow".'],
    ['inventory_archive', { item: bow, archived: true }, 'Put away "magic bow".'],
    ['inventory_archive', { item: bow, archived: false }, 'Restored "magic bow".'],
    ['inventory_give', { item: sword, recipient: { name: 'Barnaby' } }, 'Handed Excalibur to Barnaby.'],
    ['inventory_give', { item: { name: 'lantern' }, recipient: { name: 'Barnaby' } }, 'Handed the lantern to Barnaby.'],
    ['inventory_give', { item: {}, recipient: { name: 'Barnaby' } }, 'Handed the object to Barnaby.'],
  ])('words %s %j', (tool, result, words) => {
    expect(line(tool, result)).toBe(words)
  })

  it('labels the notice Inventory', () => {
    expect(buildInventoryActionSummary(call('inventory_update', { item: bow }))?.label).toBe('Inventory')
  })

  it.each([
    'inventory_equip',
    'inventory_unequip',
    'inventory_pick_up',
    'inventory_create',
    'inventory_update',
    'inventory_archive',
    'inventory_give',
  ])('says nothing of a %s with nothing to tell', (tool) => {
    expect(line(tool, {})).toBeNull()
  })

  it('says nothing of a gift with no recipient', () => {
    expect(line('inventory_give', { item: bow })).toBeNull()
  })

  it.each([
    ['a failed call', call('inventory_update', { item: bow }, false)],
    ['another tool', call('rng', { item: bow })],
    ['a plain-text result', call('inventory_update', 'done')],
  ])('gives no notice for %s', (_what, data) => {
    expect(buildInventoryActionSummary(data)).toBeNull()
  })
})

describe('getPreviewText', () => {
  it('takes the first line, cut to length with dots', () => {
    expect(getPreviewText('one\ntwo')).toBe('one')
    expect(getPreviewText('abcdefghij', 8)).toBe('abcde...')
    expect(getPreviewText('x'.repeat(100))).toHaveLength(80)
    expect(getPreviewText('')).toBe('')
  })
})

describe('formatRequestContent', () => {
  it('shows the prompt, else the arguments as JSON', () => {
    expect(formatRequestContent({ prompt: 'a fox', arguments: { a: 1 } })).toBe('a fox')
    expect(formatRequestContent({ arguments: { a: 1 } })).toBe('{\n  "a": 1\n}')
    expect(formatRequestContent({})).toBe('{}')
  })
})

describe('formatResultContent', () => {
  it('shows nothing without a result', () => {
    expect(formatResultContent({})).toBe('')
  })

  it('pretty-prints JSON and leaves other text as it stands', () => {
    expect(formatResultContent({ result: '{"a":1}' })).toBe('{\n  "a": 1\n}')
    expect(formatResultContent({ result: 'rolled a six' })).toBe('rolled a six')
  })

  it('prefers an object’s formatted text', () => {
    expect(formatResultContent({ result: { formattedText: 'Heads', raw: 1 } })).toBe('Heads')
    expect(formatResultContent({ result: { raw: 1 } })).toBe('{\n  "raw": 1\n}')
  })
})

describe('normalizePath', () => {
  it('adds the leading slash a stored path lacks', () => {
    expect(normalizePath('uploads/a.webp')).toBe('/uploads/a.webp')
    expect(normalizePath('/uploads/a.webp')).toBe('/uploads/a.webp')
  })
})

describe('readToolResult', () => {
  it('reads either spelling of the tool’s name', () => {
    expect(readToolResult('{"toolName":"rng","success":true}')).toMatchObject({ toolName: 'rng', success: true })
    expect(readToolResult('{"tool":"search"}').toolName).toBe('search')
    expect(readToolResult('{"success":true}').toolName).toBe('unknown')
  })

  it.each(['not json', 'null'])('calls %j a failed unknown run', (content) => {
    expect(readToolResult(content)).toEqual({ toolName: 'unknown', success: false, result: 'Unable to parse tool result' })
  })
})
