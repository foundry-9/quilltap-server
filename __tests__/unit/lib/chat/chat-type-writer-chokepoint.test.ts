/**
 * One door for `chatType` on an existing chat (#671): only
 * `ChatsRepository.convertAutonomousRoomToSalon` writes it. A chat is cast
 * with its type (`castChat`, the help and console creators) and keeps it,
 * except that an autonomous room becomes an ordinary chat for good when the
 * operator takes a character in it. Any other update that names `chatType`
 * is a second door.
 *
 * The scan reads each `.update(` / `.updateChat(` call's argument text (to its
 * matching parenthesis) in server/, lib/ and web/src/.
 */

import { defineFence, hitAt, type FenceFile, type Hit } from '../../../helpers/fence'

/** Each `.update(` or `.updateChat(` call whose arguments, to the matching parenthesis, name `chatType`. */
function chatTypeWrites(file: FenceFile): Hit[] {
  const hits: Hit[] = []
  for (const call of file.code.matchAll(/\.(?:update|updateChat)\(/g)) {
    const open = call.index + call[0].length - 1
    let depth = 0
    let end = file.code.length
    for (let i = open; i < file.code.length; i++) {
      if (file.code[i] === '(') depth++
      else if (file.code[i] === ')' && --depth === 0) {
        end = i
        break
      }
    }
    if (/\bchatType\b/.test(file.code.slice(open + 1, end))) hits.push(hitAt(file, call.index, end + 1 - call.index))
  }
  return hits
}

defineFence({
  name: 'chatType on an existing chat',
  door: 'ChatsRepository.convertAutonomousRoomToSalon',
  roots: ['server', 'lib', 'web/src'],
  sees: ['lib/database/repositories/chats.repository.ts', 'server/main.ts', 'web/src/app/app.ts'],
  find: chatTypeWrites,
  allowed: {
    'lib/database/repositories/chats.repository.ts': {
      reason: 'the door itself, convertAutonomousRoomToSalon',
      matches: 1,
    },
  },
  catches: [
    "await repos.chats.update(chatId, { chatType: 'salon' })",
    'await repos.chats.updateChat(chatId, withDefaults({ title: name(chat), chatType }))',
  ],
  passes: [
    'await repos.chats.update(chatId, { title })\nconst kind = chat.chatType',
    "await repos.chats.create({ chatType: 'salon' })",
  ],
})
