/**
 * @jest-environment node
 *
 * One door for `chatType` on an existing chat (#671): only
 * `ChatsRepository.convertAutonomousRoomToSalon` writes it. A chat is cast
 * with its type (`castChat`, the help and console creators) and keeps it,
 * except that an autonomous room becomes an ordinary chat for good when the
 * operator takes a character in it. Any other update that names `chatType`
 * is a second door.
 *
 * The scan reads each `.update(` / `.updateChat(` call's argument text (to its
 * matching parenthesis) in app/, lib/ and components/.
 */

import { readSourceFiles, stripComments } from '../../../helpers/source-tree'

const ALLOWED = new Set(['lib/database/repositories/chats.repository.ts'])

/** The text between `(` at `open` and its matching `)`. */
function argumentText(source: string, open: number): string {
  let depth = 0
  for (let i = open; i < source.length; i++) {
    const c = source[i]
    if (c === '(') depth++
    else if (c === ')' && --depth === 0) return source.slice(open + 1, i)
  }
  return source.slice(open + 1)
}

describe('chatType has one writer on an existing chat', () => {
  it('appears in no update call outside the chats repository', () => {
    const offenders: string[] = []
    for (const { rel, text } of readSourceFiles({ roots: ['app', 'lib', 'components'] })) {
      if (ALLOWED.has(rel)) continue
      const source = stripComments(text)
      const calls = /\.(update|updateChat)\(/g
      let m: RegExpExecArray | null
      while ((m = calls.exec(source))) {
        if (/\bchatType\b/.test(argumentText(source, m.index + m[0].length - 1))) {
          offenders.push(`${rel} (offset ${m.index})`)
        }
      }
    }
    expect(offenders).toEqual([])
  })

  it('is written by the repository door', () => {
    const [{ text: repo }] = readSourceFiles({ roots: ['lib/database/repositories/chats.repository.ts'] })
    expect(repo).toMatch(/async convertAutonomousRoomToSalon\(/)
    expect(repo).toMatch(/chatType: 'salon', \.\.\.ORDINARY_CHAT_AUTONOMOUS_FIELDS/)
  })
})
