/**
 * SillyTavern lorebooks (`lib/sillytavern/lorebook.ts`): reading a World Info
 * file and a card's `character_book`, mapping them onto Atlas entries, and
 * writing a World Info file back. Fixtures are invented, in the shapes
 * SillyTavern writes.
 */

import worldInfo from '@/__tests__/fixtures/sillytavern/world-info-gloamreach.json'
import card from '@/__tests__/fixtures/sillytavern/card-with-lorebook.json'
import {
  LorebookFormatError,
  SILLYTAVERN_METADATA_KEY,
  buildCharacterBookFromAtlas,
  buildWorldInfoFromAtlas,
  isRegexLorebookKey,
  lorebookFolderName,
  parseLorebook,
  planLorebookImport,
} from '@/lib/sillytavern/lorebook'

describe('parseLorebook', () => {
  it('reads a World Info file: entries in uid order, regex keys apart, disabled and constant flags', () => {
    const book = parseLorebook(worldInfo)
    expect(book.format).toBe('world-info')
    expect(book.name).toBeNull()
    expect(book.entries.map((e) => e.sourceId)).toEqual(['0', '1', '2', '3', '4', '5', '6'])

    const [lighthouse, order, overview, bell, road] = book.entries
    expect(lighthouse.title).toBe('The Brass Lighthouse')
    expect(lighthouse.keys).toEqual(['Brass Lighthouse', 'lighthouse', 'the Beacon'])
    expect(order.title).toBeNull()
    expect(order.secondaryKeys).toEqual(['lamp', 'vow'])
    expect(overview.constant).toBe(true)
    expect(bell.keys).toEqual(['Hollow Bell'])
    expect(bell.regexKeys).toEqual(['/hollow\\s+bell/i'])
    expect(road.enabled).toBe(false)
  })

  it('reads an array of entries and a comma-separated key string (older World Info files)', () => {
    const book = parseLorebook({ entries: [{ uid: 7, key: 'tower, spire', comment: 'Tower', content: 'Tall.' }] })
    expect(book.format).toBe('world-info')
    expect(book.entries[0]).toMatchObject({ sourceId: '7', keys: ['tower', 'spire'], title: 'Tower' })
  })

  it('reads a whole card for its character book, named after the book', () => {
    const book = parseLorebook(card)
    expect(book.format).toBe('character-book')
    expect(book.name).toBe("Mirabel's Harbour")
    expect(book.entries).toHaveLength(3)
    // use_regex: true is what SillyTavern writes on every exported card; plain keys stay plain.
    expect(book.entries[0]).toMatchObject({ title: 'Tide Tables', keys: ['tide tables', 'tides'], regexKeys: [] })
    expect(book.entries[1]).toMatchObject({ enabled: false, secondaryKeys: ['fog'] })
    expect(book.entries[2].constant).toBe(true)
  })

  it('names a card book with no name of its own after the character', () => {
    const { character_book: { name: _name, ...rest } } = card.data
    const book = parseLorebook({ ...card, data: { ...card.data, character_book: rest } })
    expect(book.name).toBe('Mirabel Quayle')
  })

  it('reads a bare character book (entries with `keys`)', () => {
    const book = parseLorebook(card.data.character_book)
    expect(book.format).toBe('character-book')
    expect(book.entries).toHaveLength(3)
  })

  it('refuses what is not a lorebook', () => {
    expect(() => parseLorebook([])).toThrow(LorebookFormatError)
    expect(() => parseLorebook({ name: 'a card' , spec: 'chara_card_v2', data: { name: 'x' } })).toThrow('carries no lorebook')
    expect(() => parseLorebook({ hello: 'world' })).toThrow('no lorebook entries')
  })

  it('tells a regex key from a plain one', () => {
    expect(isRegexLorebookKey('/bell/i')).toBe(true)
    expect(isRegexLorebookKey('/a/b/')).toBe(true)
    expect(isRegexLorebookKey('and/or')).toBe(false)
    expect(isRegexLorebookKey('bell')).toBe(false)
  })
})

