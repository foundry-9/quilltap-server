/**
 * #145: the OpenRouter SDK's 1.5.57 release removed `callModel()` and the
 * `lib/chat-compat` subpath (`fromChatMessages`). The OpenRouter plugin streams
 * over a direct Chat Completions fetch, and since refactor 4.17 (spec 2 Phase
 * 4) uses no SDK at all; nothing in the plugin or the Jest config may name the
 * removed API again.
 */
import { readFileSync } from 'fs'
import { join } from 'path'
import { listSourceFiles } from '../../helpers/source-tree'

const ROOT = join(__dirname, '..', '..', '..')
const FORBIDDEN = /callModel|chat-compat|fromChatMessages/

describe('OpenRouter plugin does not use the removed SDK agent API (#145)', () => {
  const files = listSourceFiles({
    roots: ['plugins/dist/qtap-plugin-openrouter', 'jest.config.ts'],
    extensions: ['.ts'],
    includeTests: true,
  }).map((rel) => join(ROOT, rel))

  it.each(files.map((f) => [f.slice(ROOT.length + 1), f]))('%s names none of callModel / chat-compat / fromChatMessages', (_label, file) => {
    const offending = readFileSync(file, 'utf-8')
      .split('\n')
      .map((line, i) => ({ line, n: i + 1 }))
      .filter(({ line }) => FORBIDDEN.test(line))
      .map(({ line, n }) => `${n}: ${line.trim()}`)
    expect(offending).toEqual([])
  })
})
