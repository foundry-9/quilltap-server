/**
 * @jest-environment node
 *
 * The description on file for a stored image (refactor 4.17 Phase 8 part 2):
 * the generation's revised prompt, then its prompt (both from the link's
 * meta), then the link's caption. From Phase 11 no `files` row is read (the
 * migration copied older rows' descriptions onto their links). The blind-model
 * fallback and the context builder's budget probe both ask it.
 */

import { findPersistedImageDescription, type PersistedImageDescriptionRepos } from '@/lib/photos/persisted-image-description'

jest.mock('@/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}))

function reposFor(file: {
  description?: string | null
  meta?: Record<string, unknown> | null
} | null) {
  const repos = {
    docMountFileLinks: {
      findByIdsWithContent: jest.fn(async () => (file ? [{ id: 'link-1', fileName: 'p.webp', relativePath: 'p.webp', description: file.description ?? null }] : [])),
    },
    docMountLinkMeta: {
      findByLinkIds: jest.fn(async () => (file?.meta ? new Map([['link-1', { linkId: 'link-1', category: 'IMAGE', source: 'GENERATED', ...file.meta }]]) : new Map())),
    },
  } as unknown as PersistedImageDescriptionRepos
  return { repos }
}

describe('findPersistedImageDescription', () => {
  it('answers the revised prompt first, from the meta of a picture with no row', async () => {
    const { repos } = reposFor({
      meta: { generationPrompt: 'a harbour', generationRevisedPrompt: 'A harbour at dawn, fishing boats.' },
      description: 'A caption',
    })
    await expect(findPersistedImageDescription('link-1', repos)).resolves.toEqual({
      text: 'A harbour at dawn, fishing boats.',
      source: 'generation-revised-prompt',
    })
  })

  it('answers the prompt when there is no revision', async () => {
    const { repos } = reposFor({ meta: { generationPrompt: 'a harbour' } })
    await expect(findPersistedImageDescription('link-1', repos)).resolves.toEqual({ text: 'a harbour', source: 'generation-prompt' })
  })

  it('answers the link caption of an upload', async () => {
    const { repos } = reposFor({ meta: { source: 'UPLOADED' }, description: 'A copper kettle.' })
    await expect(findPersistedImageDescription('link-1', repos)).resolves.toEqual({ text: 'A copper kettle.', source: 'stored-description' })
  })

  it('answers null for a link whose caption is only whitespace', async () => {
    const { repos } = reposFor({ meta: { source: 'UPLOADED' }, description: '   ' })
    await expect(findPersistedImageDescription('link-1', repos)).resolves.toBeNull()
  })

  it('answers null when nothing is on file, or the id names no link', async () => {
    await expect(findPersistedImageDescription('link-1', reposFor({ meta: { source: 'UPLOADED' } }).repos)).resolves.toBeNull()
    await expect(findPersistedImageDescription('link-1', reposFor(null).repos)).resolves.toBeNull()
  })
})
