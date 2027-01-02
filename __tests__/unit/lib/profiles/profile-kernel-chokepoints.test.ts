/**
 * The profile kernel's doors (refactor-4-17-profile-kernel.md §5.2, §5.3, §7),
 * the parts Phase 8 builds:
 *
 *  - **One name rule.** `normalizeProfileName` and `makeUniqueProfileName` are
 *    defined in `lib/profiles/names.ts` and imported from there alone; the
 *    old home, `lib/llm/connection-profile-names.ts`, is gone and nothing
 *    re-exports the two.
 *  - **One "make default".** The profile routes (`server/routes/v1/*-profiles/`)
 *    neither call `unsetAllDefaults` nor write an `isDefault` literal of their
 *    own: a new default is made with the repository's `makeDefault`.
 *
 *  - **One route factory** (Phase 9). Each of the six profile route files is
 *    a call of `createProfileCollectionRoutes` or `createProfileItemRoutes`
 *    (`lib/profiles/routes/profile-route-factory.ts`) and holds no handler of
 *    its own: no `findApiKeyById` (the shared key check is
 *    `lib/profiles/key-reference.ts`), no request wrapper, no dispatch. The
 *    factory never asks which kind it serves: what differs by kind is the
 *    descriptor's (`lib/profiles/routes/descriptors.ts`). `unsetAllDefaults`
 *    is gone from the repositories.
 *
 *  - **One import, restore and key-association loop** (Phase 10). The rows of
 *    every profile kind are imported, restored and given keys by the loops in
 *    `lib/profiles/transfer.ts`, run once per kind; the importers, the restore
 *    and the association (`lib/import/`, `lib/backup/`, `lib/api-keys/`) write
 *    no profile row of their own, and the per-kind facts the loops read (the
 *    legacy-field seeding, the keyless rule) are stated in
 *    `lib/profiles/kind-descriptors.ts` alone. The loops never ask which kind
 *    they serve.
 *
 *  - **One door to a profile that is ready to call** (refactor 5.1, S12.P12).
 *    Under `lib/services`, `lib/llm` and `lib/embedding` a stored key is read,
 *    and a text provider made, by `openModelRoute` (`lib/llm/model-route.ts`)
 *    and the key's own door, `resolveProfileApiKey`; what else does either is
 *    listed with its reason.
 */

import fs from 'node:fs'
import path from 'node:path'
import { defineFence } from '../../../helpers/fence'
import { readSourceFiles, stripComments, REPO_ROOT } from '../../../helpers/source-tree'

const NAMES_MODULE = 'lib/profiles/names.ts'
const NAME_HELPERS = ['normalizeProfileName', 'makeUniqueProfileName'] as const

const productionFiles = () =>
  readSourceFiles({ roots: ['lib', 'server', 'web/src', 'migrations', 'scripts'], extensions: ['.ts', '.tsx', '.mjs', '.js'] })

