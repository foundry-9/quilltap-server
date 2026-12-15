/**
 * SillyTavern character cards in every shape SillyTavern accepts: PNG cards
 * (base64 `chara` / `ccv3` tEXt chunks), CharX archives, and V1 / V2 / V3 /
 * Pygmalion JSON.
 */

import zlib from 'zlib'
import sharp from 'sharp'
import {
  createSTCharacterPNG,
  exportSTCharacter,
  exportSTCharacterV3,
  importSTCharacter,
  normalizeSTCardData,
  parseSTCharacterFile,
  parseSTCharacterPNG,
  stCardTagNames,
} from '@/lib/sillytavern/character'
import { assemblePng, crc32, readCardFromPng, writeCardToPng } from '@/lib/sillytavern/png-card-chunks'

/** A 1×1 RGB PNG with no text chunks. */
function tinyPng(): Buffer {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(1, 0)
  ihdr.writeUInt32BE(1, 4)
  ihdr.writeUInt8(8, 8)
  ihdr.writeUInt8(2, 9)
  return assemblePng(ihdr, zlib.deflateSync(Buffer.from([0, 10, 20, 30])))
}

/** Every tEXt chunk in a PNG as { keyword, text } (text read as Latin-1). */
function textChunks(png: Buffer): Array<{ keyword: string; text: string }> {
  const out: Array<{ keyword: string; text: string }> = []
  let offset = 8
  while (offset < png.length) {
    const length = png.readUInt32BE(offset)
    const type = png.toString('ascii', offset + 4, offset + 8)
    if (type === 'tEXt') {
      const data = png.subarray(offset + 8, offset + 8 + length)
      const nul = data.indexOf(0)
      out.push({ keyword: data.toString('latin1', 0, nul), text: data.toString('latin1', nul + 1) })
    }
    offset += 12 + length
  }
  return out
}

/** Insert a raw tEXt chunk before IEND, the way SillyTavern does. */
function withTextChunk(png: Buffer, keyword: string, text: Buffer): Buffer {
  const data = Buffer.concat([Buffer.from(keyword, 'latin1'), Buffer.from([0]), text])
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const type = Buffer.from('tEXt', 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([type, data])))
  const iend = png.length - 12
  return Buffer.concat([png.subarray(0, iend), length, type, data, crc, png.subarray(iend)])
}

const b64 = (value: unknown) => Buffer.from(Buffer.from(JSON.stringify(value), 'utf8').toString('base64'), 'latin1')

/** A ZIP of stored (uncompressed) entries, enough for a CharX fixture. */
function storedZip(entries: Record<string, Buffer>): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const [name, content] of Object.entries(entries)) {
    const nameBuf = Buffer.from(name, 'utf8')
    const crc = crc32(content)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(content.length, 18)
    local.writeUInt32LE(content.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(content.length, 20)
    central.writeUInt32LE(content.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt32LE(offset, 42)
    locals.push(local, nameBuf, content)
    centrals.push(central, nameBuf)
    offset += local.length + nameBuf.length + content.length
  }
  const centralDir = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(entries).length, 8)
  end.writeUInt16LE(Object.keys(entries).length, 10)
  end.writeUInt32LE(centralDir.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, centralDir, end])
}

const v2Card = {
  spec: 'chara_card_v2',
  spec_version: '2.0',
  data: {
    name: 'Mirela Voss',
    description: 'A lighthouse keeper with a ledger of every ship.',
    personality: 'Dry, patient',
    scenario: 'A storm is coming in.',
    first_mes: 'You are late, {{user}}.',
    mes_example: '<START>\n{{char}}: Late again.',
    system_prompt: 'Write as {{char}}.',
    alternate_greetings: ['Ah, the tide brought you.'],
    tags: ['Nautical', 'mystery', 'nautical'],
    extensions: { talkativeness: '0.8', depth_prompt: { prompt: 'Stay in the lighthouse.', depth: 4 } },
    character_book: { entries: [{ keys: ['lamp'], content: 'The lamp is brass.', enabled: true, insertion_order: 0 }] },
  },
}

