/**
 * The assistant turns of a request that hold nothing: no words and no calls. A
 * provider may refuse the whole request for one (Gemini, for a turn with no
 * parts), so a tool loop must send none.
 */
export function wordlessAssistantTurns(messages: unknown): unknown[] {
  return (messages as Array<{ role: string; content?: string; toolCalls?: unknown[] }>).filter(
    (m) => m.role === 'assistant' && !m.content?.trim() && !m.toolCalls?.length,
  )
}
