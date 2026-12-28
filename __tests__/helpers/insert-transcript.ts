/**
 * `chats.insertTranscript` for a unit suite that stands in for the chats
 * repository: `store` takes one row, as the table would, and the answer is the
 * repository's own report.
 *
 * As in the real one, a row the schema or a constraint refuses is left out
 * alone, and any other failure stops the insert with a
 * `TranscriptInsertError` that says what had landed. Give `validate: false`
 * for a suite whose rows are only sketched.
 */

import { TranscriptInsertError, type TranscriptInsertReport } from '@/lib/database/repositories/chats-transcript.ops'
import { isConstraintError, isUniqueConstraintError } from '@/lib/database/sqlite-errors'
import { ChatEventSchema, type ChatEvent } from '@/lib/schemas/types'

export function insertTranscriptOver(
  store: (chatId: string, row: ChatEvent) => unknown = () => undefined,
  { validate = true }: { validate?: boolean } = {},
) {
  return jest.fn(async (chatId: string, rows: readonly ChatEvent[], _options?: unknown): Promise<TranscriptInsertReport> => {
    const report: TranscriptInsertReport = { landed: [], messages: 0, refused: [] }
    for (const row of rows) {
      const parsed = validate ? ChatEventSchema.safeParse(row) : { success: true as const, data: row }
      if (!parsed.success) {
        report.refused.push({ id: row?.id ?? '', reason: 'invalid', detail: parsed.error.message })
        continue
      }
      try {
        await store(chatId, parsed.data)
      } catch (error) {
        if (!isConstraintError(error)) throw new TranscriptInsertError('lines', report, error)
        const reason = isUniqueConstraintError(error) ? 'duplicate-id' : 'constraint'
        report.refused.push({ id: row.id, reason, detail: (error as Error).message })
        continue
      }
      report.landed.push(row.id)
      if (row.type === 'message') report.messages++
    }
    return report
  })
}