const quilltapCharacter = {
  id: 'c1',
  name: 'Tobiah Fenn',
  title: 'Clockmaker',
  description: 'Keeps the town clock.',
  personality: 'Fussy',
  scenarios: [{ id: 's1', title: 'Default', content: 'The clock has stopped.', createdAt: '', updatedAt: '' }],
  firstMessage: 'It is nearly noon.',
  exampleDialogues: '',
  systemPrompts: [{ id: 'p1', name: 'Default', content: 'Be Tobiah.', isDefault: true, createdAt: '', updatedAt: '' }],
  aliases: ['Toby'],
  talkativeness: 0.3,
  sillyTavernData: null,
  createdAt: '2026-01-02T03:04:05.000Z',
  updatedAt: '2026-02-03T04:05:06.000Z',
}

describe('PNG card chunks', () => {
  it('reads a SillyTavern card: base64 JSON in a chara chunk', async () => {
    const png = withTextChunk(tinyPng(), 'chara', b64(v2Card))
    const data = await parseSTCharacterPNG(png)
    expect(data?.name).toBe('Mirela Voss')
    expect(data?.alternate_greetings).toEqual(['Ah, the tide brought you.'])
  })

  it('prefers the ccv3 chunk over chara, and matches keywords in any case', () => {
    const v3 = { spec: 'chara_card_v3', spec_version: '3.0', data: { ...v2Card.data, name: 'From V3', group_only_greetings: [] } }
    let png = withTextChunk(tinyPng(), 'chara', b64(v2Card))
    png = withTextChunk(png, 'CCv3', b64(v3))
    const found = readCardFromPng(png)
    expect(found?.keyword).toBe('ccv3')
    expect((found?.card as typeof v3).data.name).toBe('From V3')
  })

  it('falls back to chara when the ccv3 chunk is broken', () => {
    let png = withTextChunk(tinyPng(), 'ccv3', Buffer.from('not base64 json', 'latin1'))
    png = withTextChunk(png, 'chara', b64(v2Card))
    expect(readCardFromPng(png)?.keyword).toBe('chara')
  })

  it('still reads the unencoded UTF-8 JSON that older Quilltap wrote', async () => {
    const card = { ...v2Card, data: { ...v2Card.data, name: 'Zoë Ångström' } }
    const png = withTextChunk(tinyPng(), 'chara', Buffer.from(JSON.stringify(card), 'utf8'))
    expect((await parseSTCharacterPNG(png))?.name).toBe('Zoë Ångström')
  })

  it('returns null for a PNG without a card, and for bytes that are not a PNG', async () => {
    expect(await parseSTCharacterPNG(tinyPng())).toBeNull()
    expect(await parseSTCharacterPNG(Buffer.from('hello'))).toBeNull()
  })

  it('does not loop forever on a tEXt chunk with no keyword separator', async () => {
    const data = Buffer.from('nokeyword', 'latin1')
    const length = Buffer.alloc(4)
    length.writeUInt32BE(data.length)
    const type = Buffer.from('tEXt', 'ascii')
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(Buffer.concat([type, data])))
    const base = tinyPng()
    const png = Buffer.concat([base.subarray(0, base.length - 12), length, type, data, crc, base.subarray(base.length - 12)])
    expect(await parseSTCharacterPNG(png)).toBeNull()
  })

  it('replaces existing card chunks rather than adding beside them', () => {
    let png = withTextChunk(tinyPng(), 'chara', b64(v2Card))
    png = withTextChunk(png, 'ccv3', b64(v2Card))
    png = withTextChunk(png, 'Comment', Buffer.from('keep me', 'latin1'))
    const rewritten = writeCardToPng(png, { chara: { name: 'new' }, ccv3: { name: 'new3' } })
    const chunks = textChunks(rewritten)
    expect(chunks.map((c) => c.keyword)).toEqual(['Comment', 'chara', 'ccv3'])
    expect(readCardFromPng(rewritten)?.card).toEqual({ name: 'new3' })
  })
})

