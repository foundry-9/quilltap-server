/**
 * Whether an autonomous room is busy is asked at one door, because its run
 * state does not say that a turn is still being written.
 */

import { defineFence } from '../../../helpers/fence'

defineFence({
  name: 'a room is running',
  door: 'whatKeepsRoomBusy (lib/chat/room-busy.ts), for a change that no turn of the room may straddle',
  roots: ['lib', 'server'],
  exclude: ['lib/cli-core/'],
  sees: ['lib/chat/room-busy.ts', 'lib/chat/apply-chat-merge.ts', 'lib/disguises/wear.ts', 'server/routes/v1/chats/[id]/actions/rebuild-summary.ts'],
  find: [/runState\s*[!=]==?\s*['"]running['"]/, /['"]running['"]\s*[!=]==?\s*[\w.?!]*runState\b/],
  allowed: {
    'lib/chat/room-busy.ts': 'the door itself',
    'lib/chat/autonomous-room-readout.ts': 'shows the state on the card',
    'lib/background-jobs/handlers/autonomous-room-schedule-tick.ts':
      'picks the rooms whose slot may begin a run, and those left running with no turn queued',
    'lib/services/chat-message/autonomous-room.service.ts':
      'Start, Pause and Resume act on the run state, and the two reconciles look for a run that was broken off',
    'lib/backup/arrival/room.ts':
      'settles the row of a room from a file before it is created, and ends a run that was under way when the backup was made; no turn of that row exists yet',
  },
  catches: [
    "if (chat.chatType === 'autonomous' && chat.runState === 'running') return conflict('busy')",
    "if (room.runState !== 'running') await change(room)",
    "if ('running' === chat.runState) return conflict('busy')",
    'if (chat.runState === "running") return conflict()',
    'if ("running" === chat.runState) return conflict()',
  ],
  passes: ['if (await whatKeepsRoomBusy(chatId)) return conflict(message)', "await repos.chats.update(id, { runState: 'running' })"],
})

defineFence({
  name: 'the turn at work',
  door: 'whatKeepsRoomBusy (lib/chat/room-busy.ts)',
  roots: ['lib', 'server'],
  sees: ['lib/chat/room-busy.ts', 'lib/database/repositories/background-jobs.repository.ts'],
  find: /findWorkingForChat\(/,
  allowed: {
    'lib/chat/room-busy.ts': 'the door itself',
    'lib/database/repositories/background-jobs.repository.ts': 'defines the read',
  },
  catches: ["const jobs = await repos.backgroundJobs.findWorkingForChat(chatId, 'AUTONOMOUS_ROOM_TURN')"],
  passes: ['const jobs = await repos.backgroundJobs.findPendingForChat(chatId)'],
})

// A turn that changed a face would find itself at work and be refused. No tool
// does; one that is to must be given a way through first.
defineFence({
  name: 'who changes a face',
  door: 'the disguise action of the chat route: a change of face waits for, or is refused by, every turn',
  roots: ['lib', 'server'],
  sees: ['server/routes/v1/chats/[id]/actions/disguise.ts'],
  find: /(?:from\s+|import\()\s*['"](?:@\/lib\/disguises|\.|(?:\.\.\/)+(?:lib\/)?disguises)\/wear(?:\.ts)?['"]/,
  allowed: { 'server/routes/v1/chats/[id]/actions/disguise.ts': "the operator's own request" },
  catches: [
    "import { putOnDisguise } from '@/lib/disguises/wear'",
    "const { putOnDisguise } = await import('@/lib/disguises/wear')",
    "export { putOnDisguise } from './wear'",
    "import { putOnDisguise } from '../disguises/wear'",
    "import { putOnDisguise } from '../../lib/disguises/wear'",
    "const { putOnDisguise } = await import('../disguises/wear')",
    "import { putOnDisguise } from '@/lib/disguises/wear.ts'",
  ],
  passes: ["import { WearRefusal } from '@/lib/disguises/wear-room'"],
})
