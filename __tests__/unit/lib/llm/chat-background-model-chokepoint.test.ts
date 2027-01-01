/**
 * One resolver for the model of by-hand work on a chat
 * (`lib/llm/chat-background-model.ts`). A route that runs the cheap-model
 * ladder itself forgets the uncensored desk, and one that takes the first
 * character seat's profile takes one that was removed or whose profile is gone.
 */

import { defineFence, hitAt, type FenceFile, type Hit } from '../../../helpers/fence'

const ACTIONS = 'server/routes/v1/chats/[id]/actions'

defineFence({
  name: 'a route that picks a cheap model',
  door: 'resolveChatBackgroundModel (lib/llm/chat-background-model.ts)',
  roots: ['server/routes'],
  sees: [`${ACTIONS}/title.ts`, `${ACTIONS}/recall-replay.ts`],
  find: /\bgetCheapLLMProvider\s*\(/,
  allowed: {
    'server/routes/v1/images/route.ts': {
      matches: 1,
      reason: 'the pre-screen of an image prompt: often with no chat, and a classifier never goes to the desk',
    },
  },
  catches: ['const cheapLLM = getCheapLLMProvider(\n  anchorProfile, config, profiles)'],
  passes: ["const model = await resolveChatBackgroundModel(chat, 'title')"],
})

/** Every `participants.find(`, or `participants.filter(` of which one is taken, whose test asks for a seat's type or its profile. */
function seatPicks(file: FenceFile): Hit[] {
  const hits: Hit[] = []
  for (const match of file.code.matchAll(/\bparticipants\s*\??\.\s*(find|filter)\(/g)) {
    const start = match.index + match[0].length
    let end = start
    for (let depth = 1; end < file.code.length && depth > 0; end++) {
      if (file.code[end] === '(') depth++
      else if (file.code[end] === ')') depth--
    }
    // A list of seats is not a pick until one is taken from it.
    if (match[1] === 'filter' && !/^\s*(\?\.)?\s*(\[|\.?(at|find|shift)\()/.test(file.code.slice(end))) continue
    if (/\.type\s*===\s*['"]CHARACTER['"]|\.connectionProfileId\b/.test(file.code.slice(start, end - 1))) {
      hits.push(hitAt(file, match.index, end - match.index))
    }
  }
  return hits
}

defineFence({
  name: "a chat action that picks a seat for its profile",
  door: 'resolveChatBackgroundModel (lib/llm/chat-background-model.ts), or presentCharacterSeats (lib/schemas/participant-seats.ts) for the seats',
  roots: [ACTIONS],
  sees: [`${ACTIONS}/title.ts`, `${ACTIONS}/rebuild-summary.ts`, `${ACTIONS}/danger-classification.ts`, `${ACTIONS}/recall-replay.ts`],
  find: seatPicks,
  allowed: {
    [`${ACTIONS}/agent-mode.ts`]: { matches: 1, reason: 'the character whose agent-mode default applies, not a model' },
    [`${ACTIONS}/participants.ts`]: { matches: 3, reason: 'the seats of one named character, by their status' },
    [`${ACTIONS}/run-tool.ts`]: { matches: 2, reason: 'the character a tool is run as, not a model' },
  },
  catches: [
    "const seat = chat.participants.find((p) => p.type === 'CHARACTER')",
    "const seat = chat.participants.find(\n  p => p.type === 'CHARACTER' && p.controlledBy !== 'user' && p.connectionProfileId\n)",
    'const id = chat.participants.find(p => p.connectionProfileId)?.connectionProfileId',
    "const seat = chat.participants.filter((p) => p.type === 'CHARACTER')[0]",
    'const seat = chat.participants.filter((p) => p.connectionProfileId).at(0)',
  ],
  passes: [
    'const id = chat.participants.find((p) => p.id === participantId)?.connectionProfileId',
    'const [first] = presentCharacterSeats(chat)',
    "const cast = chat.participants.filter((p) => p.type === 'CHARACTER')",
  ],
})