describe('planLorebookImport', () => {
  it('maps World Info onto Atlas entries and counts what does not come along', () => {
    const plan = planLorebookImport(parseLorebook(worldInfo))
    const byName = new Map(plan.items.map((item) => [item.name, item]))

    expect(byName.get('The Brass Lighthouse')).toMatchObject({
      aliases: ['Brass Lighthouse', 'lighthouse', 'the Beacon'],
      archived: false,
    })
    // No title: named by its first key, which is not repeated as an alias.
    expect(byName.get('Order of the Wick')).toMatchObject({ aliases: ['wickkeepers'] })
    // A constant entry with no keys is still filed, by its title, and stays always on.
    expect(byName.get('World overview')).toMatchObject({ aliases: [], alwaysOn: true })
    expect(byName.get('The Brass Lighthouse')).toMatchObject({ alwaysOn: false })
    expect(byName.get('The Hollow Bell')).toMatchObject({ aliases: ['Hollow Bell'] })
    expect(byName.get('Saltmarsh Road')).toMatchObject({ archived: true })
    // The second entry with the same title is numbered.
    expect(byName.get('The Brass Lighthouse (2)')).toMatchObject({ aliases: ['the Beacon'] })

    expect(plan.skipped).toEqual([{ sourceId: '5', label: 'Empty note', reason: 'no-content' }])
    expect(plan.losses).toEqual({ secondaryKeys: 1, regexKeys: 1, droppedKeys: 0, renamed: 1 })
  })

  it('keeps the original entry, less its content, under metadata.sillyTavern', () => {
    const [item] = planLorebookImport(parseLorebook(worldInfo)).items
    const stash = item.metadata[SILLYTAVERN_METADATA_KEY] as { format: string; entry: Record<string, unknown> }
    expect(stash.format).toBe('world-info')
    expect(stash.entry.order).toBe(200)
    expect(stash.entry.content).toBeUndefined()
  })

  it('skips names already in the tier, so a second import files nothing twice', () => {
    const plan = planLorebookImport(parseLorebook(worldInfo), { existingNames: ['the brass lighthouse', 'Saltmarsh Road'] })
    expect(plan.items.map((i) => i.name)).not.toContain('The Brass Lighthouse')
    expect(plan.items.map((i) => i.name)).not.toContain('Saltmarsh Road')
    expect(plan.skipped.filter((s) => s.reason === 'name-taken').map((s) => s.label)).toEqual([
      'The Brass Lighthouse',
      'Saltmarsh Road',
      'The Brass Lighthouse',
    ])
  })

  it('skips an entry with neither a title nor a plain key', () => {
    const plan = planLorebookImport(parseLorebook({ entries: { 0: { uid: 0, key: ['/x/'], comment: '', content: 'text' } } }))
    expect(plan.items).toEqual([])
    expect(plan.skipped).toEqual([{ sourceId: '0', label: '/x/', reason: 'no-name' }])
  })

  it('caps aliases at fifty and drops keys too long to be one', () => {
    const keys = Array.from({ length: 60 }, (_, i) => `key ${i}`)
    keys.push('x'.repeat(201))
    const plan = planLorebookImport(parseLorebook({ entries: { 0: { uid: 0, key: keys, comment: 'Many', content: 'text' } } }))
    expect(plan.items[0].aliases).toHaveLength(50)
    expect(plan.losses.droppedKeys).toBe(11)
  })

  it('maps a card book: disabled entries archived, constant ones always on', () => {
    const plan = planLorebookImport(parseLorebook(card))
    expect(plan.items.map((i) => [i.name, i.archived, i.alwaysOn])).toEqual([
      ['Tide Tables', false, false],
      ['harbour bell', true, false],
      ['Province', false, true],
    ])
    expect(plan.losses.secondaryKeys).toBe(1)
  })
})

describe('lorebookFolderName', () => {
  it('makes one clean folder segment of a book name', () => {
    expect(lorebookFolderName('Gloamreach.json')).toBe('Gloamreach')
    expect(lorebookFolderName('North/South')).toBe('North-South')
    expect(lorebookFolderName('  ')).toBe('')
    expect(lorebookFolderName(null)).toBe('')
    expect(lorebookFolderName('Images')).toBe('Images lore')
  })
})

