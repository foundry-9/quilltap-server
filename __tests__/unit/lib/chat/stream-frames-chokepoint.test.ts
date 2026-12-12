/**
 * @jest-environment node
 *
 * `encodeFrame` (`lib/chat/stream-frames.ts`) is the only producer of
 * `data: …` bytes on the Salon turn path and on the agent surfaces that share
 * its helpers (refactor 4.12, stream frames §5.2 and Phase 3): the help chat,
 * the console engine, the one-shot tool loop and the runs built on it. No file
 * there spells an SSE frame by hand, nothing re-encodes bytes to tag a
 * concurrent seat, and the pre-4.12 untagged-bag dialect is gone for good.
 */

import fs from 'fs'
import path from 'path'
import { readSourceFiles } from '../../../helpers/source-tree'

const ROOT = process.cwd()
const SCAN_DIRS = [
  // The Salon turn path.
  'lib/services/chat-message',
  'lib/storyteller',
  'lib/chat/turn-manager',
  // The agent surfaces that speak frames through the same helpers.
  'lib/services/help-chat',
  'lib/services/console-engine',
  'lib/services/brahma-console',
  'lib/services/scenario-builder',
  'lib/services/agent-loop',
  'lib/services/atlas-lore',
  'lib/services/wardrobe-design',
]
/** Single files on those surfaces' path: the shared one-shot run response. */
const SCAN_FILES = ['lib/api/agent-run-stream.ts']
/** Where the retired untagged-bag dialect must not come back. */
const LEGACY_SCAN_DIRS = ['lib', 'app', 'components']
const LEGACY_FORBIDDEN = [/\blegacyFrameEncoder\b/, /\btoLegacyBag\b/]

const FORBIDDEN = [/data: \$\{/, /\btagSseChunk\b/, /\btaggingController\b/]

// Colocated tests are scanned too, as they always were; only `__tests__` folders are skipped.
const scan = (roots: string[]) =>
  readSourceFiles({ roots, includeTests: true, exclude: [/(^|\/)__tests__\//] })

describe('Salon stream-frame chokepoint', () => {
  it('no file on the turn path or the agent surfaces builds an SSE frame except stream-frames.ts', () => {
    const files = scan([...SCAN_DIRS, ...SCAN_FILES])
    expect(files.length).toBeGreaterThan(30)

    const offenders: string[] = []
    for (const { rel, text } of files) {
      for (const pattern of FORBIDDEN) {
        if (pattern.test(text)) offenders.push(`${rel}: ${pattern}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('nothing in lib/, app/ or components/ speaks the untagged-bag dialect', () => {
    const files = scan(LEGACY_SCAN_DIRS)
    expect(files.length).toBeGreaterThan(500)

    const offenders: string[] = []
    for (const { rel, text } of files) {
      for (const pattern of LEGACY_FORBIDDEN) {
        if (pattern.test(text)) offenders.push(`${rel}: ${pattern}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('stream-frames.ts is the one place that does', () => {
    const text = fs.readFileSync(path.join(ROOT, 'lib/chat/stream-frames.ts'), 'utf8')
    expect(text.match(/data: \$\{/g)).toHaveLength(1)
  })
})
