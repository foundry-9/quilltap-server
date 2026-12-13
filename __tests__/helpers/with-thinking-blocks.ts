/**
 * A parity case with opaque thinking blocks put on every assistant turn that
 * carries tool calls, as Quilltap's tool loops hand them back since #548
 * (`LLMMessage.thinkingBlocks`). Only Anthropic reads the field; every other
 * provider must send and give exactly what its recorded fixture holds.
 */

import type { LLMMessage, LLMParams } from '@quilltap/plugin-sdk'

/** Anthropic-shaped blocks: a signed thinking block and a redacted one. */
export const FOREIGN_THINKING_BLOCKS: unknown[] = [
  { type: 'thinking', thinking: 'A thought another provider made.', signature: 'sig-foreign' },
  { type: 'redacted_thinking', data: 'opaque-foreign-bytes' },
]

export function withThinkingBlocks<T extends { params: Omit<LLMParams, 'model'> }>(testCase: T): T {
  let turns = 0
  const messages = testCase.params.messages.map((message: LLMMessage) => {
    if (message.role !== 'assistant' || !message.toolCalls?.length) return message
    turns++
    return { ...message, thinkingBlocks: FOREIGN_THINKING_BLOCKS }
  })
  if (turns === 0) throw new Error('withThinkingBlocks: the case has no assistant tool-call turn')
  return { ...testCase, params: { ...testCase.params, messages } }
}
