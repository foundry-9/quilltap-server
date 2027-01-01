/**
 * A failed tool call tells the model, and leaves in the transcript, the reason
 * and never a place on the server's disk, whichever tool answered. A success
 * is passed on byte for byte.
 */

import { executeToolCallWithContext, type ToolExecutionContext } from '@/lib/chat/tool-executor'
import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler'
import { executeTerminalReadTool } from '@/lib/tools/handlers/terminal-handler'
import { logger } from '@/lib/logger'
import { RepositoryReadError } from '@/lib/database/repository-errors'
import { OPERATOR_TOOL_OFFER } from '@/lib/tools/effects'
import { publicToolResult, toolFailureText } from '@/lib/tool-failure'
import { withoutDiskPaths } from '@/lib/public-error-text'

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})
jest.mock('@/lib/tools/handlers/doc-edit-handler', () => ({
  ...jest.requireActual('@/lib/tools/handlers/doc-edit-handler'),
  executeDocEditTool: jest.fn(),
}))
jest.mock('@/lib/tools/handlers/terminal-handler', () => ({
  ...jest.requireActual('@/lib/tools/handlers/terminal-handler'),
  executeTerminalReadTool: jest.fn(),
}))

const ROOT = '/srv/quill/files'
const context = { chatId: 'chat-1', userId: 'user-1', toolOffer: OPERATOR_TOOL_OFFER } as ToolExecutionContext
const call = (name: string, args: Record<string, unknown>) => executeToolCallWithContext({ name, arguments: args }, context)

beforeEach(() => jest.clearAllMocks())

describe('the tool executor', () => {
  it('a handler’s failure keeps its reason and the store path, and loses the disk path', async () => {
    const raw = `Could not store notes/a.md: EEXIST: file already exists, mkdir '${ROOT}/notes'`
    jest.mocked(executeDocEditTool).mockResolvedValue({ success: false, error: raw, formattedText: `Error: ${raw}` } as never)
    const outcome = await call('doc_read_file', { path: 'notes/a.md', scope: 'general' })
    expect(outcome.success).toBe(false)
    expect(JSON.stringify(outcome)).not.toContain(ROOT)
    expect(outcome.error).toBe('Could not store notes/a.md: file already exists (EEXIST)')
  })

  it('so does one that is thrown', async () => {
    jest.mocked(executeDocEditTool).mockRejectedValue(new Error(`Input file is missing: ${ROOT}/a.png`))
    const outcome = await call('doc_read_file', { path: 'a.png', scope: 'general' })
    expect(outcome).toMatchObject({ success: false, error: 'Input file is missing: a path on the server' })
    expect(JSON.stringify(jest.mocked(logger.warn).mock.calls)).toContain(ROOT)

    jest.mocked(executeTerminalReadTool).mockRejectedValue(new Error(`spawn ${ROOT}/sh ENOENT`))
    expect(await call('terminal_read', { sessionId: '7f1d1c3e-1b7a-4a55-9d3e-2f6b1f0c9a11' })).toMatchObject({
      success: false,
      error: 'spawn a path on the server ENOENT',
    })
  })

  it('one that could not read something says to try again, and the log says what (S1.P8)', async () => {
    jest.mocked(executeTerminalReadTool).mockRejectedValue(
      new RepositoryReadError('chat_disguise_timeline', "Error finding a chat's disguise ledger rows", { cause: new Error('disk I/O error') }),
    )
    const outcome = await call('terminal_read', { sessionId: '7f1d1c3e-1b7a-4a55-9d3e-2f6b1f0c9a11' })
    expect(outcome).toMatchObject({ success: false, error: 'Something this needs could not be read just now. Try again in a moment.' })
    expect(JSON.stringify(outcome)).not.toMatch(/disguise|disk I\/O/)
    expect(JSON.stringify(jest.mocked(logger.warn).mock.calls)).toContain('chat_disguise_timeline')
  })

  it('a success is what the tool was asked for, paths and all', async () => {
    const text = `The log says: EACCES: permission denied, open '${ROOT}/a.md'`
    jest.mocked(executeDocEditTool).mockResolvedValue({ success: true, result: { content: text }, formattedText: text } as never)
    expect(JSON.stringify(await call('doc_read_file', { path: 'a.md', scope: 'general' }))).toContain(`${ROOT}/a.md`)
  })
})

describe('publicToolResult', () => {
  const failed = (error: string, args: unknown) =>
    publicToolResult({ toolName: 't', success: false, result: { formattedText: error, reason: error, count: 0 }, error, message: error }, args)

  it('cleans every text of a failure and keeps the rest of it', () => {
    const told = 'gone: a path on the server'
    expect(failed(`gone: ${ROOT}/a.md`, {})).toEqual({
      toolName: 't', success: false, result: { formattedText: told, reason: told, count: 0 }, error: told, message: told,
    })
  })

  it('cleans what is nested in it too, and leaves what is no string', () => {
    const at = new Date(0)
    const outcome = publicToolResult(
      { toolName: 't', success: false, error: 'x', result: { errors: [{ path: 'a.md', error: `gone: ${ROOT}/a.md` }], details: { at, deep: [[`${ROOT}/b.md`]] } } },
      {},
    )
    expect(outcome.result).toEqual({
      errors: [{ path: 'a.md', error: 'gone: a path on the server' }],
      details: { at, deep: [['a path on the server']] },
    })
  })

  it('tells a caller back the path it sent, and not a longer one that ends or starts with it', () => {
    const args = { target: { path: '/home/letter.md' } }
    expect(failed('File not found: /home/letter.md. Try another.', args).error).toBe('File not found: /home/letter.md. Try another.')
    expect(failed('No "/home/letter.md" here', args).error).toBe('No "/home/letter.md" here')
    expect(failed(`gone: ${ROOT}/home/letter.md`, args).error).toBe('gone: a path on the server')
    expect(failed('gone: /srv/quill/files/a.md', { path: '/srv/quill' }).error).toBe('gone: a path on the server')
    expect(withoutDiskPaths('gone: /srv/quill pen/a.md', ['/srv/quill'])).toBe('gone: a path on the server')
  })
})

it('toolFailureText tells a store’s own refusal as written and anything else without its path, and logs both', () => {
  const refusal = Object.assign(new Error('File not found: /home/letter.md'), { name: 'PathResolutionError' })
  expect(toolFailureText(refusal, 'doc_read_file')).toBe('File not found: /home/letter.md')
  expect(toolFailureText(new Error(`EACCES: permission denied, open '${ROOT}/a'`), 'doc_read_file')).toBe('permission denied (EACCES)')
  expect(toolFailureText(null, 'doc_read_file', 'It failed')).toBe('It failed')
  expect(JSON.stringify(jest.mocked(logger.warn).mock.calls)).toContain(`${ROOT}/a`)
})
