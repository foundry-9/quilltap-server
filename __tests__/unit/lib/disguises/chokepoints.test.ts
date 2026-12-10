/**
 * @jest-environment node
 *
 * The Disguises' grep fences (disguises spec, "Tests"): one binder of the
 * folder store, one writer of `Disguises/` files, one door for the link
 * policy, and a location that publishes `disguises` on every write and never
 * on a read.
 */

import { execFileSync } from 'child_process'
import { readFileSync } from 'fs'
import path from 'path'

const ROOT = path.resolve(__dirname, '../../../..')

// No shell, as the Atlas's fences: `git grep` exits 1 when nothing matches.
function grep(pattern: string, dirs: string[]): string[] {
  try {
    const out = execFileSync('git', ['grep', '--untracked', '-lE', pattern, '--', ...dirs], {
      cwd: ROOT,
      encoding: 'utf8',
    })
    return out.split('\n').filter(Boolean)
  } catch (error) {
    if ((error as { status?: number }).status === 1) return []
    throw error
  }
}

const SOURCE = ['lib/*.ts', 'app/*.ts', 'app/*.tsx', 'components/*.tsx', 'components/*.ts', 'hooks/*.ts', 'packages/*.ts']

it('only lib/disguises/vault-writes.ts binds the folder store for disguises', () => {
  const binders = grep('createItemFolderStore<DisguiseRecord>|kind: .disguises.,', SOURCE)
    .filter((f) => readFileSync(path.join(ROOT, f), 'utf8').includes('createItemFolderStore'))
  expect(binders).toEqual(['lib/disguises/vault-writes.ts'])
})

it('nothing outside lib/disguises/ writes a disguise file through the writer', () => {
  const writers = grep('(create|update|delete)Disguises?(Many)?InMount', SOURCE)
  // The 4.17 Phase 4 boot step re-addresses disguise portraits (`imageFileId`)
  // through the writer's guarded `updateMany`, as it does every item family's.
  expect(writers.filter((f) => ![
    'lib/disguises/vault-writes.ts',
    'lib/disguises/location.ts',
    'lib/startup/settle-legacy-file-references.ts',
  ].includes(f))).toEqual([])
  const projectors = grep('projectArrayIntoVaultFolder\\(', ['lib/disguises/*.ts'])
  expect(projectors).toEqual([])
})

it('policyFromContent has no caller outside lib/doc-edit/document-policy.ts', () => {
  const callers = grep('policyFromContent\\(', SOURCE)
  expect(callers.filter((f) => f !== 'lib/doc-edit/document-policy.ts')).toEqual([])
  // Nor is it re-exported for one.
  const reexports = grep('policyFromContent', ['lib/doc-edit/index.ts'])
  expect(reexports).toEqual([])
})

it('disguises are never embedded: the writer asks the embedding scheduler for nothing', () => {
  const text = readFileSync(path.join(ROOT, 'lib/disguises/vault-writes.ts'), 'utf8')
  expect(text).not.toMatch(/embedding-scheduler|enqueueEmbedding|embedAfter\(/)
})

it('the location publishes through the kernel writer under the disguises topic', () => {
  const text = readFileSync(path.join(ROOT, 'lib/disguises/location.ts'), 'utf8')
  expect(text).toContain("locationWriter('disguises'")
  expect(text).not.toMatch(/publishRealtime\(/)
})

it('the outward brand is applied in one file', () => {
  const branders = grep('as OutwardCharacter([^A-Za-z]|$)', SOURCE)
  expect(branders).toEqual(['lib/characters/outward/brand.ts'])
})

it('only wear.ts and the arrival step write the disguise ledger at runtime', () => {
  const writers = grep('disguiseTimeline\\.record\\(', SOURCE)
  expect(writers.sort()).toEqual(['lib/disguises/arrival.ts', 'lib/disguises/wear.ts'])
})

it('only lib/post-office/ reads or writes held mail', () => {
  const users = grep('repos\\(\\)\\.heldMail|repos\\.heldMail|\\.heldMail\\.', SOURCE)
    .filter((f) => !f.startsWith('lib/database/repositories/') && !f.startsWith('lib/backup/') && !f.startsWith('lib/export/') && !f.startsWith('lib/import/'))
  expect(users).toEqual(['lib/post-office/held-mail.ts'])
})

it('the ledger is read on a prompt path only through the door and the disguise modules', () => {
  const readers = grep("from '@/lib/disguises/ledger-loader'|from './ledger-loader'", SOURCE)
  const allowed = (f: string) =>
    f.startsWith('lib/characters/outward/') ||
    f.startsWith('lib/disguises/') ||
    f.startsWith('lib/post-office/') ||
    f === 'lib/chat/speaker-names.ts' ||
    // Not prompt paths: the extraction context, casting defaults and arrivals.
    f === 'lib/memory/extraction/context.ts' ||
    f.startsWith('lib/chat/opening/')
  expect(readers.filter((f) => !allowed(f))).toEqual([])
  // Nor is the read re-exported under another name for a caller to reach it.
  expect(grep('loadDisguiseLedger as ', SOURCE)).toEqual([])
})

it('a cast is built only by the door: callers use loadOutwardCast, never buildOutwardCast', () => {
  const builders = grep('buildOutwardCast\\(', SOURCE).filter(
    (f) =>
      !f.startsWith('lib/characters/outward/') &&
      !f.startsWith('lib/disguises/') &&
      !f.includes('__tests__/'),
  )
  expect(builders).toEqual([])
})
