/**
 * `write-document` with `createOnly` on a folder-backed store, against a real
 * folder: Document Mode's "Keep both" must never replace a file, whatever time
 * the file carries. (The database store's half is the link writer's own
 * transaction: `doc-mount-write-metadata.integration.test.ts`.)
 */

import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { writeDocumentResponse } from '@/lib/documents/operator-doc-http'
import { resolveDocEditPath } from '@/lib/doc-edit'

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn(() => ({})) }))
jest.mock('@/lib/doc-edit', () => ({ ...jest.requireActual('@/lib/doc-edit'), resolveDocEditPath: jest.fn() }))

let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qt-create-only-'))
  jest.mocked(resolveDocEditPath).mockImplementation(async (_scope: unknown, rel: string) =>
    ({ absolutePath: path.join(dir, rel), scope: 'general', relativePath: rel }) as never)
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

const write = (filePath: string, content: string, extra: object) =>
  writeDocumentResponse({ characterIds: [] }, { filePath, scope: 'general', content, ...extra }, { subject: 'document', fields: {} })

it('refuses a file dated 1970 and leaves it as it was; a free name is written', async () => {
  const held = path.join(dir, 's (my copy).md')
  await fs.writeFile(held, 'An older copy.')
  await fs.utimes(held, new Date(0), new Date(0))

  const refused = await write('s (my copy).md', 'Mine.', { createOnly: true })
  expect(refused).toMatchObject({ ok: false, response: { status: 409 } })
  expect(await fs.readFile(held, 'utf-8')).toBe('An older copy.')

  await expect(write('s (my copy 2).md', 'Mine.', { createOnly: true })).resolves.toMatchObject({ ok: true })
  expect(await fs.readFile(path.join(dir, 's (my copy 2).md'), 'utf-8')).toBe('Mine.')
})
