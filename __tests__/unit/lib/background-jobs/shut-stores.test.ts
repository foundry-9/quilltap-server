/**
 * The parent's replay asks again, for each write of a job that changes what a
 * document store holds, whether the store still takes one (#1507). The writes it
 * asks about are listed by name, so this holds the list against the repositories:
 * a new write is asked about, or stands in `NOT_ASKED` with why not.
 */
import { createRepositories } from '@/lib/database/repositories'
import { AbstractBaseRepository } from '@/lib/database/repositories/base.repository'
import { CHANGES, NOT_ASKED } from '@/lib/background-jobs/host/shut-stores'
import { classifyRepositoryMethod } from '@/lib/repositories/method-classification'

/** What holds a store's content. `docMountPoints` is the stores themselves, whose switch must stay in reach. */
const CONTENT = ['docMountFileLinks', 'docMountFiles', 'docMountDocuments', 'docMountBlobs', 'docMountChunks', 'docMountFolders', 'docMountLinkMeta', 'docMountLinkAliases'] as const

/** The writes a job can hand over: the repository's own, and the base's three. */
function writesOf(key: (typeof CONTENT)[number]): string[] {
  const repository = createRepositories()[key] as object
  const names = new Set<string>()
  for (let proto = repository; proto && proto !== Object.prototype && proto !== AbstractBaseRepository.prototype; proto = Object.getPrototypeOf(proto)) {
    for (const name of Object.getOwnPropertyNames(proto)) {
      if (typeof Object.getOwnPropertyDescriptor(proto, name)?.value === 'function') names.add(name)
    }
  }
  for (const name of ['create', 'update', 'delete']) if (name in repository) names.add(name)
  return [...names].filter((name) => classifyRepositoryMethod(key, name) === 'write' && !BASE_HELPERS.has(name)).map((name) => `${key}.${name}`)
}

/** Protected helpers of the base classes whose names read as writes. */
const BASE_HELPERS = new Set(['createNullableFilter', 'createErrorMessage', 'updateErrorMessage', 'upsertByKey', 'upsertChain', 'deleteMany', 'updateMany'])

describe('the writes the replay asks a store about', () => {
  const writes = CONTENT.flatMap(writesOf)

  it('sees the repositories', () => {
    expect(writes).toEqual(expect.arrayContaining(['docMountLinkMeta.addTag', 'docMountFileLinks.linkDocumentContent', 'docMountFolders.update']))
  })

  it('are all of them, but for those that say why not', () => {
    expect(writes.filter((write) => !(write in CHANGES) && !(write in NOT_ASKED))).toEqual([])
  })

  it('and neither list names what is no longer a write, or names it twice', () => {
    const known = new Set(writes)
    expect([...Object.keys(CHANGES), ...Object.keys(NOT_ASKED)].filter((write) => !known.has(write))).toEqual([])
    expect(Object.keys(CHANGES).filter((write) => write in NOT_ASKED)).toEqual([])
  })
})
