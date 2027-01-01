import { z } from 'zod'

import { encodeFrame } from '@/lib/chat/stream-frames'
import { errorResponse, serverError, serverFailure } from '@/lib/api/responses'
import { publicJob } from '@/lib/background-jobs/public-job'
import { DatabaseUnavailableError, RepositoryReadError } from '@/lib/database/repository-errors'
import { HistoryDocumentUnreadableError } from '@/lib/history/store'
import { ImageGuidanceUnreadableError } from '@/lib/image-gen/guidance-error'
import { ReachUnreadableError } from '@/lib/mount-index/unread-tier'
import { toolFailureText } from '@/lib/tool-failure'
import {
  DATABASE_UNAVAILABLE_TEXT,
  PATH_STAND_IN,
  publicErrorMessage,
  systemErrorCode,
  withoutDiskPaths,
  registerDiskRoots,
  withoutKnownPaths,
  withoutSystemCallPaths,
  withPublicErrors,
} from '@/lib/public-error-text'
import { invalidRowError } from '../../helpers/sqlite-fault'

describe('withoutDiskPaths', () => {
  it.each([
    ["EEXIST: file already exists, mkdir '/srv/quill/files/a b'", 'file already exists (EEXIST)'],
    ["EACCES: permission denied, rename '/x/a.md' -> '/x/b.md'", 'permission denied (EACCES)'],
    ["Failed: ENOENT: no such file or directory, open '/books/Bob's/x.md'", 'Failed: no such file or directory (ENOENT)'],
    ['ENOENT: no such file or directory, mkdir "/volume1/a"', 'no such file or directory (ENOENT)'],
    ['mkdir "/zed/a"', `mkdir ${PATH_STAND_IN}`],
    ['scandir /zed/a', `scandir ${PATH_STAND_IN}`],
    ['SqliteError: unable to open database file: /zed/q/data/quilltap.db', `SqliteError: unable to open database file: ${PATH_STAND_IN}`],
    ['Input file is missing: /var/lib/quilltap/a.png', `Input file is missing: ${PATH_STAND_IN}`],
    ['no /volume1/quilltap/data/a.png', `no ${PATH_STAND_IN}`],
    ['no /books/a.png', `no ${PATH_STAND_IN}`],
    ['no /config/q/data', `no ${PATH_STAND_IN}`],
    ['no /storage/q/data', `no ${PATH_STAND_IN}`],
    ['no /nix/store/q', `no ${PATH_STAND_IN}`],
    ['no ~/iCloud/Quill/a.db', `no ${PATH_STAND_IN}`],
    ['no //nas/share/q/a.db', `no ${PATH_STAND_IN}`],
    ['no \\\\nas\\share\\q\\a.db', `no ${PATH_STAND_IN}`],
    ['no \\\\?\\C:\\Users\\Quill\\a.db', `no ${PATH_STAND_IN}`],
    ['no ../../data/a.db', `no ${PATH_STAND_IN}`],
    ['cannot open /Users/quill/Library/Application Support/Quilltap/data/a.db now', `cannot open ${PATH_STAND_IN} now`],
    ["Cannot find module '/app/plugins/my plug/index.js'", `Cannot find module ${PATH_STAND_IN}`],
    ['spawn /usr/bin/open ENOENT', `spawn ${PATH_STAND_IN} ENOENT`],
    ['failed (/tmp/a/b.zip), gave up', `failed (${PATH_STAND_IN}), gave up`],
    ['could not read C:\\Users\\Quill Pen\\data\\a.db', `could not read ${PATH_STAND_IN}`],
    ['could not load file:///home/quill/a.mjs', `could not load ${PATH_STAND_IN}`],
    ['/home/quill/a.mjs: bad\nat /home/quill/b.mjs', `${PATH_STAND_IN}: bad\nat ${PATH_STAND_IN}`],
    ['at read (/srv/quill/a.js:10:3)', `at read (${PATH_STAND_IN}:10:3)`],
    ['no /Users/ann/My Files/Secret Plan.md', `no ${PATH_STAND_IN}`],
    ['no /Users/ann/My Files/Secret Plan', `no ${PATH_STAND_IN}`],
    ["no /Users/ann/Bob's Files/a letter.md", `no ${PATH_STAND_IN}`],
    ["no '/Users/ann/The Smiths' Files/a.md' here", `no ${PATH_STAND_IN} here`],
    ['no /Users/ann/a,b/c.png', `no ${PATH_STAND_IN}`],
    ['no /Users/ann/Smith, John/letter.md', `no ${PATH_STAND_IN}`],
    ['no /Applications/My.app/Contents/x', `no ${PATH_STAND_IN}`],
    ['/tmp/a.md and other words that/should stay', `${PATH_STAND_IN} and other words that/should stay`],
    ['/home/quill/lore is not writable', `${PATH_STAND_IN} is not writable`],
    ['copy /srv/a to /srv/b', `copy ${PATH_STAND_IN} to ${PATH_STAND_IN}`],
    ['{"path":"C:\\\\Users\\\\ann\\\\a.db","n":1}', `{"path":"${PATH_STAND_IN}","n":1}`],
  ])('%s', (text, told) => {
    expect(withoutDiskPaths(text)).toBe(told)
  })

  it.each([
    'POST https://api.example.com/v1/data/app/tmp/x answered 404',
    'GET /data/models failed: 404',
    "It failed, use E401: bad key, retry 'later'",
    'ERROR: bad input, open the settings',
    'No model at /v1/chat/completions',
    'connect ECONNREFUSED 127.0.0.1:11434',
    'Could not read notes/home/deep.md: that path is a folder, not a file',
    'EISDIR: illegal operation on a directory, read',
    'The provider refused: this and/or that',
    'See qtap://Lore/notes/a.md',
    'Path contains traversal segments (..)',
  ])('leaves %s as it is', (text) => {
    expect(withoutDiskPaths(text)).toBe(text)
  })

  it('answers a long line of path starts promptly', () => {
    const started = Date.now()
    withoutDiskPaths('/home/a '.repeat(20_000))
    withoutDiskPaths(`E${'A'.repeat(100_000)}`)
    withoutDiskPaths(`/home/${'a '.repeat(50_000)}`)
    withoutDiskPaths('/a'.repeat(50_000))
    withoutDiskPaths(`'/home/a${"' /b".repeat(20_000)}`)
    expect(Date.now() - started).toBeLessThan(2_000)
  })
})

