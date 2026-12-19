/**
 * `clientUuid()` — the one door for a random id in browser code — and its
 * grep fence. Browsers leave `crypto.randomUUID` undefined outside a secure
 * context, so a page served over plain HTTP from another device threw on every
 * bare call (#705).
 */

import { execFileSync } from 'child_process'
import path from 'path'
import { clientUuid } from '@/lib/utils/client-uuid'

const ROOT = path.resolve(__dirname, '../../../..')
const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

function grep(pattern: string, pathspecs: string[]): string[] {
  try {
    const out = execFileSync('git', ['grep', '--untracked', '-nE', pattern, '--', ...pathspecs], {
      cwd: ROOT,
      encoding: 'utf8',
    })
    return out.split('\n').filter(Boolean)
  } catch (error) {
    if ((error as { status?: number }).status === 1) return []
    throw error
  }
}

describe('clientUuid', () => {
  const original = globalThis.crypto.randomUUID

  afterEach(() => {
    Object.defineProperty(globalThis.crypto, 'randomUUID', {
      value: original,
      configurable: true,
      writable: true,
    })
  })

  it('uses crypto.randomUUID when the context provides it', () => {
    expect(clientUuid()).toMatch(V4)
  })

  it('builds a version 4 id from getRandomValues outside a secure context', () => {
    Object.defineProperty(globalThis.crypto, 'randomUUID', {
      value: undefined,
      configurable: true,
      writable: true,
    })
    const ids = new Set(Array.from({ length: 50 }, () => clientUuid()))
    expect(ids.size).toBe(50)
    for (const id of ids) expect(id).toMatch(V4)
  })
})

it('client code never calls crypto.randomUUID() directly', () => {
  const hits = grep('crypto\\.randomUUID\\(', [
    'app/*.ts',
    'app/*.tsx',
    ':(exclude)app/api/*',
    'components/*.ts',
    'components/*.tsx',
    'hooks/*.ts',
    'hooks/*.tsx',
    'lib/workspace/*.ts',
  ])
  expect(hits).toEqual([])
})
