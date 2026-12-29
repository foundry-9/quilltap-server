/**
 * The ratchet on repository mocks made by hand.
 *
 * A mock may fail in ways the real repository cannot, or have a method that is
 * gone, and the suite passes all the same. `fakeRepositories`
 * (`__tests__/helpers/fake-repositories.ts`) is tied to the real container, so
 * neither can happen. What the tests did before it is counted here, file by
 * file, in `architecture/repository-mocks.json`:
 *
 * - `byHand`: a mock factory for a module that hands out the container;
 * - `cast`: a container given to `getRepositories` where the types do not check
 *   it, wherever in the file it was cast, or the error silenced;
 * - `rejectedRead`: a read made to fail by hand.
 *
 * The counts equal the tree. They only shrink: a new file, or a higher count,
 * is moved onto `fakeRepositories` and never written into the list.
 *
 * `untraced` keeps the last count true. Every way to fail a mock asks one door
 * what the mock stands for (`methodsOf` in the helper), and a failure that the
 * door cannot follow, on something that looks like a read, is refused here. So a
 * way of writing it that the search does not know cannot pass unseen.
 *
 * `ghost`, a stub of a method or a repository that the container does not have,
 * has no list. There are none, but for the ones below that are the point of
 * their tests. It is found however the test hands its container over: to
 * `getRepositories`, to `fakeRepositories`, or straight to the subject.
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'

import { classifyRepositoryMethod } from '@/lib/repositories/method-classification'
import { findRepositoryMocks, REPOSITORY_MOCK_KINDS, RETIRED_REPOSITORIES, type ContainerShape, type RepositoryMockHit, type RepositoryMockKind } from '../../helpers/repository-mocks'
import { compareWithBaseline, readSourceFiles, REPO_ROOT } from '../../helpers/source-tree'

const LIST = 'architecture/repository-mocks.json'
type Counted = Exclude<RepositoryMockKind, 'ghost' | 'untraced'>
const COUNTED = REPOSITORY_MOCK_KINDS.filter((kind): kind is Counted => kind !== 'ghost' && kind !== 'untraced')

const listed = (JSON.parse(readFileSync(path.join(REPO_ROOT, LIST), 'utf8')) as { files: Record<string, Partial<Record<Counted, number>>> }).files

/** `file: repository.method`, and why the stub has to be of nothing. */
const GHOSTS_ALLOWED: Readonly<Record<string, string>> = {
  '__tests__/unit/background-jobs/child-repositories-proxy.test.ts: memories.weirdMethod':
    'shows that the proxy refuses a method nobody has classified, and every real one is',
  '__tests__/unit/helpers/fake-repositories.test.ts: chats.findByOwner': 'shows that the fake refuses such a stub',
  '__tests__/unit/helpers/fake-repositories.test.ts: syncInstances.findAll': 'shows that the fake refuses such a repository',
  '__tests__/unit/helpers/fake-repositories.test.ts: lamps': 'a container of invented classes, to show what the list of reads leaves out',
  '__tests__/unit/helpers/fake-repositories.test.ts: buoys': 'a container of invented classes, to show what the list of reads leaves out',
}

const NO_CONTAINER = 'getRepositories itself throws, so no read is reached; failReads fails one read'
const UNDER_TEST = 'the subject is the repository itself, on primitives that the suite replaces'

/** A failure on what looks like a read and is none of the container's: file, target, how many, and why. */
const UNTRACED_ALLOWED: Readonly<Record<string, readonly [count: number, why: string]>> = {
  '__tests__/helpers/memory-setting-getters.ts: instanceSettings[getter]':
    [1, 'a reader of lib/instance-settings, which is not in the container'],
  "__tests__/integration/lib/background-jobs/blob-write-over-pending-change.integration.test.ts: jest.spyOn(DocMountFileLinksRepository.prototype as never, 'queryJoined' as never)":
    [1, 'the real repository on a real database, whose own query fails for the length of one host call'],
  "__tests__/unit/lib/database/repositories/chat-documents-realtime-hints.test.ts: jest.spyOn(repo, 'findById')": [1, UNDER_TEST],
  '__tests__/unit/lib/database/repositories/help-doc-chunks.repository.test.ts: inner.findByFilter': [1, UNDER_TEST],
  "__tests__/unit/lib/database/repositories/queue-and-translator-real-sqlite.test.ts: jest .spyOn(repo as unknown as { getCollection: () => Promise<unknown> }, 'getCollection')":
    [1, UNDER_TEST],
  '__tests__/unit/lib/database/repositories/shared-repository-bases.test.ts: db.findByFilter': [1, UNDER_TEST],
  '__tests__/unit/lib/database/repositories/shared-repository-bases.test.ts: db.findByFilterOrThrow': [2, UNDER_TEST],
  '__tests__/unit/lib/database/repositories/shared-repository-bases.test.ts: db.findOneByFilter': [1, UNDER_TEST],
  '__tests__/unit/lib/database/repositories/shared-repository-bases.test.ts: db.findOneByFilterOrThrow': [1, UNDER_TEST],
  '__tests__/unit/lib/dynamic-backgrounds/pools.test.ts: getRepositories: jest':
    [1, 'a guard: the suite hands its repositories over, and nothing may ask for the container'],
  '__tests__/unit/lib/import/quilltap-import/insert-policy.test.ts: assertCreatable':
    [1, 'an option of insertUnderPolicy, given to it alone, that says a row is malformed'],
  '__tests__/unit/lib/memory/extraction/episode-fold-pass.test.ts: mockRepos': [1, NO_CONTAINER],
  '__tests__/unit/lib/pascal/llm-consult.test.ts: mockRepos': [1, NO_CONTAINER],
  '__tests__/unit/lib/tools/handlers/web-search-configured.test.ts: getRepositories': [1, NO_CONTAINER],
  'lib/services/announcer/__tests__/in-scene-voiced.test.ts: mockRepos': [1, NO_CONTAINER],
}

