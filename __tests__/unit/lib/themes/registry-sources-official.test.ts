/**
 * The official registry: in a new list when its public key is configured, on
 * disk from the first read so that the CLI has it too, and not brought back
 * once it is removed.
 */

import fs from 'fs'
import os from 'os'
import path from 'path'

jest.mock('@/lib/logger', () => {
  const l: any = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  l.child = jest.fn(() => l)
  return { logger: l }
})
let themesDir = ''
jest.mock('@/lib/paths', () => ({ getThemesDir: jest.fn(() => themesDir) }))
jest.mock('@/lib/themes/crypto', () => ({
  ...(jest.requireActual('@/lib/themes/crypto') as object),
  OFFICIAL_REGISTRY_PUBLIC_KEY: 'ed25519:OFFICIAL',
}))

import { addSource, getSources, removeSource } from '@/lib/themes/registry-client'

const file = () => path.join(themesDir, 'sources.json')
const names = async () => (await getSources()).map((s) => s.name)

beforeEach(() => {
  themesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-official-'))
})
afterEach(() => {
  fs.rmSync(themesDir, { recursive: true, force: true })
})

it('is written by the first read', async () => {
  expect(await names()).toEqual(['Quilltap Official'])
  expect(JSON.parse(fs.readFileSync(file(), 'utf-8')).sources).toEqual([
    expect.objectContaining({ name: 'Quilltap Official', publicKey: 'ed25519:OFFICIAL', trusted: true, addedAt: expect.any(String) }),
  ])
})

it('is kept by an add that comes first', async () => {
  await addSource({ name: 'mine', url: 'https://mine.example.com/index.json' })
  expect(await names()).toEqual(['Quilltap Official', 'mine'])
})

it('stays removed', async () => {
  expect(await removeSource('Quilltap Official')).toMatchObject({ name: 'Quilltap Official' })
  expect(await names()).toEqual([])
})
