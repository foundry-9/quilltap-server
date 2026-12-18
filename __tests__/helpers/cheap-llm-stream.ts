/**
 * A cheap-LLM answer as a provider stream.
 *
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
    rawResponse: { choices: [{ finish_reason: settled.finishReason ?? null }] },
  }
}
