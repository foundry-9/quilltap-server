/**
 * API.md states in one section which profile by-hand work on a chat runs on
 * (`lib/llm/chat-background-model.ts`). Two actions used to state a rule of
 * their own, and both went out of date when the rule moved into the resolver.
 */

import fs from 'node:fs'
import path from 'node:path'

import { listSourceFiles, REPO_ROOT, stripComments } from '../../../helpers/source-tree'

const ACTIONS = 'server/routes/v1/chats/[id]/actions'
const HEADING = 'The profile by-hand work runs on'
const LINK = '#the-profile-by-hand-work-runs-on'

/** The chat actions that ask the resolver, by the file that holds them. */
const ASKS: Readonly<Record<string, readonly string[]>> = {
  'danger-classification.ts': ['reclassify-danger'],
  'memories.ts': ['queue-memories', 'reextract-memories', 'extract-memories-dry-run'],
  'rebuild-summary.ts': ['rebuild-summary'],
  'recall-replay.ts': ['recall-replay'],
  'title.ts': ['regenerate-title'],
}

const read = (rel: string) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8')
const api = read('docs/developer/API.md')
const section = api.split(`\n#### ${HEADING}\n`)[1]?.split(/\n#{1,4} /)[0] ?? ''

it('knows every chat action that asks for the profile', () => {
  const asking = listSourceFiles({ roots: [ACTIONS] })
    .filter((rel) => /\bresolveChat(BackgroundModel|ExtractionProfileId)\s*\(/.test(stripComments(read(rel))))
    .map((rel) => path.basename(rel))
  expect(asking.sort()).toEqual(Object.keys(ASKS).sort())
})

it('API.md names the resolver and each of those actions in the section', () => {
  expect(section).toContain('resolveChatBackgroundModel')
  expect(Object.values(ASKS).flat().filter((action) => !section.includes(`\`${action}\``))).toEqual([])
})

it.each(['`?action=rebuild-summary` withdraws', '`queue-memories` queues', '`reextract-memories` uses'])(
  'the entry "%s" points to the section',
  (opening) => {
    const from = api.indexOf(`- ${opening}`)
    expect(from).toBeGreaterThan(-1)
    expect(api.slice(from, api.indexOf('\n', from))).toContain(LINK)
  },
)