describe('a folder this process works in', () => {
  // No other test in this file names a path under these: a registration is for the life of the process.
  beforeAll(() => {
    registerDiskRoots(['/quill-instance', '/quill-instance/deep/', '/ledger', 'C:\\Quill Data', '/Ann Ämes/My Lore', '/', 'relative/x', null, undefined])
  })

  it.each([
    ['no /quill-instance/data/a', `no ${PATH_STAND_IN}`],
    ['it is /quill-instance.', `it is ${PATH_STAND_IN}.`],
    ['no /quill-instance and more words', `no ${PATH_STAND_IN} and more words`],
    ['no /quill-instance/deep/a file.md here', `no ${PATH_STAND_IN} here`],
    ['no "/Ann Ämes/My Lore/a b" here', `no ${PATH_STAND_IN} here`],
    ['at file:///Ann%20%C3%84mes/My%20Lore/a.md', `at ${PATH_STAND_IN}`],
    ['{"p":"C:\\\\Quill Data\\\\a.db"}', `{"p":"${PATH_STAND_IN}"}`],
    ['{"p":"\\/quill-instance\\/a.db"}', `{"p":"${PATH_STAND_IN}"}`],
    ['line\\n/quill-instance/a.md\\n', `line\\n${PATH_STAND_IN}\\n`],
    ['GET /quill-instance/deep/a', `GET ${PATH_STAND_IN}`],
  ])('goes by value: %s', (text, told) => {
    expect(withoutDiskPaths(text)).toBe(told)
    expect(withoutKnownPaths(text)).toBe(told)
  })

  it('matches at a boundary, and leaves a request’s address', () => {
    for (const text of ['/quill-instances/a b', 'x/quill-instance/a', 'https://h/quill-instance/a', 'GET /ledger/models failed']) {
      expect(withoutDiskPaths(text)).toBe(text)
    }
  })

  it('a path the reader sent stays', () => {
    expect(withoutKnownPaths('/quill-instance/lore does not exist', ['/quill-instance/lore'])).toBe('/quill-instance/lore does not exist')
  })

  it('a 4xx loses it, keeps a document’s path and one typed in the request', async () => {
    expect(await errorResponse('Input file is missing: /quill-instance/files/a.md', 400).json()).toEqual({ error: `Input file is missing: ${PATH_STAND_IN}` })
    expect(await errorResponse('File not found: /home/letter.md', 404).json()).toEqual({ error: 'File not found: /home/letter.md' })
    const typed = await errorResponse('/quill-instance/out does not exist', 400, { typed: ['/quill-instance/out'] }).json()
    expect(typed).toEqual({ error: '/quill-instance/out does not exist' })
  })
})

