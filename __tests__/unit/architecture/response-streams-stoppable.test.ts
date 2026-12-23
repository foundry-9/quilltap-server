/**
 * Every stream the server answers a request with is a run the lock can stop
 * ("A lock stops what it finds running" in docs/developer/rules/api-and-security.md).
 *
 * A request let in before the lock keeps its stream after it, so a file that
 * makes a `ReadableStream` registers with `lib/process/stoppable-runs.ts`
 * (`runStoppable` or `openStoppable`), or opens through one that does. The files
 * that make a stream nobody is waiting on are listed with the reason.
 */

import { readSourceFiles } from '../../helpers/source-tree'

const NOT_A_RUN: Record<string, string> = {
  'lib/characters/archive-service.ts': 'wraps a buffer already in memory for the NDJSON reader',
  'lib/import/ndjson-reader.ts': 'puts peeked bytes back in front of an uploaded body',
  'server/http/compression.ts': 'compresses another stream, and ends when it does',
}

/** Files whose streams register one module down. */
const THROUGH_ANOTHER_DOOR: Record<string, string> = {
  'lib/services/chat-message/turn-stream.ts': 'runWithTurnControl (lib/chat/turn-control.ts) registers the run',
}

const REGISTERS = /\b(?:runStoppable|openStoppable)\(/

const makers = readSourceFiles({ roots: ['lib', 'server', 'app'], exclude: ['lib/ui/'] })
  .filter(({ text }) => /\bnew ReadableStream\b/.test(text))

it('every file that makes a ReadableStream registers it with the lock, or says why not', () => {
  const offenders = makers
    .filter(({ rel, text }) => !REGISTERS.test(text) && !(rel in NOT_A_RUN) && !(rel in THROUGH_ANOTHER_DOOR))
    .map(({ rel }) => rel)
  expect(offenders).toEqual([])
})

it('no listed file has stopped making a stream', () => {
  const made = new Set(makers.map(({ rel }) => rel))
  expect([...Object.keys(NOT_A_RUN), ...Object.keys(THROUGH_ANOTHER_DOOR)].filter((rel) => !made.has(rel))).toEqual([])
})

it('turn control registers the Salon streams', () => {
  const [turnControl] = readSourceFiles({ roots: ['lib/chat/turn-control.ts'] })
  expect(turnControl.text).toMatch(REGISTERS)
  const [turnStream] = readSourceFiles({ roots: ['lib/services/chat-message/turn-stream.ts'] })
  expect(turnStream.text).toMatch(/\brunWithTurnControl\(/)
})
