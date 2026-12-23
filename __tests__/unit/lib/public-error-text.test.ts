import { encodeFrame } from '@/lib/chat/stream-frames'
import { errorResponse, serverError, serverFailure } from '@/lib/api/responses'
import { publicJob } from '@/lib/background-jobs/public-job'
import {
  PATH_STAND_IN,
  publicErrorMessage,
  systemErrorCode,
  withoutDiskPaths,
  withoutSystemCallPaths,
  withPublicErrors,
} from '@/lib/public-error-text'

describe('withoutDiskPaths', () => {
  it.each([
    ["EEXIST: file already exists, mkdir '/srv/quill/files/a b'", 'file already exists (EEXIST)'],
    ["EACCES: permission denied, rename '/x/a.md' -> '/x/b.md'", 'permission denied (EACCES)'],
    ["Failed: ENOENT: no such file or directory, open '/books/Bob's/x.md'", 'Failed: no such file or directory (ENOENT)'],
    ['Input file is missing: /var/lib/quilltap/a.png', `Input file is missing: ${PATH_STAND_IN}`],
    ['cannot open /Users/quill/Library/Application Support/Quilltap/data/a.db now', `cannot open ${PATH_STAND_IN} now`],
    ["Cannot find module '/app/plugins/my plug/index.js'", `Cannot find module ${PATH_STAND_IN}`],
    ['spawn /usr/bin/open ENOENT', `spawn ${PATH_STAND_IN} ENOENT`],
    ['failed (/tmp/a/b.zip), gave up', `failed (${PATH_STAND_IN}), gave up`],
    ['could not read C:\\Users\\Quill Pen\\data\\a.db', `could not read ${PATH_STAND_IN}`],
    ['could not load file:///home/quill/a.mjs', `could not load ${PATH_STAND_IN}`],
    ['/home/quill/a.mjs: bad\nat /home/quill/b.mjs', `${PATH_STAND_IN}: bad\nat ${PATH_STAND_IN}`],
  ])('%s', (text, told) => {
    expect(withoutDiskPaths(text)).toBe(told)
  })

  it.each([
    'POST https://api.example.com/v1/data/app/tmp/x answered 404',
    'No model at /v1/chat/completions',
    'connect ECONNREFUSED 127.0.0.1:11434',
    'Could not read notes/home/deep.md: that path is a folder, not a file',
    'EISDIR: illegal operation on a directory, read',
    'The provider refused: this and/or that',
  ])('leaves %s as it is', (text) => {
    expect(withoutDiskPaths(text)).toBe(text)
  })

  it('answers a long line of path starts promptly', () => {
    const started = Date.now()
    withoutDiskPaths('/home/a '.repeat(20_000))
    withoutDiskPaths(`E${'A'.repeat(100_000)}`)
    expect(Date.now() - started).toBeLessThan(2_000)
  })
})

it('publicErrorMessage reads any caught value; systemErrorCode only a system code', () => {
  expect(publicErrorMessage(new Error('Input file is missing: /tmp/q/a.png'))).toBe(`Input file is missing: ${PATH_STAND_IN}`)
  expect(publicErrorMessage(null, 'It failed')).toBe('It failed')
  expect(systemErrorCode(Object.assign(new Error('x'), { code: 'ENOSPC' }))).toBe('ENOSPC')
  expect(systemErrorCode(Object.assign(new Error('x'), { code: 'NOT_FOUND' }))).toBeNull()
  expect(systemErrorCode(undefined)).toBeNull()
})

describe('what an answer is built from', () => {
  const raw = "EACCES: permission denied, open '/books/a.md'"

  it('no 5xx body carries a place on disk, in its sentence or its details', async () => {
    expect(await serverError('Input file is missing: /tmp/q/a.png').json()).toEqual({ error: `Input file is missing: ${PATH_STAND_IN}` })
    expect(await errorResponse(raw, 502, { details: raw }).json()).toEqual({
      error: 'permission denied (EACCES)',
      details: 'permission denied (EACCES)',
    })
  })

  it('a 4xx loses a system error’s path and keeps one the operator typed', async () => {
    expect(await errorResponse(raw, 400).json()).toEqual({ error: 'permission denied (EACCES)' })
    expect(await errorResponse("The path '/home/quill/lore' does not exist.", 400).json()).toEqual({
      error: "The path '/home/quill/lore' does not exist.",
    })
    expect(withoutSystemCallPaths('/home/quill/lore')).toBe('/home/quill/lore')
  })

  it('serverFailure says what failed and at most the code', async () => {
    const response = serverFailure('Failed to read the job', Object.assign(new Error(raw), { code: 'EACCES' }))
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: 'Failed to read the job (EACCES)' })
    expect(await serverFailure('Failed to read the job', new Error(raw)).json()).toEqual({ error: 'Failed to read the job' })
  })

  it('an error frame, a progress event and a job tell the reason alone', () => {
    const frame = new TextDecoder().decode(
      encodeFrame(new TextEncoder(), { kind: 'error', message: 'Failed to generate response', errorType: 'Error', details: raw }),
    )
    expect(frame).toContain('permission denied (EACCES)')
    expect(frame).not.toContain('/books')

    expect(withPublicErrors({ type: 'step_error', error: raw, errors: { chats: raw } })).toEqual({
      type: 'step_error',
      error: 'permission denied (EACCES)',
      errors: { chats: 'permission denied (EACCES)' },
    })
    const plain = { type: 'done' }
    expect(withPublicErrors(plain)).toBe(plain)
    expect(publicJob({ lastError: raw })).toEqual({ lastError: 'permission denied (EACCES)' })
  })
})