it('publicErrorMessage reads any caught value; systemErrorCode only a system code', () => {
  expect(publicErrorMessage(new Error('Input file is missing: /tmp/q/a.png'))).toBe(`Input file is missing: ${PATH_STAND_IN}`)
  expect(publicErrorMessage(null, 'It failed')).toBe('It failed')
  expect(systemErrorCode(Object.assign(new Error('x'), { code: 'ENOSPC' }))).toBe('ENOSPC')
  expect(systemErrorCode(Object.assign(new Error('x'), { code: 'NOT_FOUND' }))).toBeNull()
  expect(systemErrorCode(undefined)).toBeNull()
})

describe('a read that failed, as an answer and as a tool tells it (S1.P8)', () => {
  const cause = new Error('disk I/O error')
  it.each([
    ['a repository', new RepositoryReadError('chat_disguise_timeline', "Error finding a chat's disguise ledger rows", { cause }), 'Something this needs could not be read just now. Try again in a moment.'],
    ['a database that is not open', new DatabaseUnavailableError('Mount index database is in degraded mode', { cause }), DATABASE_UNAVAILABLE_TEXT],
    ['a reach', new ReachUnreadableError("look through the project's shelves", [{ tier: 'project' }] as never), /^Could not look through the project's shelves: .*Nothing was changed; try again in a moment\.$/],
    ['the guidance for a picture', new ImageGuidanceUnreadableError("the project's style notes", { cause }), /^The easel stands idle: the project's style notes could not be read/],
    ["a history's file", new HistoryDocumentUnreadableError('Knowledge/Standing.md', { cause }), "The history's file Knowledge/Standing.md could not be read"],
  ])('%s', (_what, error, said) => {
    for (const text of [publicErrorMessage(error, 'It failed'), toolFailureText(error, 'a tool', 'It failed')]) {
      if (typeof said === 'string') expect(text).toBe(said)
      else expect(text).toMatch(said)
    }
  })

  it('a database that is not open is not said to be worth another try', () => {
    expect(DATABASE_UNAVAILABLE_TEXT).toMatch(/Restart Quilltap/)
    expect(DATABASE_UNAVAILABLE_TEXT).not.toMatch(/in a moment|degraded|SQLite/)
  })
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

  it('nor in an object of details, or the route’s own keys, however deep', async () => {
    const body = await errorResponse('Failed', 503, {
      details: { files: [{ why: raw, size: 3 }] },
      extra: { statusUrl: '/api/v1/system/startup-status', conflict: { lock: { path: '/home/quill/q.lock' } } },
    }).json()
    expect(body).toEqual({
      error: 'Failed',
      details: { files: [{ why: 'permission denied (EACCES)', size: 3 }] },
      statusUrl: '/api/v1/system/startup-status',
      conflict: { lock: { path: PATH_STAND_IN } },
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

describe('publicErrorMessage of a value that fails its schema (L317)', () => {
  const Row = z.object({
    content: z.string().min(1),
    createdAt: z.iso.datetime(),
    code: z.string().regex(/^\/srv\/[a-z]{2}$/).optional(),
    kind: z.enum(['a', 'b']).optional(),
    seats: z.array(z.object({ name: z.string() })).optional(),
  })
  const told = (value: unknown, schema: z.ZodType = Row): string => {
    const { error } = schema.safeParse(value)
    if (!error) throw new Error('The value fits')
    return publicErrorMessage(error)
  }

  it('names the field in a sentence, not the error as JSON', () => {
    const text = told({ content: 'Winds the clock.', createdAt: 'last Tuesday' })
    expect(text).toContain('createdAt')
    expect(text).not.toMatch(/[[{\n]/)
    expect(text).not.toContain(PATH_STAND_IN)
    expect(text).not.toContain('last Tuesday')
  })

  it('leaves out a pattern and the names of fields it does not know', () => {
    const text = told({ content: 'x', createdAt: '2025-03-04T05:06:07.000Z', code: 'the secret word' })
    expect(text).toMatch(/code/)
    expect(text).not.toMatch(/srv|a-z|secret|a path/)
    expect(told({ 'the secret word': 1 }, z.strictObject({}))).not.toContain('secret')
  })

  it('keeps a plain sentence of our own that speaks of a pattern, and hides one that quotes a pattern', () => {
    const reason = 'className is required for span-styling patterns'
    const Style = z.object({ className: z.string().optional() }).refine((style) => !!style.className, { message: reason, path: ['className'] })
    expect(told({}, Style)).toBe(`className: ${reason}`)
    const Name = z.object({ name: z.string().regex(/^[a-z]+$/, 'does not follow the naming pattern') })
    expect(told({ name: '7' }, Name)).toBe('name: does not follow the naming pattern')
    expect(told({ name: '7' }, z.object({ name: z.string().regex(/secret/) }))).toBe('name: is not in the expected form')
  })

  it('names a field inside a list by its place', () => {
    expect(told({ content: 'x', createdAt: '2025-03-04T05:06:07.000Z', seats: [{ name: 'Una' }, {}] })).toContain('seats.1.name')
  })

  it('names the first few of many and counts the rest', () => {
    const many = z.object(Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`field${i}`, z.string()])))
    const text = told({}, many)
    expect(text).toContain('field0')
    expect(text).toContain('37 more')
    expect(text).not.toContain('field3')
    expect(text.length).toBeLessThan(400)
  })

  it('tells a damaged stored row as it tells a schema error: the row, the first few faults, no pattern', () => {
    const issues = ['colour: Invalid string: must match pattern /^#[0-9a-f]{6}$/', 'name: Required', 'seats.0: Expected an object', 'at: Required', 'by: Required']
    const text = publicErrorMessage(invalidRowError('projects', 'p-1', issues))
    expect(text).toBe('The stored row p-1 of projects is damaged: colour: is not in the expected form; name: Required; seats.0: Expected an object; and 2 more')
    expect(publicErrorMessage(invalidRowError('projects', null, ['(row): Unrecognized key: "the secret word"']))).not.toContain('secret')
  })

  it('takes an error of the same shape from another copy of the library, and one with no issues', () => {
    expect(publicErrorMessage({ name: 'ZodError', message: '[{}]', issues: [{ path: [], message: 'Expected an object' }] })).toContain('Expected an object')
    expect(publicErrorMessage({ name: 'ZodError', message: '[]', issues: [] })).not.toContain('[')
    expect(publicErrorMessage(Object.assign(new Error('Two issues are open'), { issues: ['a'] }))).toBe('Two issues are open')
  })
})