describe('createSTCharacterPNG', () => {
  it('writes base64 chara (V2) and ccv3 (V3) chunks, as SillyTavern does', async () => {
    const png = await createSTCharacterPNG(quilltapCharacter, undefined, { tagNames: ['Steampunk'] })
    const chunks = textChunks(png)
    expect(chunks.map((c) => c.keyword)).toEqual(['chara', 'ccv3'])

    const chara = JSON.parse(Buffer.from(chunks[0].text, 'base64').toString('utf8'))
    expect(chara.spec).toBe('chara_card_v2')
    expect(chara.data.name).toBe('Tobiah Fenn')
    expect(chara.data.tags).toEqual(['Steampunk'])

    const ccv3 = JSON.parse(Buffer.from(chunks[1].text, 'base64').toString('utf8'))
    expect(ccv3.spec).toBe('chara_card_v3')
    expect(ccv3.spec_version).toBe('3.0')
    expect(ccv3.data.group_only_greetings).toEqual([])
    expect(ccv3.data.nickname).toBe('Toby')
    expect(ccv3.data.creation_date).toBe(Math.floor(Date.parse('2026-01-02T03:04:05.000Z') / 1000))
  })

  it('replaces the stale card inside an avatar that came in as a card', async () => {
    const avatar = withTextChunk(tinyPng(), 'ccv3', b64({ spec: 'chara_card_v3', data: { name: 'Old Name' } }))
    const png = await createSTCharacterPNG(quilltapCharacter, avatar)
    expect(textChunks(png).filter((c) => c.keyword === 'ccv3')).toHaveLength(1)
    expect((await parseSTCharacterPNG(png))?.name).toBe('Tobiah Fenn')
  })

  it('converts a WebP avatar to PNG', async () => {
    const webp = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#336699' } }).webp().toBuffer()
    const png = await createSTCharacterPNG(quilltapCharacter, webp)
    expect(png.subarray(1, 4).toString('ascii')).toBe('PNG')
    expect((await sharp(png).metadata()).width).toBe(4)
    expect((await parseSTCharacterPNG(png))?.name).toBe('Tobiah Fenn')
  })
})

describe('normalizeSTCardData', () => {
  it('reads V1 / TavernAI JSON with the fields at the top level', () => {
    const data = normalizeSTCardData({
      name: 'Old Card',
      description: 'd',
      first_mes: 'hi',
      creatorcomment: "Creator's notes go here.",
      talkativeness: '0.25',
      tags: 'one, two',
    })
    expect(data.name).toBe('Old Card')
    expect(data.creator_notes).toBe('')
    expect(data.extensions?.talkativeness).toBe(0.25)
    expect(data.tags).toEqual(['one', 'two'])
  })

  it('reads V3 JSON and keeps its V3 fields', () => {
    const data = normalizeSTCardData({
      spec: 'chara_card_v3',
      spec_version: '3.0',
      data: { ...v2Card.data, nickname: 'Mira', group_only_greetings: ['Hello, all.'], source: ['https://example.com'] },
    })
    expect(data.nickname).toBe('Mira')
    expect(data.group_only_greetings).toEqual(['Hello, all.'])
  })

  it('reads Pygmalion / Gradio JSON', () => {
    const data = normalizeSTCardData({ char_name: 'Pyg', char_persona: 'persona', char_greeting: 'yo', world_scenario: 'w', example_dialogue: 'ex' })
    expect(data).toMatchObject({ name: 'Pyg', description: 'persona', first_mes: 'yo', scenario: 'w', mes_example: 'ex' })
  })

  it('refuses JSON that is not a card', () => {
    expect(() => normalizeSTCardData({ entries: {} })).toThrow(/not a recognised character card/i)
    expect(() => normalizeSTCardData([1, 2])).toThrow()
  })
})

