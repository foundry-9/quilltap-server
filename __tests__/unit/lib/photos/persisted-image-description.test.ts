/**
 * @jest-environment node
 *
 * The description on file for a stored image (refactor 4.17 Phase 8 part 2):
 * the generation's revised prompt, then its prompt (both from the link's
 * meta), then the caption (the link's, else an older file's row's). Read the
 * same whether or not a `files` row describes the picture. The blind-model
 * fallback and the context builder's budget probe both ask it.
 */

import { findPersistedImageDescription, type PersistedImageDescriptionRepos } from '@/lib/photos/persisted-image-description'

jest.mock('@/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}))

function reposFor(file: {
  description?: string | null
  meta?: Record<string, unknown> | null
  row?: { description: string | null } | null
} | null) {
  const findByIdsOrMountLinkIds = jest.fn(async () => (file?.row ? [{ id: 'row-1', mountLinkId: 'link-1', ...file.row }] : []))
  const repos = {
    docMountFileLinks: {
      findByIdsWithContent: jest.fn(async () => (file ? [{ id: 'link-1', fileName: 'p.webp', relativePath: 'p.webp', description: file.description ?? null }] : [])),
    },
    docMountLinkMeta: {
      findByLinkIds: jest.fn(async () => (file?.meta ? new Map([['link-1', { linkId: 'link-1', category: 'IMAGE', source: 'GENERATED', ...file.meta }]]) : new Map())),
    },
    docMountLinkAliases: { findLegacyFileIdsByLinkId: jest.fn(async () => []) },
    files: { findByIdsOrMountLinkIds },
  } as unknown as PersistedImageDescriptionRepos
  return { repos, findByIdsOrMountLinkIds }
}

describe('findPersistedImageDescription', () => {
  it('answers the revised prompt first, from the meta of a picture with no row', async () => {
    const { repos, findByIdsOrMountLinkIds } = reposFor({
      meta: { generationPrompt: 'a harbour', generationRevisedPrompt: 'A harbour at dawn, fishing boats.' },
      description: 'A caption',
    })
    await expect(findPersistedImageDescription('link-1', repos)).resolves.toEqual({
      text: 'A harbour at dawn, fishing boats.',
      source: 'generation-revised-prompt',
    })
    expect(findByIdsOrMountLinkIds).not.toHaveBeenCalled()
  })

  it('answers the prompt when there is no revision', async () => {
    const { repos } = reposFor({ meta: { generationPrompt: 'a harbour' } })
    await expect(findPersistedImageDescription('link-1', repos)).resolves.toEqual({ text: 'a harbour', source: 'generation-prompt' })
  })

  it('answers the link caption of an upload', async () => {
    const { repos } = reposFor({ meta: { source: 'UPLOADED' }, description: 'A copper kettle.' })
    await expect(findPersistedImageDescription('link-1', repos)).resolves.toEqual({ text: 'A copper kettle.', source: 'stored-description' })
  })

  it('answers an older file\'s row description when its link has no caption', async () => {
    const { repos } = reposFor({ meta: { source: 'UPLOADED' }, row: { description: 'Described on the row only.' } })
    await expect(findPersistedImageDescription('link-1', repos)).resolves.toEqual({
      text: 'Described on the row only.',
      source: 'stored-description',
    })
  })

  it('answers null when nothing is on file, or the id names no link', async () => {
    await expect(findPersistedImageDescription('link-1', reposFor({ meta: { source: 'UPLOADED' } }).repos)).resolves.toBeNull()
    await expect(findPersistedImageDescription('link-1', reposFor(null).repos)).resolves.toBeNull()
  })
})