// `jest.setup.ts` mocks the factory, so the container is made from the real classes.
const live = jest
  .requireActual<typeof import('@/lib/database/repositories')>('@/lib/database/repositories')
  .createRepositories() as unknown as Record<string, Record<string, unknown>>

const shape: ContainerShape = {
  has: (repoKey) => Object.hasOwn(live, repoKey),
  hasMethod: (repoKey, method) => typeof live[repoKey]?.[method] === 'function',
  isRead: (repoKey, method) => classifyRepositoryMethod(repoKey, method) === 'read',
  someHas: (method) => Object.values(live).some((repository) => typeof repository[method] === 'function'),
  someReads: (method) => Object.keys(live).some((repoKey) => shape.hasMethod(repoKey, method) && shape.isRead(repoKey, method)),
}

/** Every test outside `web/`, and what the tests share. */
const FILES = readSourceFiles({
  roots: ['.'],
  extensions: ['.ts', '.tsx', '.js', '.mjs'],
  includeTests: true,
  exclude: ['web'],
}).filter(({ rel }) => /(?:^|\/)__tests__\/|\.test\.[^/]+$/.test(rel))

/** The one place that may cast: it makes its container from the names of the live one. */
const THE_FAKE = '__tests__/helpers/fake-repositories.ts'

const found = new Map<string, RepositoryMockHit[]>()
for (const { rel, text } of FILES) {
  const hits = findRepositoryMocks(rel, text, shape).filter(({ kind }) => kind !== 'cast' || rel !== THE_FAKE)
  if (hits.length > 0) found.set(rel, hits)
}

const hitsOf = (rel: string, kind: RepositoryMockKind) => (found.get(rel) ?? []).filter((hit) => hit.kind === kind)

const INSTEAD: Record<Counted, string> = {
  byHand: 'Leave the module to jest.setup.ts, and call useFakeRepositories.',
  cast: 'Call useFakeRepositories, which gives getRepositories a container of the right type.',
  rejectedRead: "Call failReads('<repository>', '<method>'): it fails as the real read does.",
}

describe('repository mocks made by hand', () => {
  it('reads the tests, their helpers and the live container', () => {
    expect(FILES.length).toBeGreaterThan(2000)
    expect(FILES.map(({ rel }) => rel)).toEqual(expect.arrayContaining([
      '__tests__/helpers/item-picture-repos.ts',
      '__tests__/unit/lib/fixtures/mock-repositories.ts',
      'lib/subprompts/__tests__/chat-fanout.test.ts',
    ]))
    expect(shape.hasMethod('chats', 'findById')).toBe(true)
    expect(Object.keys(live).length).toBeGreaterThan(40)
  })

  it.each(COUNTED)('no file has more of %s than the list says, and none has fewer', (kind) => {
    const inTree = Object.fromEntries([...found.keys()].map((rel) => [rel, hitsOf(rel, kind).length]))
    const inList = Object.fromEntries(Object.entries(listed).map(([rel, counts]) => [rel, counts[kind] ?? 0]))
    const { added, grown, shrunk, gone } = compareWithBaseline(inTree, inList)
    const count = (rel: string) => `${rel}: the list says ${inList[rel] ?? 0}, the file has ${inTree[rel] ?? 0}`

    const problems: string[] = []
    const more = [...added, ...grown]
    if (more.length > 0) {
      problems.push(
        `New in these files. ${INSTEAD[kind]} See "Testing with Repositories" in docs/developer/TESTING_GUIDE.md. Do not raise the list.`,
        ...more.flatMap((rel) => [`  ${count(rel)}`, ...hitsOf(rel, kind).map((hit) => `    line ${hit.line}: ${hit.what}`)]),
      )
    }
    const fewer = [...shrunk, ...gone]
    if (fewer.length > 0) problems.push(`Lower "${kind}" in ${LIST}, or take it out at none:`, ...fewer.map((rel) => `  ${count(rel)}`))
    if (problems.length > 0) throw new Error(problems.join('\n'))
  })

  it('no test stubs a method or a repository that the container does not have', () => {
    const ghosts = [...found.keys()].flatMap((rel) => hitsOf(rel, 'ghost').map((hit) => ({ key: `${rel}: ${hit.what}`, line: hit.line })))
    const fresh = ghosts.filter(({ key }) => !(key in GHOSTS_ALLOWED))
    if (fresh.length > 0) {
      throw new Error(
        'The subject cannot call these, so what they answer, and that they were not called, says nothing. ' +
          `Stub what it does call.\n  ${fresh.map(({ key, line }) => `${key} (line ${line})`).join('\n  ')}`,
      )
    }
    expect(Object.keys(GHOSTS_ALLOWED).filter((key) => !ghosts.some((ghost) => ghost.key === key))).toEqual([])
  })

  it('no failure on what looks like a read is left without a name', () => {
    const inTree = new Map<string, number[]>()
    for (const rel of found.keys()) {
      for (const { what, line } of hitsOf(rel, 'untraced')) inTree.set(`${rel}: ${what}`, [...(inTree.get(`${rel}: ${what}`) ?? []), line])
    }
    const fresh = [...inTree].filter(([key, lines]) => lines.length > (UNTRACED_ALLOWED[key]?.[0] ?? 0))
    if (fresh.length > 0) {
      throw new Error(
        'These look like reads of a repository made to fail, and the search cannot tell of which. If one is, call failReads. ' +
          'If the test has to be written so, teach methodsOf in __tests__/helpers/repository-mocks.ts the form, with a planted case. ' +
          `If it is no read of the container, allow it here with the reason.\n  ${fresh.map(([key, lines]) => `${key} (line ${lines.join(', ')})`).join('\n  ')}`,
      )
    }
    expect(Object.entries(UNTRACED_ALLOWED).filter(([key, [count]]) => inTree.get(key)?.length !== count).map(([key]) => key)).toEqual([])
  })

  it('no repository that is called retired is in the container', () => {
    expect([...RETIRED_REPOSITORIES].filter((repoKey) => shape.has(repoKey))).toEqual([])
  })

  it('the list is sorted, and holds nothing but counts of what is counted', () => {
    expect(Object.keys(listed)).toEqual(Object.keys(listed).sort())
    const wrong = Object.entries(listed).filter(([, counts]) => {
      const entries = Object.entries(counts)
      return entries.length === 0 || entries.some(([kind, count]) => !(COUNTED as readonly string[]).includes(kind) || !Number.isInteger(count) || count < 1)
    })
    expect(wrong).toEqual([])
  })
})

