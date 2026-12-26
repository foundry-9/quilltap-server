/**
 * A stubbed provider answer as a provider stream.
 *
 * `sendLoggedLLMMessage` (the AI Wizard, AI import, the character optimizer)
 * always reads `streamMessage`; {@link streamingProvider} stubs it.
 * A background cheap-LLM attempt is read with `streamMessage`, an interactive
 * one with `sendMessage`. A test that stubs one `sendMessage` mock can serve
 * both by giving its provider stub
 * `streamMessage: (...args) => answerAsStream(mockSendMessage(...args))`:
 * the answer arrives as one final chunk, and a rejection surfaces when the
 * stream is first read, as a provider's would.
 */

interface StubbedAnswer {
  content: string
  finishReason?: string | null
  usage?: unknown
  cacheUsage?: unknown
  attachmentResults?: unknown
  /** The provider's raw response; its fields join the finish reason's. */
  raw?: Record<string, unknown>
}

export async function* answerAsStream(
  /** What the stubbed `sendMessage` returned: a {@link StubbedAnswer} or a promise of one. */
  answer: unknown,
): AsyncGenerator<any> {
  const settled = (await answer) as StubbedAnswer
  yield {
    content: settled.content,
    done: true,
    usage: settled.usage,
    cacheUsage: settled.cacheUsage,
    ...(settled.attachmentResults ? { attachmentResults: settled.attachmentResults } : {}),
    rawResponse: { ...settled.raw, choices: [{ finish_reason: settled.finishReason ?? null }] },
  }
}

/**
 * A provider stub whose stream is `sendMessage`'s answer, so a test can keep
 * one plain async mock and assert on its calls.
 */
export function streamingProvider<A extends unknown[]>(sendMessage: (...args: A) => unknown) {
  return { streamMessage: (...args: A) => answerAsStream(sendMessage(...args)) }
}
