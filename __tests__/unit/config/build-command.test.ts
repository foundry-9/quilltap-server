/**
 * One command makes the production build: `npm run build`. CI and the release
 * once spelled the build themselves, so `npm run build` broke without a gate
 * noticing. docs/developer/rules/platform.md, "The server's build".
 */

import fs from 'fs'
import path from 'path'
import { parse } from 'yaml'

import { REPO_ROOT, listSourceFiles, stripComments } from '../../helpers/source-tree'

const read = (file: string): string => fs.readFileSync(path.join(REPO_ROOT, file), 'utf8')

/** The text without its comments: a script's, or the `#` lines of YAML, a Dockerfile or a shell script. */
const commandsOf = (file: string, text: string): string =>
  /\.(?:mjs|js|ts)$/.test(file)
    ? stripComments(text)
    : text
        .split('\n')
        .filter((line) => !/^\s*#/.test(line))
        .join('\n')

const commands = (file: string): string => commandsOf(file, read(file))

/** The build's own command, which only package.json may spell. */
const SPELLS_THE_BUILD = /\bng build\b|\bvite build\b/

const scripts = (JSON.parse(read('package.json')) as { scripts: Record<string, string> }).scripts

describe('the production build', () => {
  it('builds the plugins, then the server, then the Angular app', () => {
    expect(scripts['build:server']).toBe('vite build --app')
    expect(scripts['build:web']).toBe('ng build')
    expect(scripts.build).toBe('npm run build:plugins && npm run build:server && npm run build:web')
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
    expect(files.filter((file) => SPELLS_THE_BUILD.test(commands(file)))).toEqual([])
  })

  it.each([
    ['a script, after a comment on the same line', 'scripts/pack.mjs', '/* pack */ execSync("vite build --app")', true],
    ['a script, after a glob in a string', 'scripts/pack.ts', "const all = 'dist/*.js'\nexecSync('ng build')\nconst done = 1 /* end */", true],
    ['a workflow, after a glob in a path', '.github/workflows/pack.yml', "paths: 'dist/*.js'\nrun: vite build --app", true],
    ['a comment that follows code', 'scripts/pack.js', 'const step = 1 // vite build', false],
    ['a comment in a shell script', 'scripts/pack.sh', '  # vite build', false],
  ])('looks for it in %s', (_what, file, text, found) => {
    expect(SPELLS_THE_BUILD.test(commandsOf(file, text))).toBe(found)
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