describe('what the ratchet sees', () => {
  /** The kinds found in a planted file, in the order of its lines. */
  const kindsIn = (source: string, rel = '__tests__/unit/lib/planted.test.ts') => findRepositoryMocks(rel, source, shape).map(({ kind }) => kind)

  it.each<[string, string]>([
    ['a mock factory', "jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))"],
    ['one for the container module', "jest.mock('@/lib/database/repositories', () => ({ getRepositories: jest.fn() }))"],
    ['one for the locator', "jest.mock('@/lib/repositories/locator', () => ({ getRepositories: jest.fn() }))"],
    ['one by a relative path', "jest.doMock('../../../lib/repositories/factory', () => ({}))"],
    ['one with a type', "jest.mock<typeof import('@/lib/repositories/factory')>('@/lib/repositories/factory', () => mine)"],
    ['one by a named path', "const FACTORY = '@/lib/repositories/factory'\njest.mock(FACTORY, () => ({}))"],
  ])('byHand: %s', (_what, source) => {
    expect(kindsIn(source)).toEqual(['byHand'])
  })

  it.each<[string, string]>([
    ['as never', 'jest.mocked(getRepositories).mockReturnValue({ chats } as never)'],
    ['as any', 'mockGetRepositories.mockReturnValue(repos as any)\nconst mockGetRepositories = jest.mocked(getRepositories)'],
    ['by way of unknown', 'jest.mocked(getRepositoriesSafe).mockResolvedValue(repos as unknown as RepositoryContainer)'],
    ['by way of unknown to a type taken from the getter', 'jest.mocked(getRepositories).mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)'],
    ['in an implementation', 'jest.mocked(getRepositories).mockImplementation(() => repos as never)'],
    ['a second answer', 'jest.mocked(getRepositories).mockReturnValueOnce(first).mockReturnValue(second as never)'],
    ['under an imported name', "import { getRepositories as source } from '@/lib/repositories/factory'\njest.mocked(source).mockReturnValue(repos as never)"],
    ['the mock, not the container', '(getRepositories as jest.Mock).mockReturnValue(repos)'],
    ['the mock, under a name', 'const mine = getRepositories as unknown as jest.Mock\nmine.mockReturnValue(repos)'],
    ['a factory loaded without its types', "const factory = jest.requireMock('@/lib/repositories/factory')\nfactory.getRepositories.mockReturnValue(repos)"],
    ['its getter alone', "const { getRepositories } = jest.requireMock('@/lib/repositories/factory')\ngetRepositories.mockReturnValue(repos)"],
    ['at the declaration', 'const repos = { chats: {} } as never\njest.mocked(getRepositories).mockReturnValue(repos)'],
    ['at a declaration of type any', 'const repos: any = { chats: {} }\njest.mocked(getRepositories).mockReturnValue(repos)'],
    ['in a later assignment', 'let repos: RepositoryContainer\nbeforeEach(() => { repos = { chats: {} } as unknown as RepositoryContainer; jest.mocked(getRepositories).mockReturnValue(repos) })'],
    ["in a builder's return", 'function build() { return { chats: {} } as never }\njest.mocked(getRepositories).mockReturnValue(build())'],
    ['in a builder that answers by name', 'const build = () => { const made = { chats: {} } as any; return made }\nconst repos = build()\njest.mocked(getRepositories).mockReturnValue(repos)'],
    ['in a builder given as the implementation', 'function build() { return { chats: {} } as never }\njest.mocked(getRepositories).mockImplementation(build)'],
    ['in what a builder is taken apart to', 'function setup() { const repos = { chats: {} } as never; return { repos } }\nconst { repos } = setup()\njest.mocked(getRepositories).mockReturnValue(repos)'],
    ['in what is spread', 'const base = { chats: {} } as any\njest.mocked(getRepositories).mockReturnValue({ ...base })'],
    ['in the call of a function that hands it over', 'function install(repos: RepositoryContainer) { jest.mocked(getRepositories).mockReturnValue(repos) }\ninstall({ chats: {} } as never)'],
    ['by the type of a parameter', 'function install(repos: any) { jest.mocked(getRepositories).mockReturnValue(repos) }'],
    ['once, when both the container and the mock are cast', 'const repos = { chats: {} } as never\n;(getRepositories as jest.Mock).mockReturnValue(repos)'],
    ['on a spy', "jest.spyOn(factory, 'getRepositories').mockReturnValue(repos as never)"],
    ['on a spy under a name', "const spy = jest.spyOn(factory, 'getRepositories')\nspy.mockReturnValue(repos as never)"],
    ['a mocked function of any', '(getRepositories as jest.MockedFunction<any>).mockReturnValue(repos)'],
    ['a factory given a loose type', "const factory = jest.requireMock('@/lib/repositories/factory') as { getRepositories: jest.Mock }\nfactory.getRepositories.mockReturnValue(repos)"],
    ['to the type of the container, which hides what is left out', 'jest.mocked(getRepositories).mockReturnValue({ chats: {} } as RepositoryContainer)'],
    ['to a type of the file', 'type Mine = ReturnType<typeof getRepositories>\nconst repos = { chats: {} } as Mine\njest.mocked(getRepositories).mockReturnValue(repos)'],
    ['an error that is expected', '// @ts-expect-error a part of it\njest.mocked(getRepositories).mockReturnValue({ chats: {} })'],
    ['an error that is ignored inside the call', 'jest.mocked(getRepositories).mockReturnValue(\n  // @ts-ignore\n  { chats: {} },\n)'],
    ['an error that is expected in the container', 'jest.mocked(getRepositories).mockReturnValue({\n  // @ts-expect-error a part of it\n  chats: {},\n})'],
    ['an error that is ignored at the declaration', '/* @ts-ignore */\nconst repos: RepositoryContainer = { chats: {} }\njest.mocked(getRepositories).mockReturnValue(repos)'],
    ['a file that is not checked', '// @ts-nocheck\njest.mocked(getRepositories).mockReturnValue({ chats: {} })'],
  ])('cast: %s', (_what, source) => {
    expect(kindsIn(source)).toEqual(['cast'])
  })

  it.each<[string, string]>([
    ['a method that is gone', 'const repos = { connections: { findApiKeyByIdAndUserId: jest.fn() } }'],
    ['one in a plain function', 'fakeRepositories({ chats: { findByOwner: async () => [] } })'],
    ['one written as a method', 'fakeRepositories({ chats: { async findByOwner() { return [] } } })'],
    ['one under a name', 'const findByOwner = jest.fn()\nconst repos = { chats: { findByOwner } }'],
    ['one in a repository under a name', 'const chats = { findByOwner: jest.fn() }\nconst repos = { chats }'],
    ['one in a repository a function makes', 'function chatsRepo() { return { findByOwner: jest.fn() } }\nconst repos = { chats: chatsRepo() }'],
    ['one spread in', 'const base = { findByOwner: jest.fn() }\nconst repos = { chats: { ...base, findById: jest.fn() } }'],
    ['one put on later', 'repos.chats.findByOwner = jest.fn()'],
    ['one put on a repository under its own name', 'const chats = { findById: jest.fn() }\nconst repos = { chats }\nchats.findByOwner = jest.fn()'],
    ['one put on a repository taken out of the container', 'const chats = repos.chats\nchats.findByOwner = jest.fn()'],
    ['one put on a repository destructured from it', 'const { chats: mine } = repos\nmine.findByOwner = jest.fn()'],
    ['one assigned over a repository', 'Object.assign(repos.chats, { findById: jest.fn(), findByOwner: jest.fn() })'],
    ['one assigned over it past its type', 'Object.assign(repos.chats as any, first, { findByOwner: jest.fn() })'],
    ['one assigned over it from a name', 'const more = { findByOwner: jest.fn() }\nObject.assign(getRepositories().chats, more)'],
    ['one assigned over a repository under a name', 'const mockChats = { findById: jest.fn() }\nconst repos = { chats: mockChats }\nObject.assign(mockChats, { findByOwner: jest.fn() })'],
    ['one assigned over a repository that is gone', 'Object.assign(ctx.repos.lanterns, { create: jest.fn() })'],
    ['one assigned over a retired repository of another name', 'Object.assign(world.files, { create: jest.fn() })'],
    ['one in a class of the file', 'class Chats { findById = jest.fn(); findByOwner = jest.fn() }\nconst repos = { chats: new Chats() }'],
    ['one that a class of the file has as a method', 'class Chats { async findByOwner() { return [] } }\nconst chats = new Chats()\nconst repos = { chats }'],
    ['one among stubs that a function wraps', 'const repos = { chats: loud({ findById: jest.fn(), findByOwner: jest.fn() }) }'],
    ['a repository that is gone, handed over', 'getRepositories.mockReturnValue({ files: { findById: jest.fn() } })'],
    ['a repository that is gone, beside a live one', 'const mockRepos = { chats: { findById: jest.fn() }, files: { findById: jest.fn() } }'],
    ['a repository that is gone, in what a function makes', 'function makeRepos() { return { chats: { findById: jest.fn() }, files: { findById: jest.fn() } } as never }'],
    ['a repository that is gone, put on later', '(mockRepos as any).files = { findById: jest.fn() }'],
  ])('ghost: %s', (_what, source) => {
    expect(kindsIn(source)).toEqual(['ghost'])
  })

  // A repository that is gone, with no live one beside it to give the container away.
  it.each<[string, string]>([
    ['under the name of a container', 'const repos = { files: { create: jest.fn() } }'],
    ['in a context', "const ctx = { user: { id: 'u' }, repos: { files: { create: jest.fn() } } } as any"],
    ['in the context a function makes', 'function options() { return { ctx: { repos: { lanterns: { create: jest.fn() } } } as any } }'],
    ['in a context, under a longer name', 'const context = { repositories: { lanterns: { create: jest.fn() } } }'],
    ['in a context, under a quoted name', "const ctx = { 'repos': { ['lanterns']: { create: jest.fn() } } }"],
    ['in a context an imported function finishes', 'const ctx = finish({ repos: { lanterns: { create: jest.fn() } } })'],
    ['in a context, by a name', 'const lanterns = { create: jest.fn() }\nconst mine = { lanterns }\nconst ctx = { repos: mine }'],
    ['spread into a context', 'const base = { lanterns: { create: jest.fn() } }\nconst ctx = { repos: { ...base } }'],
    ['given to a context later', 'ctx.repos = { lanterns: { create: jest.fn() } }'],
    ['put into the container of a context later', '(ctx as any).repos.lanterns = { create: jest.fn() }'],
    ['put into it by another name for it', 'const r = ctx.repos as any\nr.lanterns = { create: jest.fn() }'],
    ['one method of it, put on later', 'ctx.repos.lanterns.create = jest.fn()'],
    ['assigned over a container', 'Object.assign(ctx.repos, { lanterns: { create: jest.fn() } })'],
    ['from a builder', 'const makeRepos = () => ({ lanterns: { create: jest.fn() } })'],
    ['as the answer of a mocked builder', 'buildRepos.mockReturnValue({ lanterns: { create: jest.fn() } })'],
    ['handed to a mocked getter', 'jest.mocked(getRepositories).mockReturnValue({ lanterns: { create: jest.fn() } } as never)'],
    ['given to the fake past its types', 'useFakeRepositories({ lanterns: { create: jest.fn() } } as never)'],
    ['given to a parameter called repos', 'const run = (repos: unknown) => subject(repos)\nrun({ lanterns: { create: jest.fn() } })'],
    ['by its type', 'subject({ lanterns: { create: jest.fn() } } as unknown as RepositoryContainer)'],
    ['by the type of a name', 'const mine: ReturnType<typeof getRepositories> = { lanterns: { create: jest.fn() } }'],
    ['under any name, when it was retired', 'subject({ files: { create: jest.fn() } } as never)'],
    ['under any name, when it finds things', 'const world = { lanterns: { findByKeeper: jest.fn() } }\nsubject(world as never)'],
    ['with a stub a function makes', 'const createMock = () => jest.fn(async () => null)\nconst repos = { lanterns: { create: createMock() } }'],
    ['made in another file', "import { lanterns } from './lanterns'\nconst repos = { lanterns }"],
    ['made by a function of another file', 'const repos = { lanterns: makeLanterns() }'],
    ['of a class', 'class Lanterns { create = jest.fn() }\nconst repos = { lanterns: new Lanterns() }'],
  ])('ghost, alone: %s', (_what, source) => {
    // Some of these are casts as well, which is not asked here.
    expect(kindsIn(source).filter((kind) => kind !== 'cast')).toEqual(['ghost'])
  })

  it.each<[string, string]>([
    ['through the container', 'repos.chats.findById.mockRejectedValue(new Error())'],
    ['through a typed mock', 'jest.mocked(repos.chats.findById).mockRejectedValueOnce(new Error())'],
    ['through a cast', '(repos.chats.findById as jest.Mock).mockRejectedValue(new Error())'],
    ['in the container', 'const repos = { chats: { findById: jest.fn().mockRejectedValue(new Error()) } }'],
    ['under a name', 'const findById = jest.fn()\nconst repos = { chats: { findById } }\nfindById.mockRejectedValue(new Error())'],
    ['of a repository under a name', 'const mockChats = { findById: jest.fn() }\nconst repos = { chats: mockChats }\nmockChats.findById.mockRejectedValue(new Error())'],
    ['on a spy', "jest.spyOn(repos.chats, 'findById').mockRejectedValue(new Error())"],
    ['after another answer', 'repos.chats.findById.mockResolvedValueOnce(chat).mockRejectedValueOnce(new Error())'],
    ['by a function that throws', 'repos.chats.findById.mockImplementation(async () => { throw new Error() })'],
    ['by a function that rejects', 'const repos = { chats: { findById: jest.fn(() => Promise.reject(new Error())) } }'],
    ['put on later', 'repos.chats.findById = jest.fn().mockRejectedValue(new Error())'],
    ['put on later, by a function that throws', 'repos.chats.findById = async () => { throw new Error() }'],
    ['by a plain stub that throws', 'fakeRepositories({ chats: { findById: async () => { throw new Error() } } })'],
    ['by a plain stub written as a method', 'const repos = { chats: { async findById() { throw new Error() } } }'],
    ['by a named function', 'const boom = async () => { throw new Error() }\nconst repos = { chats: { findById: boom } }'],
    ['by a declared function', 'const repos = { chats: { findById: boom } }\nasync function boom() { throw new Error() }'],
    ['by a function under the name of the read', 'const findById = async () => { throw new Error() }\nconst repos = { chats: { findById } }'],
    ['by a named function in a mock', 'const boom = async () => { throw new Error() }\nconst repos = { chats: { findById: jest.fn(boom) } }'],
    ['by a named function as an implementation', 'const boom = async () => { throw new Error() }\nrepos.chats.findById.mockImplementationOnce(boom)'],
    ['by a named function put on later', 'const boom = async () => { throw new Error() }\nrepos.chats.findById = boom'],
    ['by a function that calls one that throws', 'const boom = (): never => { throw new Error() }\nrepos.chats.findById.mockImplementation(async () => boom())'],
    ['by a function that throws after something else', 'repos.chats.findById.mockImplementation(async () => { reads += 1; throw new Error() })'],
    ['by a rejected promise', 'repos.chats.findById.mockReturnValue(Promise.reject(new Error()))'],
    ['by a rejected promise, once, in the container', 'const repos = { chats: { findById: jest.fn().mockReturnValueOnce(Promise.reject(new Error())) } }'],
    ['by a promise that is made to reject', 'repos.chats.findById.mockImplementation(() => new Promise((_resolve, reject) => reject(new Error())))'],
    ['in one case of two', 'const repos = { chats: { findById: broken ? jest.fn().mockRejectedValue(new Error()) : jest.fn() } }'],
    ['in one case of two, by a plain stub', 'const repos = { chats: { findById: broken ? async () => { throw new Error() } : async () => chat } }'],
    ['on a spy on what a function answers', "const chats = () => getRepositories().chats\njest.spyOn(chats(), 'findById').mockRejectedValue(new Error())"],
    ['on what is assigned over a repository', 'Object.assign(repos.chats, { findById: jest.fn().mockRejectedValue(new Error()) })'],
    ['by a plain stub assigned over a repository', 'Object.assign(repos.chats, { findById: async () => { throw new Error() } })'],
    ['in a class of the file', 'class Chats { async findById() { throw new Error() } }\nconst repos = { chats: new Chats() }'],
    ['by a mock in a class of the file', 'class Chats { findById = jest.fn().mockRejectedValue(new Error()) }\nconst repos = { chats: new Chats() }'],
  ])('rejectedRead: %s', (_what, source) => {
    expect(kindsIn(source)).toEqual(['rejectedRead'])
  })

  // The stub is one thing and the mock that fails another: the search has to get from the second to the first.
  const fails = 'mockFind.mockRejectedValue(new Error())'
  it.each<[string, string]>([
    ['a stub that passes its call on', `const mockFind = jest.fn()\nconst repos = { chats: { findById: (...a) => mockFind(...a) } }\n${fails}`],
    ['one in a hoisted factory', `const mockFind = jest.fn()\njest.mock('../factory', () => ({ getRepositories: () => ({ chats: { findById: (id) => mockFind(id) } }) }))\n${fails}`],
    ['one that waits for it', `const mockFind = jest.fn()\nconst repos = { chats: { findById: async (id) => await mockFind(id) } }\n${fails}`],
    ['one with a body', `const mockFind = jest.fn()\nconst repos = { chats: { findById: async (id) => { asked.push(id); return mockFind(id) } } }\n${fails}`],
    ['one that keeps the answer first', `const mockFind = jest.fn()\nconst repos = { chats: { findById: async (id) => { const row = await mockFind(id); return row } } }\n${fails}`],
    ['one written as a method', `const mockFind = jest.fn()\nconst repos = { chats: { async findById(id) { return mockFind(id) } } }\n${fails}`],
    ['one written as a getter', `const mockFind = jest.fn()\nconst repos = { chats: { get findById() { return mockFind } } }\n${fails}`],
    ['one inside a mock', `const mockFind = jest.fn()\nconst repos = { chats: { findById: jest.fn((id) => mockFind(id)) } }\n${fails}`],
    ['one in an implementation', `const mockFind = jest.fn()\nconst repos = { chats: { findById: jest.fn().mockImplementation((id) => mockFind(id)) } }\n${fails}`],
    ['one with a fallback', `const mockFind = jest.fn()\nconst repos = { chats: { findById: async (id) => (await mockFind(id)) ?? null } }\n${fails}`],
    ['one that applies it', `const mockFind = jest.fn()\nconst repos = { chats: { findById: function () { return mockFind.apply(this, arguments) } } }\n${fails}`],
    ['one by way of a second function', `const mockFind = jest.fn()\nconst look = (id) => mockFind(id)\nconst repos = { chats: { findById: (id) => look(id) } }\n${fails}`],
    ['one put on later', `const mockFind = jest.fn()\nrepos.chats.findById = (id) => mockFind(id)\n${fails}`],
    ['one in a class', `const mockFind = jest.fn()\nclass Chats { findById(id) { return mockFind(id) } }\nconst repos = { chats: new Chats() }\n${fails}`],
    ['one that passes on to a mock that fails from the start', 'const mockFind = jest.fn(async () => { throw new Error() })\nconst repos = { chats: { findById: (id) => mockFind(id) } }'],
    ['one that passes on to a function that is replaced', 'let find = async () => chat\nconst repos = { chats: { findById: (id) => find(id) } }\nfind = async () => { throw new Error() }'],
    ['a mock kept in an object', 'const mocks = { find: jest.fn() }\nconst repos = { chats: { findById: mocks.find } }\nmocks.find.mockRejectedValue(new Error())'],
    ['a mock kept in an object, passed on to', 'const mocks = { find: jest.fn() }\nconst repos = { chats: { findById: (id) => mocks.find(id) } }\nmocks.find.mockRejectedValue(new Error())'],
    ['a mock taken out of that object', `const mocks = { mockFind: jest.fn() }\nconst repos = { chats: { findById: mocks.mockFind } }\nconst { mockFind } = mocks\n${fails}`],
    ['the read under its own name', 'const chatsFindById = repos.chats.findById as jest.Mock\nchatsFindById.mockRejectedValue(new Error())'],
    ['the read under its own name, typed', 'const chatsFindById = jest.mocked(repos.chats.findById)\nchatsFindById.mockRejectedValue(new Error())'],
    ['the read under a name given later', 'let find: jest.Mock\nbeforeEach(() => { find = repos.chats.findById as jest.Mock })\nfind.mockRejectedValue(new Error())'],
    ['the read taken out of its repository', 'const { findById } = repos.chats\nfindById.mockRejectedValue(new Error())'],
    ['the read taken out of the container', 'const { chats: { findById: find } } = repos\nfind.mockRejectedValue(new Error())'],
    ['the read kept in an object', 'const mocks = { find: repos.chats.findById as jest.Mock }\nmocks.find.mockRejectedValue(new Error())'],
    ['the read from a function', 'const find = () => repos.chats.findById as jest.Mock\nfind().mockRejectedValue(new Error())'],
    ['the read through a function that casts', 'const asMock = (fn: unknown) => fn as jest.Mock\nasMock(repos.chats.findById).mockRejectedValue(new Error())'],
    ['the read through one of another file', 'asMock(repos.chats.findById).mockRejectedValue(new Error())'],
    ['the read given to a function', 'function breakIt(mock: jest.Mock) { mock.mockRejectedValue(new Error()) }\nbreakIt(repos.chats.findById)'],
    ['the read in a list', 'for (const mock of [repos.chats.findById, repos.chats.update]) mock.mockRejectedValue(new Error())'],
    ['the read in a list, by a callback', '[repos.chats.findById].forEach((mock) => mock.mockRejectedValue(new Error()))'],
    ['the read in a table of cases', "it.each([['one', repos.chats.findById]])('%s', (_name, mock) => { mock.mockRejectedValue(new Error()) })"],
    ['the read in a table of named cases', "it.each([{ mock: repos.chats.findById }])('…', ({ mock }) => { mock.mockRejectedValue(new Error()) })"],
    ['an option of a function that makes the stub', 'function build(opts = {}) { return { chats: { findById: jest.fn(opts.find ?? (async () => null)) } } }\nbuild({ find: async () => { throw new Error() } })'],
    ['a mock as an option of such a function', 'const build = ({ find }) => ({ chats: { findById: find } })\nbuild({ find: jest.fn().mockRejectedValue(new Error()) })'],
    ['a spy on a repository and a method from a table', "it.each([['one', () => repos().chats, 'findById']])('%s', (_name, repo, method) => { jest.spyOn(repo() as any, method).mockRejectedValue(new Error()) })"],
    ['each value of an object', "const mocks = { rows: jest.fn() }\nconst repos = { chats: { findById: mocks.rows } }\nfor (const mock of Object.values(mocks)) mock.mockRejectedValue(new Error())"],
    ['each pair of an object', "const mocks = { rows: jest.fn() }\nconst repos = { chats: { findById: mocks.rows } }\nfor (const [name, mock] of Object.entries(mocks)) mock.mockRejectedValue(new Error())"],
    ['every method of a repository', 'for (const mock of Object.values(repos.chats)) mock.mockRejectedValue(new Error())'],
    ['a stub that a function wraps', `const mockFind = jest.fn()\nconst repos = { chats: loud({ findById: mockFind }) }\n${fails}`],
    ['a stub that a function wraps and that fails', 'const loud = (stubs) => new Proxy(stubs, {})\nconst repos = { chats: loud({ findById: jest.fn().mockRejectedValue(new Error()) }) }'],
    ['a spy under a name', "const spy = jest.spyOn(repos.chats, 'findById')\nspy.mockRejectedValue(new Error())"],
    ['a mock that a function makes', 'const failing = () => jest.fn().mockRejectedValue(new Error())\nconst repos = { chats: { findById: failing() } }'],
    ['a repository kept in an object', 'const mocks = { chatsRepo: { findById: jest.fn() } }\nconst repos = { chats: mocks.chatsRepo }\nmocks.chatsRepo.findById.mockRejectedValue(new Error())'],
    ['a plain stub in a repository put on later', 'repos.chats = { findById: async () => { throw new Error() } }'],
    ['the read of a repository picked by a value', 'repos[id].findById.mockRejectedValue(new Error())'],
    ['a method picked by a value', 'repos.chats[method].mockRejectedValue(new Error())'],
    ['a method picked by a value and put on later', 'repos.chats[method] = jest.fn(async () => { throw new Error() })'],
  ])('rejectedRead, reached another way: %s', (_what, source) => {
    expect(kindsIn(source)).toEqual(['rejectedRead'])
  })

  it.each<[string, string]>([
    ['the name of a read, from elsewhere', 'mockFindById.mockRejectedValue(new Error())'],
    ['a read of a thing of another file', 'world.shelf.findById.mockRejectedValue(new Error())'],
    ['a function put over one', 'world.shelf.findById = async () => { throw new Error() }'],
    ['a spy on a class', "jest.spyOn(ChatsRepository.prototype, 'findById').mockRejectedValue(new Error())"],
    ['a mock that a stub gives to a function of another file', 'const looked = jest.fn()\nconst repos = { chats: { findById: counted(looked) } }\nlooked.mockRejectedValue(new Error())'],
    ['a mock that a stub calls and answers in its own way', 'const looked = jest.fn()\nconst repos = { chats: { findById: async (id) => ({ ...(await looked(id)) }) } }\nlooked.mockRejectedValue(new Error())'],
    ['each of a list of another file', 'for (const mock of allOfThem()) mock.mockRejectedValue(new Error())'],
    ['a spy on a method that the file does not name', 'jest.spyOn(thing, method).mockRejectedValue(new Error())'],
    ['a factory whose container throws', "const module = { getRepositories: jest.fn(() => { throw new Error() }) }"],
    ['a stub in an object that nothing calls a repository', "subject({ findById: async () => { throw new Error() } })"],
    ['a mock in such an object', "subject({ findById: jest.fn().mockRejectedValue(new Error()) })"],
    ['whatever a helper is given by another file', 'export function breakIt(mock) { mock.mockRejectedValue(new Error()) }'],
    ['the container itself', "jest.mocked(getRepositories).mockImplementation(() => { throw new Error() })"],
  ])('untraced: %s', (_what, source) => {
    expect(kindsIn(source)).toEqual(['untraced'])
  })

  it.each<[string, string]>([
    ['the fake', "const repos = useFakeRepositories({ chats: { findById: async () => chat } })\nrepos.mocks.chats.update.mockResolvedValue(chat)\nrepos.failReads('chats', 'findById')"],
    ['an automock', "jest.mock('@/lib/repositories/factory')"],
    ['the real factory', "jest.unmock('@/lib/repositories/factory')"],
    ['a mock of one repository class', "jest.mock('@/lib/database/repositories/main-db', () => ({ requireMainDb: jest.fn() }))"],
    ['a container of the right type', 'jest.mocked(getRepositories).mockReturnValue(repos.container)'],
    ['one of the right type under a name that another test casts', 'it(() => { const repos = {} as never; use(repos) })\nit(() => { const repos = real(); jest.mocked(getRepositories).mockReturnValue(repos) })'],
    ['a container with one cast value in it', 'const repos = fakeOf({ chats: { findById: async () => chat as never } })\njest.mocked(getRepositories).mockReturnValue(repos)'],
    ['a write put on later that rejects', 'repos.chats.update = jest.fn().mockRejectedValue(new Error())'],
    ['a write made to reject', 'repos.chats.update.mockRejectedValue(new Error())'],
    ['a rejection of something else', 'provider.generateImage.mockRejectedValue(new Error())'],
    ['a read that can fail on a condition', "repos.chats.findById.mockImplementation(async (id) => { if (id === 'x') throw new Error(); return chat })"],
    ['a client that is no container', 'const client = { images: { generate: jest.fn() } }'],
    ['data under the name of a repository', 'const body = { chats: { total: 3, titles: [] } }'],
    ['the pieces a test makes', 'function makeRepos() { const linksRepo = { link: jest.fn() }; return { chats: { findById: jest.fn() }, linksRepo } }'],
    ['a container and the pieces beside it', 'function makeRepos() { const update = jest.fn(); return { repos: { chats: { update } }, spies: { update } } }'],
    ['data beside the repositories', 'function makeRepos() { const rows = new Map(); return { rows, chats: { findById: jest.fn(async (id) => rows.get(id)) } } }'],
    ["a builder's options", 'const repos = makeRepos({ messages: loadMessages(), hooks: { create: jest.fn() } })'],
    ["a provider's client", 'const client = { images: { generate: jest.fn() }, messages: { create: jest.fn() } }'],
    ['the collection of a table', 'const db = { collection: { findOne: jest.fn(), updateOne: jest.fn() } }'],
    ['an empty container', 'const ctx = { repos: {} } as any'],
    ['a stub in a comment', '// repos.chats.findByOwner = jest.fn()\nconst x = 1'],
    ['a live method assigned over a repository', 'Object.assign(repos.chats, { findById: jest.fn(), update: jest.fn() })'],
    ['data assigned over a row', 'Object.assign(chat, { title: "The Long Pier" })\nObject.assign(body.chats, { total: 3 })'],
    ['a live method put on a repository under its own name', 'const { chats } = repos\nchats.findById = jest.fn()'],
    ['a class with live methods', 'class Chats { rows = new Map(); findById = jest.fn() }\nconst repos = { chats: new Chats() }'],
    ['a named read that can fail on a condition', "const read = async (id) => { if (id === 'x') throw new Error(); return chat }\nconst repos = { chats: { findById: read } }"],
    ['a named read that answers before it can fail', 'const read = async (id) => { if (rows.has(id)) return rows.get(id); throw new Error() }\nrepos.chats.findById.mockImplementation(read)'],
    ['a write by a named function that throws', 'const boom = async () => { throw new Error() }\nconst repos = { chats: { update: boom } }'],
    ['a write that passes its call on', 'const mockUpdate = jest.fn()\nconst repos = { chats: { findById: async () => chat, update: (...a) => mockUpdate(...a) } }\nmockUpdate.mockRejectedValue(new Error())'],
    ['a write under its own name', 'const chatsUpdate = repos.chats.update as jest.Mock\nchatsUpdate.mockRejectedValue(new Error())\nconst { update } = repos.chats\nupdate.mockRejectedValue(new Error())'],
    ['a stub that passes its call on to a mock that answers', 'const mockFind = jest.fn()\nconst repos = { chats: { findById: (id) => mockFind(id) } }\nmockFind.mockResolvedValue(chat)'],
    ['a rejection of a function of the application', "import { readShelf } from '@/lib/shelf'\njest.mocked(readShelf).mockRejectedValue(new Error())"],
    ['a repository made over another', 'const repos = { wardrobeWear: ledgerOver(ctx.repos.chats) }'],
    ['the options of a function that makes a repository', 'const repos = { chats: chatsWith({ rows: [], onRead: jest.fn() }) }'],
    ['a spy on a write from a table', "it.each([[() => repos().chats, 'update']])('…', (repo, method) => { jest.spyOn(repo() as any, method).mockRejectedValue(new Error()) })"],
    ['a stub that calls itself', 'let look = (id) => look(id)\nconst repos = { chats: { findById: look } }'],
    ['an expected error elsewhere', 'const repos = useFakeRepositories()\n// @ts-expect-error no such chat\nsubject(1)\njest.mocked(getRepositories).mockReturnValue(repos.container)'],
    ['a cast that only narrows', "const kind = { chats: 'x' } as const\nconst repos = fakeOf(kind)\njest.mocked(getRepositories).mockReturnValue(repos)"],
  ])('passes %s', (_what, source) => {
    expect(kindsIn(source)).toEqual([])
  })
})
