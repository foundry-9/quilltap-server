/**
 * What the help pages say about when an edit reaches a chat. A turn builds its
 * prompt from what is stored, so an edit is in the character's next turn, an
 * autonomous room's included. The one exception is a short Courier bundle,
 * which carries no system prompt: a paragraph that promises the next reply says
 * so and links the page that explains it.
 */

import fs from 'fs'
import path from 'path'
import { renderCourierDeltaAsMarkdown, renderCourierRequestAsMarkdown } from '@/lib/llm/courier/render-markdown'

const HELP_DIR = path.join(process.cwd(), 'help')
const page = (name: string) => fs.readFileSync(path.join(HELP_DIR, name), 'utf8')
const docs = fs.readdirSync(HELP_DIR).filter((f) => f.endsWith('.md'))

/** A promise that something which goes into the system prompt is in the next reply. */
const PROMISE =
  /\b(?:edit|change|choice|follow|personality|instructions)[^\n]*\bnext (?:reply|turn|message|time the character speaks)\b|\bnext turn uses your choice\b|\bread the next reply\b/i

/** Pages that tell the reader when an edit of a prompt, or of what goes into one, applies. */
const PROMISING: Record<string, number> = {
  'character-editing.md': 1,
  'character-subprompts.md': 1,
  'character-system-prompts.md': 2,
  'character-system-transparency.md': 1,
  'chat-participants.md': 3,
  'roleplay-templates-settings.md': 1,
  'templates-in-chats.md': 2,
}

/** The paragraphs of a page that promise it, leaving out those about the turn order or a room's notices. */
const promises = (name: string) =>
  page(name).split('\n').filter((line) => PROMISE.test(line) && !/takes effect from the next round|are told in their next turn|speaker selector/.test(line))

it('a short Courier bundle carries no system prompt, so an edit is not in it', () => {
  const full = renderCourierRequestAsMarkdown({
    messages: [{ role: 'system', content: 'Impatient at last.' }, { role: 'user', content: 'Good evening.' }],
    characterName: 'Hesper',
  })
  const short = renderCourierDeltaAsMarkdown({
    events: [{ speaker: 'Olive', content: 'Good evening.', createdAt: '2026-05-02T00:00:00.000Z' }],
    characterName: 'Hesper',
  })
  expect(full.markdown).toContain('Impatient at last.')
  expect(short.markdown).toContain('Good evening.')
  expect(short.markdown).not.toContain('Impatient at last.')
})

it('the Courier page says what to do after an edit', () => {
  const delta = page('the-courier.md').split('## Delta mode')[1].split('\n## ')[0]
  expect(delta.split('\n').filter((line) => /\bedit/.test(line) && /personality/.test(line) && line.includes('**Use full context**'))).toHaveLength(1)
})

it.each(Object.entries(PROMISING))('%s: each promise of the next reply names the Courier exception', (name, count) => {
  const found = promises(name)
  expect(found).toHaveLength(count)
  expect(found.filter((line) => !line.includes('(the-courier.md)'))).toEqual([])
})

it.each(docs)('%s does not say that a chat keeps an earlier version of a character until something rebuilds it', (name) => {
  expect(page(name)).not.toMatch(/keep(?:s)? (?:using )?the earlier version until|until its prompt is next rebuilt/)
})