describe('buildWorldInfoFromAtlas', () => {
  it('writes an imported World Info entry back with its own fields', () => {
    const plan = planLorebookImport(parseLorebook(worldInfo))
    const bell = plan.items.find((i) => i.name === 'The Hollow Bell')!
    const out = buildWorldInfoFromAtlas([{ name: bell.name, aliases: bell.aliases, knowledge: bell.knowledge, metadata: bell.metadata }])
    expect(out.entries['0']).toMatchObject({
      uid: 0,
      comment: 'The Hollow Bell',
      key: ['Hollow Bell', '/hollow\\s+bell/i'],
      content: bell.knowledge,
      position: 4,
      depth: 2,
      disable: false,
    })
  })

  it('leads the keys with the name only when the name was a key (or the entry is native)', () => {
    const plan = planLorebookImport(parseLorebook(worldInfo))
    const order = plan.items.find((i) => i.name === 'Order of the Wick')!
    const out = buildWorldInfoFromAtlas([
      { name: order.name, aliases: order.aliases, knowledge: order.knowledge, metadata: order.metadata },
      { name: 'Copper Kettle', aliases: ['kettle'], knowledge: 'It whistles.', archivedAt: '2026-12-01T00:00:00.000Z', metadata: {} },
      { name: 'House Rules', aliases: [], knowledge: 'No magic indoors.', alwaysOn: true, metadata: {} },
    ])
    expect(out.entries['2']).toMatchObject({ key: ['House Rules'], constant: true })
    expect(out.entries['0'].key).toEqual(['Order of the Wick', 'wickkeepers'])
    expect(out.entries['0'].keysecondary).toEqual(['lamp', 'vow'])
    expect(out.entries['1']).toMatchObject({ key: ['Copper Kettle', 'kettle'], comment: 'Copper Kettle', disable: true, order: 100, selective: true })
  })

  it('writes a card-book entry back under World Info names', () => {
    const plan = planLorebookImport(parseLorebook(card))
    const bell = plan.items.find((i) => i.name === 'harbour bell')!
    const out = buildWorldInfoFromAtlas([{ name: bell.name, aliases: bell.aliases, knowledge: bell.knowledge, metadata: bell.metadata, archivedAt: 'x' }])
    expect(out.entries['0']).toMatchObject({ key: ['harbour bell'], keysecondary: ['fog'], order: 50, position: 0, selectiveLogic: 3, disable: true })
  })

  it('round-trips: an exported file reads back to the same names, aliases and text', () => {
    const first = planLorebookImport(parseLorebook(worldInfo))
    const exported = buildWorldInfoFromAtlas(
      first.items.map((i) => ({ name: i.name, aliases: i.aliases, knowledge: i.knowledge, alwaysOn: i.alwaysOn, metadata: i.metadata, archivedAt: i.archived ? 'x' : null })),
    )
    const again = planLorebookImport(parseLorebook(JSON.parse(JSON.stringify(exported))))
    expect(again.items.map((i) => [i.name, i.aliases, i.knowledge, i.archived, i.alwaysOn])).toEqual(
      first.items.map((i) => [i.name, i.aliases, i.knowledge, i.archived, i.alwaysOn]),
    )
  })
})