describe('profile kernel chokepoints: the name rule', () => {
  it('the old module is gone', () => {
    expect(fs.existsSync(path.join(REPO_ROOT, 'lib/llm/connection-profile-names.ts'))).toBe(false)
  })

  it('defines the name helpers only in lib/profiles/names.ts', () => {
    const offenders: string[] = []
    for (const { rel, text } of productionFiles()) {
      if (rel === NAMES_MODULE) continue
      const code = stripComments(text)
      for (const helper of NAME_HELPERS) {
        const definition = new RegExp(`(function\\s+${helper}\\b|(const|let|var)\\s+${helper}\\s*=)`)
        if (definition.test(code)) offenders.push(`${rel}: defines ${helper}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('imports the name helpers from lib/profiles/names.ts alone, and nothing re-exports them', () => {
    const offenders: string[] = []
    for (const { rel, text } of productionFiles()) {
      if (rel === NAMES_MODULE) continue
      const code = stripComments(text)
      const statements = code.match(/(import|export)\s*(type\s+)?\{[^}]*\}\s*from\s*['"][^'"]+['"]/g) ?? []
      for (const statement of statements) {
        const names = NAME_HELPERS.filter((helper) => new RegExp(`\\b${helper}\\b`).test(statement))
        if (names.length === 0) continue
        const from = /from\s*['"]([^'"]+)['"]/.exec(statement)?.[1]
        if (statement.startsWith('export')) offenders.push(`${rel}: re-exports ${names.join(', ')}`)
        else if (from !== '@/lib/profiles/names') offenders.push(`${rel}: imports ${names.join(', ')} from ${from}`)
      }
    }
    expect(offenders).toEqual([])
  })
})

describe('profile kernel chokepoints: one "make default"', () => {
  it('the profile routes make a default only through makeDefault', () => {
    const routes = readSourceFiles({
      roots: ['server/routes/v1/connection-profiles', 'server/routes/v1/image-profiles', 'server/routes/v1/embedding-profiles'],
    })
    expect(routes.length).toBeGreaterThanOrEqual(6)
    const offenders: string[] = []
    for (const { rel, text } of routes) {
      const code = stripComments(text)
      if (/\bunsetAllDefaults\s*\(/.test(code)) offenders.push(`${rel}: calls unsetAllDefaults`)
      if (/\bisDefault\s*:\s*(true|false)\b/.test(code)) offenders.push(`${rel}: writes an isDefault literal`)
    }
    expect(offenders).toEqual([])
  })
})

describe('profile kernel chokepoints: one route factory', () => {
  const ROUTE_FILES = [
    ['server/routes/v1/connection-profiles/route.ts', 'createProfileCollectionRoutes', 'connectionProfileKind'],
    ['server/routes/v1/connection-profiles/[id]/route.ts', 'createProfileItemRoutes', 'connectionProfileKind'],
    ['server/routes/v1/image-profiles/route.ts', 'createProfileCollectionRoutes', 'imageProfileKind'],
    ['server/routes/v1/image-profiles/[id]/route.ts', 'createProfileItemRoutes', 'imageProfileKind'],
    ['server/routes/v1/embedding-profiles/route.ts', 'createProfileCollectionRoutes', 'embeddingProfileKind'],
    ['server/routes/v1/embedding-profiles/[id]/route.ts', 'createProfileItemRoutes', 'embeddingProfileKind'],
  ] as const

  it('each profile route file is one factory call over its kind', () => {
    const offenders: string[] = []
    for (const [rel, factory, kind] of ROUTE_FILES) {
      const code = stripComments(fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8'))
      const call = new RegExp(`export\\s+const\\s*\\{[^}]*\\}\\s*=\\s*${factory}\\(\\s*${kind}\\s*\\)`)
      if (!call.test(code)) offenders.push(`${rel}: is not \`export const { … } = ${factory}(${kind})\``)
      if (/\bfindApiKeyById\b/.test(code)) offenders.push(`${rel}: reads an API key itself`)
      if (/\b(createContextHandler|createContextParamsHandler|dispatchAction|withActionDispatch)\b/.test(code)) {
        offenders.push(`${rel}: builds a handler of its own`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('every profile route directory holds only its route file', () => {
    const routes = readSourceFiles({
      roots: ['server/routes/v1/connection-profiles', 'server/routes/v1/image-profiles', 'server/routes/v1/embedding-profiles'],
    })
    expect(routes.map(({ rel }) => rel).sort()).toEqual(ROUTE_FILES.map(([rel]) => rel).sort())
  })

  it('the factory never branches on the kind it serves', () => {
    const code = stripComments(fs.readFileSync(path.join(REPO_ROOT, 'lib/profiles/routes/profile-route-factory.ts'), 'utf8'))
    expect(code.match(/\.kind\s*[!=]==|['"](connection|image|embedding)['"]/g) ?? []).toEqual([])
  })

  it('unsetAllDefaults is gone', () => {
    const offenders = productionFiles()
      .filter(({ text }) => /\bunsetAllDefaults\b/.test(stripComments(text)))
      .map(({ rel }) => rel)
    expect(offenders).toEqual([])
  })
})

describe('profile kernel chokepoints: one import, restore and association loop', () => {
  const TRANSFER = 'lib/profiles/transfer.ts'
  const KIND_DESCRIPTORS = 'lib/profiles/kind-descriptors.ts'
  /** Writes of a profile row that are not an import, restore or association loop. */
  const OTHER_PROFILE_WRITES: Record<string, string> = {
    'lib/import/quilltap-import/reconcile.ts':
      'remaps the references in rows the import already wrote; it brings no row in',
  }

  it('the importers, the restore and the association write no profile row of their own', () => {
    const files = readSourceFiles({ roots: ['lib/import', 'lib/backup', 'lib/api-keys'] })
    expect(files.length).toBeGreaterThan(10)
    const write = /\b(connections|imageProfiles|embeddingProfiles)\s*\.\s*(create|update)\s*\(/
    const offenders = files
      .filter(({ rel, text }) => !(rel in OTHER_PROFILE_WRITES) && write.test(stripComments(text)))
      .map(({ rel }) => rel)
    expect(offenders).toEqual([])
    for (const rel of Object.keys(OTHER_PROFILE_WRITES)) {
      expect({ rel, writes: write.test(stripComments(fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8'))) }).toEqual({ rel, writes: true })
    }
  })

  it('the association offers keys only through the loop', () => {
    const offenders = readSourceFiles({ roots: ['lib/api-keys'] })
      .filter(({ text }) => /\bapiKeyId\s*:/.test(stripComments(text)) || /\brequiresApiKey\s*\(/.test(stripComments(text)))
      .map(({ rel }) => rel)
    expect(offenders).toEqual([])
  })

  it('the legacy-field seeding is named only by its module and the kind descriptors', () => {
    const offenders = productionFiles()
      .filter(({ rel }) => rel !== KIND_DESCRIPTORS && rel !== 'lib/llm/connection-profile-legacy-fields.ts')
      .filter(({ text }) => /\bseedLegacyConnectionProfileFields\b/.test(stripComments(text)))
      .map(({ rel }) => rel)
    expect(offenders).toEqual([])
  })

  it('the transfer loops never branch on the kind they serve', () => {
    const code = stripComments(fs.readFileSync(path.join(REPO_ROOT, TRANSFER), 'utf8'))
    expect(code.match(/\.kind\s*[!=]==|['"](connection|image|embedding)['"]|\b(connections|imageProfiles|embeddingProfiles)\b|\btransport\b/g) ?? []).toEqual([])
  })
})

/** Where a service, a model module or an embedding call may still do by hand what the door does. */
const CALL_ROOTS = ['lib/services', 'lib/llm', 'lib/embedding'] as const

defineFence({
  name: 'a stored API key read beside its door',
  door: '`openModelRoute` (lib/llm/model-route.ts), or a wrapper in lib/services/api-key.service.ts when only the key is needed',
  roots: CALL_ROOTS,
  sees: ['lib/services/carina/carina.service.ts', 'lib/llm/vision-request.ts', 'lib/embedding/embedding-service.ts'],
  find: /\bfindApiKeyById\s*\(/g,
  allowed: {
    'lib/services/chat-enrichment.service.ts': 'shows the name of the key beside the profile and sends nothing',
    'lib/llm/cheap-model-resolver.ts': 'asks the provider for its cheapest model; a key that is off counts as none',
    'lib/llm/local-reachability.ts': 'asks a local server whether it answers; a key that is off counts as none',
    'lib/llm/local-server-window.ts': 'asks a local server for its window; a key that is off counts as none',
    'lib/llm/pricing-fetcher.ts': 'reads prices with the first profile whose key is there and on',
  },
  catches: ['const row = await repos.connections.findApiKeyById(profile.apiKeyId)'],
  passes: ['const key = await resolveProfileApiKey(repos, profile) // never findApiKeyById(id) here'],
})

defineFence({
  name: 'a text provider made beside the door',
  door: '`openModelRoute` (lib/llm/model-route.ts), which gives the provider with the key it is to be sent',
  roots: CALL_ROOTS,
  sees: ['lib/services/character-wizard.service.ts', 'lib/llm/model-route.ts'],
  find: /\bcreateLLMProvider\s*\(/g,
  allowed: {
    'lib/llm/model-route.ts': 'this is the door itself',
    'lib/llm/plugin-factory.ts': 'defines the function over the registry',
    'lib/services/chat-message/streaming.service.ts': 'makes the stream with the key its caller resolved',
    'lib/services/dangerous-content/gatekeeper.service.ts': 'calls a background selection, whose model and address may differ from those of the profile, until S12.P21',
    'lib/llm/native-web-search.ts': 'makes the provider only; the key is its caller\'s',
    'lib/llm/vision-request.ts': 'makes the provider only, once the picture fits; the key comes from resolveProfileApiKey',
  },
  catches: ['const provider = await createLLMProvider(profile.provider, profile.baseUrl)'],
  passes: ['const { provider } = await requireModelRoute(repos, profileId)'],
})
