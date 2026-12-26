/**
 * What `doc_move_file` and `doc_delete_file` say when they are given a folder,
 * and `doc_copy_file` when it is given a picture (#1124). They pointed to tools
 * that are on no model's tool list, or that a turn without deletions does not
 * offer (#1133), so the call they asked for was refused. The advice now names
 * only tools in the 'full' document set, and none that deletes.
 */

import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler'
import { docCopyFileToolDefinition } from '@/lib/tools/doc-copy-file-tool'
import { buildToolsForProvider } from '@/lib/tools/plugin-tool-builder'
import { resolveDocEditPath, type ResolvedPath } from '@/lib/doc-edit'
import { databaseDocumentExists, databaseFolderExists } from '@/lib/mount-index/database-store'
import { getRepositories } from '@/lib/repositories/factory'
import { promises as fs } from 'fs'
import os from 'os'
import path from 'path'

jest.mock('@/lib/doc-edit', () => ({
  ...jest.requireActual<typeof import('@/lib/doc-edit')>('@/lib/doc-edit'),
  resolveDocEditPath: jest.fn(),
}))
jest.mock('@/lib/mount-index/database-store', () => ({
  ...jest.requireActual<typeof import('@/lib/mount-index/database-store')>('@/lib/mount-index/database-store'),
  databaseDocumentExists: jest.fn(),
  databaseFolderExists: jest.fn(),
}))
jest.mock('@/lib/services/librarian-notifications/writer', () => ({
  documentHiddenFromCharacters: jest.fn(async () => false),
  contentHiddenFromCharacters: jest.fn(() => false),
}))

const context = { userId: 'user-1', chatId: 'chat-1', characterId: 'char-1' } as never
let dir: string

/** The doc_* tools a model with document editing on is offered. */
async function offeredDocTools(): Promise<Set<string>> {
  const tools = await buildToolsForProvider('OPENAI', { docToolsMode: 'full', includePluginTools: false })
  const names = tools.map((tool) => (tool as { function: { name: string } }).function.name)
  return new Set(names.filter((name) => name.startsWith('doc_')))
}

const namedDocTools = (text: string) => text.match(/\bdoc_[a-z_]*[a-z]\b/g) ?? []

beforeEach(async () => {
  jest.clearAllMocks()
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qt-offered-advice-'))
  await fs.mkdir(path.join(dir, 'Drafts'))
})

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

describe.each(['database', 'filesystem'] as const)('a file tool given a folder in a %s store', (mountType) => {
  beforeEach(() => {
    const store = { id: 'mp-1', name: 'Shelf', basePath: dir, mountType, enabled: true, conversionStatus: 'idle' }
    jest.mocked(resolveDocEditPath).mockImplementation(async (_scope, relativePath): Promise<ResolvedPath> => ({
      absolutePath: mountType === 'database' ? '' : path.join(dir, relativePath),
      scope: 'document_store',
      mountPointId: store.id,
      mountPointName: store.name,
      mountType,
      relativePath,
    }))
    jest.mocked(databaseDocumentExists).mockResolvedValue(false)
    jest.mocked(databaseFolderExists).mockImplementation(async (_mp, relativePath) => relativePath === 'Drafts')
    jest.mocked(getRepositories).mockReturnValue({
      characters: {
        findById: jest.fn(async () => ({ id: 'char-1', name: 'Odalys' })),
        findByStorePointerRaw: jest.fn(async () => null),
      },
      chats: { findById: jest.fn(async () => null) },
      docMountPoints: {
        findById: jest.fn(async () => store),
        findEnabled: jest.fn(async () => [store]),
        findAll: jest.fn(async () => [store]),
      },
      docMountDocuments: { findByMountPointAndPath: jest.fn(async () => null) },
      docMountBlobs: { findByMountPointAndPath: jest.fn(async () => null) },
      docMountFileLinks: { findByMountPointAndPath: jest.fn(async () => null) },
    } as never)
  })

  it('doc_move_file says it is a folder and how to move it with the tools on offer', async () => {
    const result = await executeDocEditTool(
      'doc_move_file',
      { scope: 'document_store', mount_point: 'Shelf', path: 'Drafts', new_path: 'Old Drafts' },
      context,
    )

    expect(result.success).toBe(false)
    expect(result.error).toContain('Path is a folder, not a file: Drafts.')
    expect(result.error).toContain('nothing was moved')

    const named = namedDocTools(result.error ?? '')
    expect(new Set(named)).toEqual(new Set(['doc_move_file']))
    expect(result.error).toContain('stays behind empty, unless you have a tool to delete it')
    const offered = await offeredDocTools()
    expect(named.filter((name) => !offered.has(name))).toEqual([])
    expect(offered.has('doc_move_folder')).toBe(false)
  })

  it('doc_delete_file says it is a folder, and names no tool that may be switched off', async () => {
    const result = await executeDocEditTool(
      'doc_delete_file',
      { scope: 'document_store', mount_point: 'Shelf', path: 'Drafts' },
      context,
    )

    expect(result).toMatchObject({
      success: false,
      error: 'Path is a folder, not a file: Drafts. doc_delete_file deletes files only; nothing was deleted.',
    })
  })
})

describe('doc_copy_file given a picture', () => {
  it('has said in its description that it copies text files only (#1132)', () => {
    expect(docCopyFileToolDefinition.function.description)
      .toMatch(/copies text files only .*not pictures or PDFs/i)
  })

  it('says that only text files are copied, and names no other tool', async () => {
    const result = await executeDocEditTool(
      'doc_copy_file',
      { source_mount_point: 'Shelf', source_path: 'maps/harbor.png', dest_mount_point: 'Atlas', dest_path: '' },
      context,
    )

    expect(result.success).toBe(false)
    expect(result.error).toBe(
      'doc_copy_file copies text files only, and maps/harbor.png is not a text file. Nothing was copied.',
    )
    expect(result.error).not.toMatch(/blob/i)
    expect(resolveDocEditPath).not.toHaveBeenCalled()
  })
})
