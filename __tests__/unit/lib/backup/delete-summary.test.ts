/**
 * The counted rows of a Delete All Data summary (label and figure), the
 * template rows, and the total of everything removed.
 */

import { SUMMARY_ROWS, TEMPLATE_ROWS, getTotalCount, type DeleteSummary } from '@/lib/backup/delete-summary'

const summary: DeleteSummary = {
  characters: 1,
  chats: 2,
  projects: 3,
  tags: 4,
  files: 5,
  memories: 6,
  apiKeys: 7,
  profiles: { connection: 8, image: 9, embedding: 10 },
  templates: { prompt: 11, roleplay: 12 },
  archiveBundles: 100,
  archiveBundlesKept: true,
}

const shown = (rows: typeof SUMMARY_ROWS) => rows.map((row) => [row.label, row.count(summary)])

describe('delete summary', () => {
  it('shows each figure under its own name, in order', () => {
    expect(shown(SUMMARY_ROWS)).toEqual([
      ['Characters', 1],
      ['Chats', 2],
      ['Projects', 3],
      ['Tags', 4],
      ['Files', 5],
      ['Memories', 6],
      ['API Keys', 7],
      ['Connection Profiles', 8],
      ['Image Profiles', 9],
      ['Embedding Profiles', 10],
    ])
    expect(shown(TEMPLATE_ROWS)).toEqual([
      ['Prompt Templates', 11],
      ['Roleplay Templates', 12],
    ])
  })

  it('totals every row, templates included and archive bundles left out', () => {
    expect(getTotalCount(summary)).toBe(78)
  })
})