describe('buildCharacterBookFromAtlas', () => {
  const book = card.data.character_book
  const fromPlan = (plan: ReturnType<typeof planLorebookImport>) =>
    plan.items.map((i) => ({ name: i.name, aliases: i.aliases, knowledge: i.knowledge, alwaysOn: i.alwaysOn, metadata: i.metadata, archivedAt: i.archived ? 'x' : null }))

  it('keeps the stored book when the character has no Atlas entries', () => {
    expect(buildCharacterBookFromAtlas(book, [], 'Mirabel Quayle')).toBe(book)
    expect(buildCharacterBookFromAtlas(undefined, [], 'Mirabel Quayle')).toBeUndefined()
  })

  it('writes the book back from its own imported entries, with every field it came with', () => {
    const entries = fromPlan(planLorebookImport(parseLorebook(card)))
    const out = buildCharacterBookFromAtlas(book, entries, 'Mirabel Quayle') as { name: string; entries: Array<Record<string, unknown>> }
    expect(out.name).toBe("Mirabel's Harbour")
    expect(out.entries.map((e) => [e.id, e.comment, e.enabled, e.constant])).toEqual([
      [0, 'Tide Tables', true, false],
      [1, 'harbour bell', false, false],
      [2, 'Province', true, true],
    ])
    expect(out.entries[0]).toMatchObject({ keys: ['Tide Tables', 'tides'], insertion_order: 100, position: 'after_char' })
    expect(out.entries[1]).toMatchObject({ secondary_keys: ['fog'], extensions: expect.objectContaining({ selectiveLogic: 3 }) })
  })

  it('the Atlas wins by name; stored entries it does not hold are kept; new Atlas entries are added', () => {
    const entries = fromPlan(planLorebookImport(parseLorebook(card)))
    const tide = { ...entries[0], knowledge: 'Revised tide tables.', alwaysOn: true }
    const kettle = { name: 'Copper Kettle', aliases: ['kettle'], knowledge: 'It whistles.', alwaysOn: false, metadata: {}, archivedAt: null }
    const out = buildCharacterBookFromAtlas(book, [tide, kettle], 'Mirabel Quayle') as { entries: Array<Record<string, unknown>> }
    expect(out.entries.map((e) => e.comment)).toEqual(['Tide Tables', '', 'Province', 'Copper Kettle'])
    expect(out.entries[0]).toMatchObject({ content: 'Revised tide tables.', constant: true })
    // Kept verbatim (not in the Atlas): the original card fields, renumbered.
    expect(out.entries[1]).toMatchObject({ id: 1, keys: ['harbour bell'], enabled: false })
    expect(out.entries[3]).toMatchObject({ keys: ['Copper Kettle', 'kettle'], enabled: true, position: 'before_char', use_regex: true })
  })

  it('a renamed Atlas entry replaces the book entry it came from, not a second copy (#684)', () => {
    const entries = fromPlan(planLorebookImport(parseLorebook(card)))
    const renamed = entries.map((e) =>
      e.name === 'Tide Tables' ? { ...e, name: 'Tide Almanac', knowledge: 'Corrected every spring and autumn.' } : e,
    )
    const out = buildCharacterBookFromAtlas(book, renamed, 'Mirabel Quayle') as { entries: Array<Record<string, unknown>> }
    expect(out.entries).toHaveLength(3)
    expect(out.entries.map((e) => e.comment)).toEqual(['Tide Almanac', 'harbour bell', 'Province'])
    expect(out.entries[0]).toMatchObject({ id: 0, content: 'Corrected every spring and autumn.', insertion_order: 100 })
  })

  it('a new Atlas entry that takes a renamed entry\'s old name is added, not merged into it', () => {
    const entries = fromPlan(planLorebookImport(parseLorebook(card)))
    const renamed = entries.map((e) => (e.name === 'Tide Tables' ? { ...e, name: 'Tide Almanac' } : e))
    const newcomer = { name: 'Tide Tables', aliases: [], knowledge: 'A fresh note.', alwaysOn: false, metadata: {}, archivedAt: null }
    const out = buildCharacterBookFromAtlas(book, [...renamed, newcomer], 'Mirabel Quayle') as { entries: Array<Record<string, unknown>> }
    expect(out.entries.map((e) => e.comment)).toEqual(['Tide Almanac', 'harbour bell', 'Province', 'Tide Tables'])
    expect(out.entries[3]).toMatchObject({ content: 'A fresh note.' })
  })

  it('makes a new book, named after the character, from World Info entries', () => {
    const entries = fromPlan(planLorebookImport(parseLorebook(worldInfo)))
    const out = buildCharacterBookFromAtlas(undefined, entries, 'Mirabel Quayle') as { name: string; entries: Array<Record<string, unknown>> }
    expect(out.name).toBe('Mirabel Quayle')
    const bell = out.entries.find((e) => e.comment === 'The Hollow Bell')!
    expect(bell).toMatchObject({ keys: ['Hollow Bell', '/hollow\\s+bell/i'], position: 'after_char', extensions: expect.objectContaining({ position: 4, depth: 2 }) })
    // And it reads back as the same entries.
    const again = planLorebookImport(parseLorebook({ entries: out.entries }))
    expect(again.items.map((i) => [i.name, i.knowledge, i.alwaysOn, i.archived])).toEqual(entries.map((e) => [e.name, e.knowledge, e.alwaysOn, !!e.archivedAt]))
  })
})
