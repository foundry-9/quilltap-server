/**
 * `POST /api/v1/images` answers a picture it will not take with a 400 and the
 * reason, for a URL import and for an upload (#919). Those refusals used to
 * reach the middleware as plain errors, and the dialog showed only "Internal
 * server error". So is a store that refuses the picture, with a 409 (L342). A
 * failure to store the picture is still a 500.
 *
 * The image library is the real one; only the network and the store are mocked.
 */

import { POST } from '@/server/routes/v1/images/route'
import { getServerSession } from '@/lib/auth/session'
import { getRepositories, getRepositoriesSafe } from '@/lib/repositories/factory'
import { writeUserUploadToMountStore } from '@/lib/file-storage/user-uploads-bridge'
import { FileOpError } from '@/lib/mount-index/file-op-error'
import { safeFetch, SafeFetchError } from '@/lib/net/safe-fetch'
import { createMockRepositoryContainer, setupAuthMocks } from '@/__tests__/unit/lib/fixtures/mock-repositories'

jest.mock('@/lib/net/safe-fetch', () => ({
  ...jest.requireActual('@/lib/net/safe-fetch'),
  safeFetch: jest.fn(),
}))

jest.mock('@/lib/files/webp-conversion', () => ({
  convertToWebP: jest.fn(async (buffer: Buffer, mimeType: string, filename: string) => ({
    wasConverted: false,
    buffer,
    mimeType,
    filename,
  })),
}))

const mockRepos = createMockRepositoryContainer()
const ROUTE = 'http://localhost:3000/api/v1/images'

function importRequest(url: string): Request {
  return {
    method: 'POST',
    json: jest.fn().mockResolvedValue({ url }),
    url: ROUTE,
    headers: new Headers({ 'Content-Type': 'application/json' }),
  } as unknown as Request
}

function uploadRequest(file: File): Request {
  return {
    method: 'POST',
    formData: jest.fn().mockResolvedValue({ get: (key: string) => (key === 'file' ? file : null) }),
    url: ROUTE,
    headers: new Headers({ 'Content-Type': 'multipart/form-data; boundary=x' }),
  } as unknown as Request
}

function answerWith(status: number, statusText: string, contentType: string) {
  jest.mocked(safeFetch).mockResolvedValue({
    status,
    statusText,
    ok: status >= 200 && status < 300,
    headers: new Headers({ 'content-type': contentType }),
    body: Buffer.from('body'),
  } as never)
}

async function expectRefused(request: Request, reason: RegExp) {
  const response = await POST(request)
  const body = await response.json()
  expect({ status: response.status, error: body.error }).toEqual({
    status: 400,
    error: expect.stringMatching(reason),
  })
  expect(writeUserUploadToMountStore).not.toHaveBeenCalled()
}

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(getRepositories).mockReturnValue(mockRepos as never)
  jest.mocked(getRepositoriesSafe).mockResolvedValue(mockRepos as never)
  setupAuthMocks(jest.mocked(getServerSession) as never, mockRepos, {
    id: 'test-user-id',
    email: 'test@example.com',
    name: 'Test User',
  } as never)
  ;(mockRepos as any).docMountFileLinks = {
    findBySha256: jest.fn().mockResolvedValue([]),
    findByIdsWithContent: jest.fn().mockResolvedValue([]),
  }
  ;(mockRepos as any).docMountLinkMeta = { findByLinkIds: jest.fn().mockResolvedValue(new Map()) }
})

describe('POST /api/v1/images — a refused URL import (#919)', () => {
  it('names the accepted formats when the address is a web page', async () => {
    answerWith(200, 'OK', 'text/html; charset=utf-8')
    await expectRefused(
      importRequest('https://example.com/gallery'),
      /^That address did not answer with a picture Quilltap can use\. It must be a JPEG, PNG, GIF, WebP, AVIF or SVG\.$/,
    )
  })

  it('gives the status of a dead link', async () => {
    answerWith(404, 'Not Found', 'text/html')
    await expectRefused(importRequest('https://example.com/gone.png'), /^Failed to fetch image from URL: 404 Not Found$/)
  })

  it('gives the status when the server sent no reason phrase', async () => {
    answerWith(403, '', 'text/html')
    await expectRefused(importRequest('https://example.com/private.png'), /^Failed to fetch image from URL: 403$/)
  })

  it('gives the reason the address could not be reached', async () => {
    jest.mocked(safeFetch).mockRejectedValue(new SafeFetchError('DNS_FAILED', 'Could not resolve host nowhere.example'))
    await expectRefused(
      importRequest('https://nowhere.example/kettle.png'),
      /^Failed to fetch image from URL: Could not resolve host nowhere\.example$/,
    )
  })

  it('gives the size limit for a picture that is too large', async () => {
    jest.mocked(safeFetch).mockRejectedValue(new SafeFetchError('TOO_LARGE', 'Response exceeds 10485760 bytes'))
    await expectRefused(importRequest('https://example.com/huge.png'), /^Image size exceeds maximum allowed size of 10 MB$/)
  })
})

describe('POST /api/v1/images — a refused upload (#919)', () => {
  it.each([
    ['note.txt', 'text/plain'],
    ['holiday.heic', 'image/heic'],
    ['scan.tiff', 'image/tiff'],
    ['teapot.bmp', 'image/bmp'],
  ])('names the accepted formats in plain words for %s (#1067)', async (name, type) => {
    await expectRefused(
      uploadRequest(new File(['bytes'], name, { type })),
      /^Invalid file type\. Choose a JPEG, PNG, GIF, WebP, AVIF or SVG picture\.$/,
    )
  })

  it('gives the size limit for a file that is too large', async () => {
    const file = new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'huge.png', { type: 'image/png' })
    await expectRefused(uploadRequest(file), /^File size exceeds maximum allowed size of 10 MB$/)
  })
})

/** A small picture that passes every check, so that only the store can refuse it. */
const kettle = () => ({
  name: 'kettle.png',
  type: 'image/png',
  size: 3,
  arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
}) as unknown as File

describe('POST /api/v1/images — a store that refuses the picture (L342)', () => {
  const reason = 'The document store "Quilltap Uploads" is in a folder. Click Convert on its card.'

  it.each([
    ['an import', () => importRequest('https://example.com/kettle.png')],
    ['an upload', () => uploadRequest(kettle())],
  ])('answers %s with a 409 and the reason', async (_how, request) => {
    answerWith(200, 'OK', 'image/png')
    jest.mocked(writeUserUploadToMountStore).mockRejectedValue(new FileOpError(reason, 'CONFLICT'))

    const response = await POST(request())

    expect({ status: response.status, body: await response.json() })
      .toEqual({ status: 409, body: { error: reason, code: 'CONFLICT' } })
  })
})

describe('POST /api/v1/images — a failure of the store stays a 500 (#919)', () => {
  beforeEach(() => {
    jest.mocked(writeUserUploadToMountStore).mockRejectedValue(new Error('the store is not writable'))
  })

  it('on an import', async () => {
    answerWith(200, 'OK', 'image/png')
    const response = await POST(importRequest('https://example.com/kettle.png'))
    expect(writeUserUploadToMountStore).toHaveBeenCalled()
    expect(response.status).toBe(500)
  })

  it('on an upload', async () => {
    const response = await POST(uploadRequest(kettle()))
    expect(writeUserUploadToMountStore).toHaveBeenCalled()
    expect(response.status).toBe(500)
  })
})