describe('importSTCharacter', () => {
  it('maps talkativeness, nickname and tags', () => {
    const v3 = { spec: 'chara_card_v3', spec_version: '3.0', data: { ...v2Card.data, nickname: 'Mira' } }
    const imported = importSTCharacter(v3)
    expect(imported.talkativeness).toBe(0.8)
    expect(imported.aliases).toEqual(['Mira'])
    expect(imported.systemPrompts[0].content).toBe('Write as {{char}}.')
    expect(stCardTagNames(normalizeSTCardData(v3))).toEqual(['Nautical', 'mystery'])
  })

  it('keeps the original card, lorebook and all, for the round trip', () => {
    const imported = importSTCharacter(v2Card)
    expect(imported.sillyTavernData.character_book?.entries).toHaveLength(1)
    const exported = exportSTCharacter({ ...quilltapCharacter, sillyTavernData: imported.sillyTavernData })
    expect(exported.data.character_book?.entries[0].content).toBe('The lamp is brass.')
    expect(exported.data.alternate_greetings).toEqual(['Ah, the tide brought you.'])
    expect(exported.data.extensions?.depth_prompt).toEqual({ prompt: 'Stay in the lighthouse.', depth: 4 })
    // current values win over the stored card
    expect(exported.data.name).toBe('Tobiah Fenn')
    expect(exported.data.extensions?.talkativeness).toBe(0.3)
  })
})

describe('exportSTCharacter', () => {
  it('mirrors the V1 fields at the top level, as SillyTavern exports', () => {
    const card = exportSTCharacter(quilltapCharacter, { tagNames: ['a'] })
    expect(card).toMatchObject({
      spec: 'chara_card_v2',
      spec_version: '2.0',
      name: 'Tobiah Fenn',
      description: 'Keeps the town clock.',
      first_mes: 'It is nearly noon.',
      scenario: 'The clock has stopped.',
      talkativeness: 0.3,
      tags: ['a'],
    })
    expect(card.data.system_prompt).toBe('Be Tobiah.')
  })

  it('writes a V3 card SillyTavern and other V3 readers accept', () => {
    const card = exportSTCharacterV3(quilltapCharacter)
    expect(card.spec).toBe('chara_card_v3')
    expect(card.data.group_only_greetings).toEqual([])
  })
})

describe('parseSTCharacterFile', () => {
  it('chooses the format by content, not by file name', async () => {
    const png = withTextChunk(tinyPng(), 'chara', b64(v2Card))
    const parsed = await parseSTCharacterFile(png, 'card.json')
    expect(parsed.format).toBe('png')
    expect(parsed.avatar?.contentType).toBe('image/png')

    const json = await parseSTCharacterFile(Buffer.from('﻿' + JSON.stringify(v2Card)), 'card.png')
    expect(json.format).toBe('json')
    expect(json.avatar).toBeNull()
  })

  it('reads a CharX archive and its main icon', async () => {
    const icon = tinyPng()
    const card = {
      spec: 'chara_card_v3',
      spec_version: '3.0',
      data: {
        ...v2Card.data,
        group_only_greetings: [],
        assets: [
          { type: 'icon', uri: 'embeded://assets/icon/images/other.png', name: 'other', ext: 'png' },
          { type: 'icon', uri: 'embeded://assets/icon/images/main.png', name: 'main', ext: 'png' },
          { type: 'emotion', uri: 'embeded://assets/emotion/happy.png', name: 'happy', ext: 'png' },
        ],
      },
    }
    const zip = storedZip({
      'card.json': Buffer.from(JSON.stringify(card)),
      'assets/icon/images/other.png': Buffer.from('wrong'),
      'assets/icon/images/main.png': icon,
    })
    const parsed = await parseSTCharacterFile(zip, 'mirela.charx')
    expect(parsed.format).toBe('charx')
    expect(parsed.data.name).toBe('Mirela Voss')
    expect(parsed.avatar?.bytes.equals(icon)).toBe(true)
    expect(parsed.avatar?.contentType).toBe('image/png')
  })

  it('refuses a CharX archive with no card.json', async () => {
    await expect(parseSTCharacterFile(storedZip({ 'readme.txt': Buffer.from('hi') }), 'x.charx')).rejects.toThrow(/card\.json/)
  })

  it('refuses a PNG with no card and text that is not JSON', async () => {
    await expect(parseSTCharacterFile(tinyPng(), 'a.png')).rejects.toThrow(/no character card/i)
    await expect(parseSTCharacterFile(Buffer.from('name: yaml'), 'a.yaml')).rejects.toThrow(/unsupported file/i)
  })
})
