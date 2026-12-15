/**
 * The words of an agent run's log: one line per tool call, and who is at work.
 */

import {
  agentRunLabel,
  agentRunListLabel,
  describeAgentRunActivity,
  quoteInner,
  readableAddress,
  summarizeSql,
} from '@/lib/agent-runs/describe'

const line = (name: string, args: Record<string, unknown> = {}) => describeAgentRunActivity({ name, arguments: args })

describe('describeAgentRunActivity', () => {
  it('names a store search by its query', () => {
    expect(line('search', { query: '"roadster"' })).toBe('Searching the stores for “roadster”')
    expect(line('doc_grep', { query: 'pawprint' })).toBe('Combing the papers for “pawprint”')
  })

  it('covers the research kit, which replaces doc_grep and doc_list_files where it is offered', () => {
    expect(line('find_documents', { text: 'the Convertible' })).toBe('Looking for documents about “the Convertible”')
    expect(line('find_documents', { name: 'car.md' })).toBe('Looking for a document named “car.md”')
    expect(line('find_documents', { folder: 'Lore' })).toBe('Looking through the documents in Lore')
    expect(line('find_documents')).toBe('Looking through the documents')
    expect(line('list_documents', { folder: 'Wardrobe' })).toBe('Surveying the shelves of Wardrobe')
    expect(line('list_documents', { store: 'general' })).toBe('Surveying the shelves of general')
    expect(line('list_documents')).toBe('Surveying the shelves')
  })

  it('names a document read by its path, or its address, or neither', () => {
    expect(line('doc_read_file', { path: 'Knowledge/lore.md' })).toBe('Reading Knowledge/lore.md')
    expect(line('doc_read_file', { uri: 'qtap://General/lore.md' })).toBe('Reading qtap://General/lore.md')
    expect(line('doc_read_file', { path: 'qtap://Group%20Files%3A%20Aeronauts%20Club/Knowledge/Skyhook%20Aerodrome.md' })).toBe(
      'Reading qtap://Group Files: Aeronauts Club/Knowledge/Skyhook Aerodrome.md',
    )
    expect(line('doc_read_file')).toBe('Reading a document')
    expect(line('doc_read_heading', { path: 'a.md' })).toBe('Consulting a.md')
  })

  it('says which record a lookup is after', () => {
    expect(line('lookup_character', { character: 'Agatha' })).toBe('Looking up Agatha')
    expect(line('lookup_character')).toBe('Looking up a character')
    expect(line('lookup_memories', { query: 'the fire' })).toBe('Turning over the memories for “the fire”')
    expect(line('lookup_memories')).toBe('Turning over the memories')
    expect(line('lookup_messages', { query: 'Duchy' })).toBe('Searching the conversations for “Duchy”')
    expect(line('lookup_conversations')).toBe('Going through the conversations')
    expect(line('lookup_chat_state')).toBe('Taking stock of who is here and what they carry')
    expect(line('lookup_project', { project: 'Malory' })).toBe('Looking up the project Malory')
    expect(line('lookup_group', { group: 'Crew' })).toBe('Looking up the group Crew')
    expect(line('lookup_atlas', { query: 'hall' })).toBe('Consulting the Atlas for “hall”')
    expect(line('lookup_wardrobe')).toBe('Going through the wardrobe')
    expect(line('lookup_pictures', { picture: 'abc' })).toBe('Looking into a picture')
    expect(line('lookup_pictures', { query: 'the lighthouse' })).toBe('Leafing through the pictures for “the lighthouse”')
    expect(line('lookup_pictures')).toBe('Leafing through the pictures')
    expect(line('read_messages', { conversation_id: 'abc' })).toBe('Reading a conversation')
  })

  it('summarises a database query by its statement', () => {
    expect(line('run_sql', { sql: 'SELECT name\n  FROM characters\n WHERE name LIKE \'%Riya%\';' })).toBe(
      "Consulting the ledgers: SELECT name FROM characters WHERE name LIKE '%Riya%'",
    )
    expect(line('run_sql')).toBe('Consulting the ledgers')
  })

  it('covers the wider world and the rest of a chat\'s slate', () => {
    expect(line('search_web', { query: 'Gare du Nord' })).toBe('Consulting the wider world about “Gare du Nord”')
    expect(line('curl', { url: 'https://example.com' })).toBe('Reading https://example.com')
    expect(line('curl')).toBe('Reading a page from the wider world')
    expect(line('generate_image', { prompt: 'a cat' })).toBe('Commissioning a picture')
    expect(line('run_custom', { tool: 'archive_query' })).toBe('Running the custom tool archive_query')
  })

  it('closes in the surface\'s own words when it is given some', () => {
    expect(line('submit_final_response')).toBe('Writing up the answer')
    expect(describeAgentRunActivity({ name: 'submit_final_response' }, { finalLine: 'Inking the entry' })).toBe(
      'Inking the entry',
    )
  })

  it('names a tool it does not know rather than guessing', () => {
    expect(line('mystery')).toBe('Working with mystery')
  })

  it('reads arguments that were flattened for the log', () => {
    // The registry hands arguments on as short scalars.
    expect(line('lookup_memories', { query: 'the fire', limit: 5, full: true })).toBe(
      'Turning over the memories for “the fire”',
    )
  })
})

