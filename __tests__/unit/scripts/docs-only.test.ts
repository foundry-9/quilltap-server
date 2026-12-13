/**
 * @jest-environment node
 *
 * scripts/docs-only.sh is the one rule for "this change is documentation
 * only", shared by /commit's docs-only mode (which commits with --no-verify)
 * and CI's Test job (which skips the suites for a docs-only pull request).
 * Each case runs the real script in a throwaway git repository, never against
 * the repository itself.
 */
import { spawnSync } from 'child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join, resolve } from 'path'

const REPO_ROOT = resolve(__dirname, '../../..')
const SCRIPT = join(REPO_ROOT, 'scripts/docs-only.sh')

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
let edits = 0

function git(...args: string[]) {
  const result = spawnSync('git', args, { cwd: dir, env: GIT_ENV, encoding: 'utf8' })
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`)
  }
  return result.stdout.trim()
}

// Every write is new content, so staging a tracked file always changes it.
function write(file: string, content = `${file} ${++edits}\n`) {
  mkdirSync(dirname(join(dir, file)), { recursive: true })
  writeFileSync(join(dir, file), content)
}

function stage(...files: string[]) {
  for (const file of files) write(file)
  git('add', '--', ...files)
}

function commit(...files: string[]) {
  stage(...files)
  git('commit', '-q', '--no-verify', '-m', files.join(' '))
  return git('rev-parse', 'HEAD')
}

function check(...args: string[]) {
  return spawnSync('bash', [SCRIPT, ...args], { cwd: dir, env: GIT_ENV, encoding: 'utf8' })
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'qt-docs-only-'))
  git('init', '-q')
  commit('README.md', 'lib/a.ts')
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('docs-only.sh --staged', () => {
  it('passes files under docs/ and .md files outside help/ and plugins/', () => {
    stage(
      'docs/CHANGELOG.md',
      'docs/developer/matrix.csv',
      'README.md',
      '.claude/commands/commit.md',
      'packages/quilltap/README.md',
    )
    const result = check('--staged')
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('  docs      docs/developer/matrix.csv')
    expect(result.stdout).toContain('  docs      .claude/commands/commit.md')
    expect(result.stdout).toContain('docs-only: yes: all 5 changed paths are documentation')
  })

  it.each([['help/chat.md'], ['plugins/dist/qtap-plugin-x/prompts/a.md'], ['lib/b.ts'], ['package.json']])(
    'refuses %p',
    (file) => {
      stage('docs/CHANGELOG.md', file)
      const result = check('--staged')
      expect(result.status).toBe(1)
      expect(result.stdout).toContain(`  NOT DOCS  ${file}`)
      expect(result.stdout).toContain('docs-only: no: 1 of 2 changed paths are not documentation')
    },
  )

  it('counts a deleted file', () => {
    stage('docs/CHANGELOG.md')
    git('rm', '-q', 'lib/a.ts')
    const result = check('--staged')
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('  NOT DOCS  lib/a.ts')
  })

  it('counts the source of a rename into docs/', () => {
    mkdirSync(join(dir, 'docs'))
    git('mv', 'lib/a.ts', 'docs/a.md')
    const result = check('--staged')
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('  NOT DOCS  lib/a.ts')
    expect(result.stdout).toContain('  docs      docs/a.md')
  })

  it('looks only at the index, not the working tree', () => {
    stage('docs/CHANGELOG.md')
    write('lib/a.ts', 'changed but not staged\n')
    write('lib/untracked.ts')
    expect(check('--staged').status).toBe(0)
  })

  it('refuses an empty index', () => {
    const result = check('--staged')
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('docs-only: no: nothing changed')
  })

  it('reads a path with spaces and non-ASCII characters whole', () => {
    stage('docs/Notes on the café.md')
    const result = check('--staged')
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('  docs      docs/Notes on the café.md')
  })
})

describe('docs-only.sh --commit and --range', () => {
  it('judges one commit against its first parent', () => {
    const docs = commit('docs/CHANGELOG.md')
    expect(check('--commit', docs).status).toBe(0)
    const code = commit('lib/b.ts')
    expect(check('--commit', code).status).toBe(1)
    expect(check('--commit', 'HEAD').status).toBe(1)
  })

  it('judges everything between two commits', () => {
    const base = git('rev-parse', 'HEAD')
    commit('docs/one.md')
    const docsHead = commit('CLAUDE.md')
    expect(check('--range', base, docsHead).status).toBe(0)
    const codeHead = commit('app/page.tsx')
    expect(check('--range', base, codeHead).status).toBe(1)
    expect(check('--range', docsHead, docsHead).status).toBe(1)
  })
})

describe('docs-only.sh errors', () => {
  it.each([[[]], [['--commit']], [['--range', 'HEAD']], [['--staged', 'extra']], [['--nope']]])(
    'exits 2 on usage %p',
    (args) => {
      expect(check(...args).status).toBe(2)
    },
  )

  it('exits 2 when git cannot resolve the revision', () => {
    expect(check('--commit', 'no-such-rev').status).toBe(2)
  })
})
