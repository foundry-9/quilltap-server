/**
 * @jest-environment node
 *
 * The isDangerousChat exception (spec §5): classifier telemetry is read for
 * dynamic backgrounds in exactly one place, `lib/dynamic-backgrounds/eligibility.ts`.
 */

import fs from 'fs'
import path from 'path'
import { REPO_ROOT, listSourceFiles, stripComments } from '../../../helpers/source-tree'

/** Repo-relative paths under `roots`, tests included. */
const walk = (...roots: string[]): string[] => listSourceFiles({ roots, includeTests: true })

function code(rel: string): string {
  return stripComments(fs.readFileSync(path.join(REPO_ROOT, rel), 'utf-8'))
}

describe('dynamic backgrounds read isDangerousChat only in eligibility.ts', () => {
  it('no other file under lib/dynamic-backgrounds reads it', () => {
    const offenders = walk('lib/dynamic-backgrounds')
      .filter((f) => !f.endsWith('/eligibility.ts'))
      .filter((f) => /isDangerousChat/.test(code(f)))
    expect(offenders).toEqual([])
  })

  it('no feature file under app/ or components/ reads it', () => {
    const feature = [
      ...walk('app', 'components'),
      'hooks/useDynamicBackground.ts',
    ].filter((f) => /dynamic-?backgrounds?|DynamicBackground/i.test(code(f)) || /dynamic-backgrounds|DynamicBackground/.test(f))
    const offenders = feature.filter((f) => /isDangerousChat/.test(code(f)))
    expect(offenders).toEqual([])
  })

  it('eligibility.ts does read it, inside one function', () => {
    const src = code('lib/dynamic-backgrounds/eligibility.ts')
    expect(src.match(/isDangerousChat/g)).toHaveLength(1)
  })
})