describe('readableAddress', () => {
  it('decodes a qtap address and leaves a plain path alone', () => {
    expect(readableAddress('qtap://My%20Store/a%20b.md')).toBe('qtap://My Store/a b.md')
    expect(readableAddress('Knowledge/100%25 true.md')).toBe('Knowledge/100%25 true.md')
  })

  it('leaves an address that will not decode as written', () => {
    expect(readableAddress('qtap://Store/100%.md')).toBe('qtap://Store/100%.md')
  })
})

describe('quoteInner', () => {
  it('drops a wrapping pair and gives an inner phrase single quotes', () => {
    expect(quoteInner('"roadster"')).toBe('roadster')
    expect(quoteInner('"Zbinden Trust" Osage Duchy')).toBe('‘Zbinden Trust’ Osage Duchy')
    expect(quoteInner('a "stray quote')).toBe('a stray quote')
  })
})

describe('summarizeSql', () => {
  it('puts a statement on one line without its closing semicolon', () => {
    expect(summarizeSql('  select 1 ;\n')).toBe('select 1')
  })

  it('cuts a long statement', () => {
    const summary = summarizeSql(`SELECT ${'column_name, '.repeat(40)} FROM t`)
    expect(summary).toHaveLength(110)
    expect(summary.endsWith('…')).toBe(true)
  })

  it('is empty for no statement', () => {
    expect(summarizeSql('   ')).toBe('')
  })
})

describe('the headline and the list name', () => {
  it('names the answerer for a Carina run', () => {
    const run = { kind: 'carina' as const, actor: 'Friday', subject: null }
    expect(agentRunLabel(run)).toBe('Friday is looking into the matter…')
    expect(agentRunListLabel(run)).toBe('Friday’s enquiries')
  })

  it('names Brahma for an inline console query', () => {
    const run = { kind: 'brahma' as const, actor: 'Brahma', subject: null }
    expect(agentRunLabel(run)).toBe('Brahma is going through the records…')
    expect(agentRunListLabel(run)).toBe('Brahma’s searches')
  })

  it('names Pascal and the tool for a researched consult', () => {
    const run = { kind: 'custom-tool-research' as const, actor: 'Pascal', subject: 'The Meridian Archive' }
    expect(agentRunLabel(run)).toBe('Pascal is making enquiries for “The Meridian Archive”…')
    expect(agentRunLabel({ ...run, subject: null })).toBe('Pascal is making enquiries…')
    expect(agentRunListLabel(run)).toBe('Pascal’s enquiries')
  })
})
