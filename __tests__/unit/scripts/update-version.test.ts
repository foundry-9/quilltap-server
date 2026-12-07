/**
 * @jest-environment node
 *
 * #527: scripts/update_version.sh is the one stamp for the three version
 * fields (root package.json, packages/quilltap/package.json, the README
 * badge). Each case runs the real script in a throwaway git repository holding
 * copies of the three files, never against the repository itself.
 */
import { spawnSync } from 'child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'

const REPO_ROOT = resolve(__dirname, '../../..')
const SCRIPT = join(REPO_ROOT, 'scripts/update_version.sh')
const FILES = ['package.json', 'packages/quilltap/package.json', 'README.md'] as const

// Keep the user's and the system's git configuration (signing, hooks, default
// branch) out of the throwaway repository.
const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
}

let dir: string

function run(cmd: string, args: string[]) {
  return spawnSync(cmd, args, { cwd: dir, env: GIT_ENV, encoding: 'utf8' })
}

function git(...args: string[]) {
  const result = run('git', args)
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`)
  }
  return result.stdout.trim()
}

function stamp(...args: string[]) {
  return run('bash', [SCRIPT, ...args])
}

function read(file: string) {
  return readFileSync(join(dir, file), 'utf8')
}

function versionOf(file: string) {
  return JSON.parse(read(file)).version as string
}

function badge() {
  const match = read('README.md').match(/badge\/version-([^)?\s]+)\.svg/)
  if (!match) throw new Error('README.md has no version badge')
  return match[1]
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'qt-update-version-'))
  mkdirSync(join(dir, 'packages/quilltap'), { recursive: true })
  for (const file of FILES) copyFileSync(join(REPO_ROOT, file), join(dir, file))
  git('init', '-q')
  git('add', '.')
  git('commit', '-q', '--no-verify', '-m', 'fixture')
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('update_version.sh --set', () => {
  it('writes a dev version into all three fields with a yellow badge', () => {
    const result = stamp('--set', '4.2.0-dev.0')
    expect(result.status).toBe(0)
    expect(versionOf('package.json')).toBe('4.2.0-dev.0')
    expect(versionOf('packages/quilltap/package.json')).toBe('4.2.0-dev.0')
    expect(badge()).toBe('4.2.0--dev.0-yellow')
  })

  it('writes a bugfix version with a yellow badge', () => {
    expect(stamp('--set', '4.1.1-bugfix.0').status).toBe(0)
    expect(versionOf('package.json')).toBe('4.1.1-bugfix.0')
    expect(versionOf('packages/quilltap/package.json')).toBe('4.1.1-bugfix.0')
    expect(badge()).toBe('4.1.1--bugfix.0-yellow')
  })

  it('writes a release version with a green badge', () => {
    expect(stamp('--set', '4.1.0').status).toBe(0)
    expect(versionOf('package.json')).toBe('4.1.0')
    expect(versionOf('packages/quilltap/package.json')).toBe('4.1.0')
    expect(badge()).toBe('4.1.0-green')
  })

  it('keeps the rest of the badge line and of each package.json', () => {
    const before = FILES.map((file) => read(file))
    expect(stamp('--set', '4.1.0').status).toBe(0)
    const after = FILES.map((file) => read(file))
    for (let i = 0; i < FILES.length; i++) {
      const changed = before[i].split('\n').filter((line, n) => line !== after[i].split('\n')[n])
      expect(changed).toHaveLength(1)
    }
    expect(read('README.md')).toContain('badge/version-4.1.0-green.svg?logo=github')
  })

  it.each([['4.1'], ['v4.1.0'], ['4.1.0-beta.1'], ['4.1.0-dev'], ['']])(
    'refuses %p and leaves every file byte-identical',
    (version) => {
      const before = FILES.map((file) => readFileSync(join(dir, file)))
      const result = stamp('--set', version)
      expect(result.status).not.toBe(0)
      FILES.forEach((file, i) => {
        expect(readFileSync(join(dir, file)).equals(before[i])).toBe(true)
      })
    },
  )

  it('refuses --set without a version, and an unknown argument', () => {
    const before = FILES.map((file) => readFileSync(join(dir, file)))
    expect(stamp('--set').status).not.toBe(0)
    expect(stamp('4.1.0').status).not.toBe(0)
    FILES.forEach((file, i) => {
      expect(readFileSync(join(dir, file)).equals(before[i])).toBe(true)
    })
  })
})

describe('update_version.sh with no argument', () => {
  it('writes the base version with a green badge on a branch named release', () => {
    const base = versionOf('package.json').replace(/^(\d+\.\d+\.\d+).*$/, '$1')
    git('checkout', '-q', '-b', 'release')
    const result = stamp()
    expect(result.status).toBe(0)
    expect(versionOf('package.json')).toBe(base)
    expect(versionOf('packages/quilltap/package.json')).toBe(base)
    expect(badge()).toBe(`${base}-green`)
  })
})
