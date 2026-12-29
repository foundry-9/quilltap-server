/**
 * No request to a model holds an assistant message with no words and no call:
 * a provider may refuse the whole request for one, and the turn fails.
 *
 * What a tool loop adds to its request is built by `buildAssistantToolCallMessages`
 * and `buildAssistantTextMessages` (`tool-call-threading.ts`), which leave such
 * a message out. Each other place that gives a message the assistant role is
 * listed here, with the reason why none of its messages is empty.
 */

import { defineFence } from '../../../../helpers/fence'

defineFence({
  name: 'an assistant message built by hand',
  door: 'buildAssistantTextMessages or buildAssistantToolCallMessages (lib/services/chat-message/tool-call-threading.ts) for a turn just taken, replayStoredHistory (lib/services/console-engine/replayed-history.ts) for stored rows',
  roots: ['lib', 'server'],
  sees: [
    'lib/services/agent-loop/tool-loop-core.ts',
    'lib/services/carina/carina.service.ts',
    'lib/services/help-chat/orchestrator.service.ts',
    'lib/services/chat-message/native-tool-loop.service.ts',
    'lib/services/chat-message/text-tool-loop.service.ts',
  ],
  find: [
    /\brole\s*:\s*(?:[^,;{}|]*?[?:]\s*)?['"`]assistant['"`]/,
    /\brole\s*=\s*['"`]assistant['"`]/,
    /\brole\s*:[^,;{}]*\.toLowerCase\(\)/,
  ],
  allowed: {
    'lib/services/chat-message/tool-call-threading.ts': { matches: 1, reason: 'the door, which writes no message for an empty turn' },
    'lib/chat/context-summary.ts': { matches: 1, reason: 'lines of a transcript that the fold prompt quotes, not messages of a request' },
    'lib/chat/context/message-attribution.ts': { matches: 1, reason: 'stored rows; all three callers leave out the ones with no words' },
    'lib/chat/context/turn-history.ts': { matches: 1, reason: 'stored rows, without the silent ones (isSilentReply)' },
    'lib/chat/context/turn-recall.ts': { matches: 1, reason: 'lines of a transcript for the distiller, the empty ones filtered out' },
    'lib/chat/multi-character-anchor.ts': { matches: 3, reason: "the prefill, which always holds the character's name" },
    'lib/memory/cheap-llm-tasks/chat-tasks.ts': { matches: 1, reason: 'made only when the cleaned text is not empty' },
    'lib/memory/recall/replay.ts': { matches: 1, reason: 'lines of a transcript for the distiller, the empty ones filtered out' },
    'lib/services/chat-message/message-finalizer.service.ts': { matches: 1, reason: 'text to compress, not a message of a request' },
    'lib/services/chat-message/regenerate-swipe.service.ts': { matches: 1, reason: 'hands on the request that the turn built' },
    'lib/services/console-engine/replayed-history.ts': { matches: 2, reason: 'stored rows, without the silent ones (isSilentReply)' },
  },
  catches: [
    "messages.push({ role: 'assistant', content: currentResponse })",
    'const turn = { role: "assistant" as const, content }',
    "const row = { role: own ? 'assistant' : 'user', content }",
    "const row = { role: m.role === 'USER' ? 'user' : 'assistant', content }",
    "const row = { role: m.role.toLowerCase() as 'user' | 'assistant', content }",
    "role = 'assistant'",
  ],
  passes: [
    'messages.push(...buildAssistantTextMessages(currentResponse))',
    "type M = { role: 'user' | 'assistant'; content: string }",
    "if (m.role === 'assistant') return m.content",
    "await repos.chats.addMessage(chatId, { role: 'ASSISTANT', content })",
  ],
})
