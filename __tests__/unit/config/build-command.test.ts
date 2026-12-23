/**
 * The pages have one production build, webpack's, and one command runs it:
 * `npm run build`. CI and the release used to spell `next build --webpack`
 * themselves while `npm run build` ran a bare `next build` (Turbopack), so it
 * broke without a gate noticing; and a Turbopack tree carries the build
 * machine's natives to every platform (bug 90). docs/developer/rules/platform.md,
 * "The server's build".
 */

import fs from 'fs'
import path from 'path'
import { parse } from 'yaml'

import { REPO_ROOT, listSourceFiles } from '../../helpers/source-tree'

const read = (file: string): string => fs.readFileSync(path.join(REPO_ROOT, file), 'utf8')

/** The file without its comment lines (`#`, `//` and block comments). */
const commands = (file: string): string =>
  read(file)
    .split('\n')
    .filter((line) => !/^\s*(#|\/\/|\/?\*)/.test(line))
    .join('\n')

const scripts = (JSON.parse(read('package.json')) as { scripts: Record<string, string> }).scripts

describe('the production build', () => {
  it('builds the pages with webpack, then the server, then the Angular app', () => {
    expect(scripts['build:next']).toBe('npm run build:plugins && next build --webpack')
    expect(scripts['build:server']).toBe('vite build --app')
    expect(scripts['build:web']).toBe('ng build')
    // The default UI is the Angular app: a build without it does not start.
    expect(scripts.build).toBe('npm run build:next && npm run build:server && npm run build:web')
  })

  it.each(['Dockerfile', '.github/workflows/release.yml', 'scripts/build-standalone-tarball.mjs'])('%s runs npm run build', (file) => {
    expect(commands(file)).toMatch(/npm run build(?![:\w])/)
  })

  it("is what CI's Build job runs, through the tarball script", () => {
    expect(scripts['build:standalone']).toBe('node scripts/build-standalone-tarball.mjs')
    expect(commands('.github/workflows/ci.yml')).toMatch(/run: npm run build:standalone$/m)
  })

  it('is spelled out nowhere else', () => {
    const files = [
      'Dockerfile',
      'Dockerfile.ci',
      ...listSourceFiles({ roots: ['.github', 'scripts'], extensions: ['.yml', '.mjs', '.js', '.ts', '.sh', '.ps1'] }),
    ]
    expect(files.filter((file) => /\bnext build\b|\bvite build\b/.test(commands(file)))).toEqual([])
  })
})

describe('the release workflow', () => {
  interface Job { needs?: string | string[]; if?: string; steps: Array<{ run?: string; uses?: string }> }
  const { jobs } = parse(read('.github/workflows/release.yml')) as { jobs: Record<string, Job> }
  const needs = (job: string): string[] => [jobs[job].needs ?? []].flat().flatMap((name) => [name, ...needs(name)])

  it('starts the tarball after packing it and before handing it on', () => {
    const steps = jobs['build-standalone'].steps
    const at = (test: (step: Job['steps'][number]) => boolean): number => steps.findIndex(test)
    const pack = at(({ run }) => run?.includes('build-standalone-tarball.mjs') ?? false)
    const start = at(({ run }) => run === 'node scripts/check-standalone-start.mjs "quilltap-standalone-${GITHUB_REF_NAME}.tar.gz"')
    const upload = at(({ uses }) => uses?.startsWith('actions/upload-artifact@') ?? false)
    expect(pack).toBeGreaterThan(-1)
    expect(start).toBeGreaterThan(pack)
    expect(upload).toBeGreaterThan(start)
  })

  it.each(['build-docker', 'push-docker-manifest', 'create-release', 'publish-npm', 'publish-plugin-sdk'])('%s waits for it', (job) => {
    expect(needs(job)).toContain('build-standalone')
  })
})
