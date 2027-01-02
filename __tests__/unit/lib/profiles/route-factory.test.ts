/**
 * The profile route factory (refactor 4.17 profile kernel, §5.4, Phase 9),
 * held to the bytes the six hand-written routes answered before it.
 *
 * Every verb and every `?action=` of `/api/v1/{connection,image,embedding}-profiles`
 * and `…/[id]` is driven in one script against the real profile, tag and key
 * repositories over an in-memory SQLite database: success and each refusal
 * the routes can give (validation, unknown id, taken name, unknown provider,
 * a missing or foreign key, a missing base URL, an unknown action, Courier,
 * deleting the default, the list filters and extras), and requests with two
 * faults, so the order of the checks is pinned too. Each answer is its status
 * and its body serialized as the client receives it (field order counts),
 * with every UUID replaced by its order of appearance; the embedding side
 * effects (re-embed, refit, re-apply, invalidation) each request set off are
 * recorded beside it.
 *
 * `__tests__/fixtures/profiles/head-route-responses.json` was recorded from
 * the routes as they stood before the factory (HEAD 37150e1ff), by running
 * this file with `RECORD_PROFILE_ROUTES=1`. The factory must answer every case
 * byte for byte the same, except the one change the phase makes on purpose:
 * an image or embedding profile saved with a key stored for another provider
 * is refused, with the status and sentence connection profiles give. Those
 * cases run last (so nothing after them reads the row HEAD saved), keep
 * HEAD's answer in the fixture, and are checked against `NAMED_EXCEPTION`.
 *
 * One recorded case was changed on purpose later: "image item POST generate,
 * fails" (S5.P14, #630). Its stub now fails as the image tool does (a code and
 * the provider's sentence), and the action answers the sentence with the code
 * beside it, where it had answered the bare code. S9.P7 moved that code from
 * `details.code` to the error body's top-level `code`. "image item POST
 * generate" answers `failed` beside its pictures since the 5.1 row S5.P5
 * (L094). "image POST
 * validate-key, missing key" (#557) answers 404 `API key not found` where it
 * had answered 200 `{ valid: false }`: a key id that names no stored key is a
 * missing record, not a key the provider rejected. "image GET an unknown
 * action" lists `generate-progress` among the available actions since the
 * Generate Image dialog's stage record (#595) added that action, and
 * "connection item GET an unknown action" lists `context-window` since the
 * profile form's window line (#778) added that one. The three "embedding item
 * POST reindex" cases that queued a job, and "embedding item POST reapply",
 * name a profile that is not the default and are refused since the 5.1 row
 * S4.P30 (L364); what they answer for the default is in
 * `starting-over-clears-unfinished-jobs.integration.test.ts`. The 5.1 row
 * S5.P1 (L087) changed three: "connection POST reorder, unparseable body" and
 * "embedding item PUT unparseable body" answer 400 where they had answered
 * 500, and "embedding item POST reindex, bad scope" is refused by its schema.
 * The 5.1 row S12.P10 added `keptSettings` to "connection item POST
 * auto-configure". The two "embedding POST create" cases of a new default
 * mark its status rows pending before they queue the re-embedding, as an update
 * does, since the 5.1 row S6.P2 (L102).
 *
 * The plugins are fakes in the real provider registry; the provider door,
 * auto-configure, image generation and the HuggingFace lookup are stubs with
 * fixed answers, since their own tests hold them. Every key string, name and
 * id here is invented.
 */

import fs from 'node:fs'
import path from 'node:path'
import type { Database as DatabaseType } from 'better-sqlite3'
import type { z } from 'zod'

import * as connectionCollection from '@/server/routes/v1/connection-profiles/route'
import * as connectionItem from '@/server/routes/v1/connection-profiles/[id]/route'
import * as imageCollection from '@/server/routes/v1/image-profiles/route'
import * as imageItem from '@/server/routes/v1/image-profiles/[id]/route'
import * as embeddingCollection from '@/server/routes/v1/embedding-profiles/route'
import * as embeddingItem from '@/server/routes/v1/embedding-profiles/[id]/route'
import { ConnectionProfilesRepository } from '@/lib/database/repositories/connection-profiles.repository'
import { ImageProfilesRepository } from '@/lib/database/repositories/image-profiles.repository'
import { EmbeddingProfilesRepository } from '@/lib/database/repositories/embedding-profiles.repository'
import { TagsRepository } from '@/lib/database/repositories/tags.repository'
import { providerRegistry } from '@/lib/plugins/provider-registry'
import { initializePlugins, isPluginSystemInitialized } from '@/lib/plugins/loader'
import { createImageProvider } from '@/lib/llm/plugin-factory'
import { listProviderModels, probeProvider } from '@/lib/plugins/provider-door'
import { autoConfigureProfile } from '@/lib/services/auto-configure.service'
import { executeImageGenerationTool } from '@/lib/tools/handlers/image-generation-handler'
import { lookupHuggingFaceLora } from '@/lib/image-gen/huggingface-lookup'
import { resolveLoraSupport } from '@/lib/image-gen/lora-support'
import { invalidateAllEmbeddings } from '@/lib/embedding/embedding-service'
import {
  enqueueEmbeddingRefit,
  enqueueEmbeddingReindexAll,
  enqueueEmbeddingReapplyProfile,
} from '@/lib/background-jobs/queue-service'
import { getServerSession } from '@/lib/auth/session'
import { getRepositories, getRepositoriesSafe } from '@/lib/repositories/factory'
import { createMockRepositoryContainer, setupAuthMocks } from '../fixtures/mock-repositories'

let mockDb: DatabaseType
const mockSchemas = new Map<string, z.ZodType>()

jest.mock('@/lib/plugins/loader', () => ({
  PLUGIN_CHOICES_RETRY_MS: 5_000,
  isPluginSystemInitialized: jest.fn(() => true),
  initializePlugins: jest.fn(),
}))

jest.mock('@/lib/database/manager', () => {
  const { generateDDL, classifySchemaColumns } = jest.requireActual('@/lib/database/schema-translator')
  const { SQLiteCollection } = jest.requireActual('@/lib/database/backends/sqlite/backend')
  const collectionOf = (name: string) => {
    const { jsonColumns, arrayColumns, booleanColumns } = classifySchemaColumns(name, mockSchemas.get(name))
    return new SQLiteCollection(mockDb, name, jsonColumns, arrayColumns, booleanColumns, [], [])
  }
  return {
    ensureCollection: jest.fn(async (name: string, schema: z.ZodType) => {
      if (mockSchemas.has(name)) return
      mockSchemas.set(name, schema)
      for (const sql of generateDDL(name, schema)) mockDb.exec(sql)
    }),
    rawQuery: jest.fn(async (sql: string, params: unknown[] = []) => mockDb.prepare(sql).all(...params)),
    getCollection: jest.fn((name: string) => collectionOf(name)),
    getDatabaseAsync: jest.fn(async () => ({ getCollection: (name: string) => collectionOf(name) })),
  }
})

jest.mock('@/lib/database/backends/sqlite/client', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/client'),
  getRawDatabase: () => mockDb,
}))

// The real provider checks, reading the registry the test fills.
jest.mock('@/lib/plugins/provider-validation', () => jest.requireActual('@/lib/plugins/provider-validation'))
jest.mock('@/lib/plugins/provider-door', () => ({ listProviderModels: jest.fn(), probeProvider: jest.fn() }))
jest.mock('@/lib/services/auto-configure.service', () => ({
  ...jest.requireActual('@/lib/services/auto-configure.service'),
  autoConfigureProfile: jest.fn(),
}))
jest.mock('@/lib/tools/handlers/image-generation-handler', () => ({ executeImageGenerationTool: jest.fn() }))
jest.mock('@/lib/image-gen/huggingface-lookup', () => ({ lookupHuggingFaceLora: jest.fn() }))
jest.mock('@/lib/image-gen/lora-support', () => ({ resolveLoraSupport: jest.fn() }))
jest.mock('@/lib/embedding/embedding-service', () => ({ invalidateAllEmbeddings: jest.fn() }))
jest.mock('@/lib/background-jobs/queue-service', () => ({
  enqueueEmbeddingRefit: jest.fn(),
  enqueueEmbeddingReindexAll: jest.fn(),
  enqueueEmbeddingReapplyProfile: jest.fn(),
}))

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'))

const FIXTURE = path.join(process.cwd(), '__tests__/fixtures/profiles/head-route-responses.json')
const RECORD = process.env.RECORD_PROFILE_ROUTES === '1'

const OPENAI_KEY = '11111111-1111-4111-8111-111111111111'
const ANTHROPIC_KEY = '22222222-2222-4222-8222-222222222222'
const OLLAMA_KEY = '33333333-3333-4333-8333-333333333333'
const MISSING_KEY = '99999999-9999-4999-8999-999999999999'
const MISSING_ID = '88888888-8888-4888-8888-888888888888'
const CHARACTER_ID = '77777777-7777-4777-8777-777777777777'

const STORED_KEYS: Record<string, { provider: string; label: string }> = {
  [OPENAI_KEY]: { provider: 'OPENAI', label: 'Invented OpenAI key' },
  [ANTHROPIC_KEY]: { provider: 'ANTHROPIC', label: 'Invented Anthropic key' },
  [OLLAMA_KEY]: { provider: 'OLLAMA', label: 'Invented Ollama key' },
}

/** The answers HEAD gave that this phase changes on purpose, and what they are now. */
const NAMED_EXCEPTION: Record<string, { status: number; body: string }> = {
  'image POST create with a key saved for another provider': {
    status: 400,
    body: '{"error":"API key provider does not match profile provider"}',
  },
  'image PUT a key saved for another provider': {
    status: 400,
    body: '{"error":"API key provider does not match profile provider"}',
  },
  'embedding POST create with a key saved for another provider': {
    status: 400,
    body: '{"error":"API key provider does not match profile provider"}',
  },
  'embedding PUT a key saved for another provider': {
    status: 400,
    body: '{"error":"API key provider does not match profile provider"}',
  },
}

function fakePlugin(
  providerName: string,
  config: { requiresApiKey: boolean; requiresBaseUrl: boolean },
  parts: { text?: boolean; image?: boolean; embedding?: boolean; vision?: boolean },
) {
  return {
    metadata: { providerName, displayName: `${providerName[0]}${providerName.slice(1).toLowerCase()}`, abbreviation: providerName.slice(0, 3) },
    config,
    ...(parts.text
      ? {
          text: {
            capabilities: {},
            attachmentSupport: {
              supportsAttachments: Boolean(parts.vision),
              supportedMimeTypes: parts.vision ? ['image/jpeg', 'image/png'] : [],
            },
            createProvider: () => ({}),
          },
        }
      : {}),
    ...(parts.image ? { image: { createProvider: () => ({ supportedModels: ['img-a', 'img-b'] }) } } : {}),
    ...(parts.embedding
      ? {
          embedding: {
            createProvider: () => ({}),
            getModels: () => [{ id: `${providerName.toLowerCase()}-embed`, name: `${providerName} Embed`, dimensions: 768 }],
          },
        }
      : {}),
  } as any
}

const IMAGE_SERVED = new Set(['OPENAI', 'GROK'])

// --- the script -----------------------------------------------------------

interface Answer {
  name: string
  status: number
  body: string
  effects: string[]
}

type Handler = (req: any, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>

const uuidRe = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g

function makeRunner() {
  const answers: Answer[] = []
  const labels = new Map<string, string>()
  const label = (text: string) =>
    text.replace(uuidRe, (uuid) => {
      if (!labels.has(uuid)) labels.set(uuid, `<id:${labels.size + 1}>`)
      return labels.get(uuid)!
    })
  // Fixed ids keep their own labels, whatever order they first appear in.
  for (const [name, id] of Object.entries({ OPENAI_KEY, ANTHROPIC_KEY, OLLAMA_KEY, MISSING_KEY, MISSING_ID, CHARACTER_ID })) {
    labels.set(id, `<${name}>`)
  }
  let clock = Date.parse('2026-06-01T12:00:00.000Z')

  async function call(
    name: string,
    handler: Handler,
    method: string,
    pathAndQuery: string,
    body?: unknown,
    params: Record<string, string> = {},
  ): Promise<any> {
    clock += 1000
    jest.setSystemTime(clock)
    for (const effect of EFFECTS) jest.mocked(effect as jest.Mock).mockClear()
    const url = `http://localhost${pathAndQuery}`
    const request = {
      url,
      method,
      headers: new Headers(),
      json: async () => {
        if (body === INVALID_JSON) throw new SyntaxError('Unexpected token < in JSON')
        if (body === NO_BODY) throw new SyntaxError('Unexpected end of JSON input')
        return body
      },
      text: async () => (body === INVALID_JSON ? '<' : body === NO_BODY ? '' : JSON.stringify(body)),
    }
    const response = await handler(request, { params: Promise.resolve(params) })
    const parsed = await response.json()
    const effects: string[] = []
    for (const effect of EFFECTS) {
      for (const args of jest.mocked(effect as jest.Mock).mock.calls) effects.push(label(`${EFFECT_NAMES.get(effect)}(${JSON.stringify(args)})`))
    }
    answers.push({ name, status: response.status, body: label(JSON.stringify(parsed)), effects })
    return parsed
  }

  return { answers, call }
}

/** The embedding side effects, recorded per request. */
const EFFECT_NAMES = new Map<unknown, string>([
  [invalidateAllEmbeddings, 'invalidateAllEmbeddings'],
  [enqueueEmbeddingRefit, 'enqueueEmbeddingRefit'],
  [enqueueEmbeddingReindexAll, 'enqueueEmbeddingReindexAll'],
  [enqueueEmbeddingReapplyProfile, 'enqueueEmbeddingReapplyProfile'],
])
const EFFECTS = [...EFFECT_NAMES.keys()]

const INVALID_JSON = Symbol('invalid json')
const NO_BODY = Symbol('no body')

const C = '/api/v1/connection-profiles'
const I = '/api/v1/image-profiles'
const E = '/api/v1/embedding-profiles'

async function runScript(repos: {
  tags: TagsRepository
  images: ImageProfilesRepository
}): Promise<Answer[]> {
  const { answers, call } = makeRunner()
  const cc = connectionCollection as unknown as Record<string, Handler>
  const ci = connectionItem as unknown as Record<string, Handler>
  const ic = imageCollection as unknown as Record<string, Handler>
  const ii = imageItem as unknown as Record<string, Handler>
  const ec = embeddingCollection as unknown as Record<string, Handler>
  const ei = embeddingItem as unknown as Record<string, Handler>

  jest.setSystemTime(Date.parse('2026-05-01T09:00:00.000Z'))
  const noir = await repos.tags.create({ name: 'Noir', nameLower: 'noir', quickHide: false } as any)
  const pastel = await repos.tags.create({ name: 'Pastel', nameLower: 'pastel', quickHide: false } as any)
  characterTags.splice(0, characterTags.length, noir.id)

  // ---------------------------------------------------------------- connection
  await call('connection GET list, empty', cc.GET, 'GET', C)
  const alpha = await call('connection POST create, minimal', cc.POST, 'POST', C, { name: '  Alpha  ', provider: 'OPENAI', modelName: 'gpt-x' })
  const beta = await call('connection POST create, key, default and settings', cc.POST, 'POST', C, {
    name: 'Beta', provider: 'OPENAI', modelName: 'gpt-y', apiKeyId: OPENAI_KEY, isDefault: true,
    parameters: { temperature: 0.4, top_p: 0.9 }, multiCharacterPrefill: true, maxContext: '32000', isCheap: false,
  })
  const courier = await call('connection POST create, Courier with a foreign key and tools on', cc.POST, 'POST', C, {
    name: 'Carrier', provider: 'OPENAI', modelName: 'gpt-z', transport: 'courier', apiKeyId: ANTHROPIC_KEY,
    allowToolUse: true, allowWebSearch: true, supportsImageUpload: true, pseudoToolMode: 'native', isDangerousCompatible: true,
  })
  await call('connection POST create, taken name in other case and spaces', cc.POST, 'POST', C, { name: ' ALPHA ', provider: 'OPENAI', modelName: 'm' })
  await call('connection POST create, missing key', cc.POST, 'POST', C, { name: 'Gamma', provider: 'OPENAI', modelName: 'm', apiKeyId: MISSING_KEY })
  await call('connection POST create, key for another provider', cc.POST, 'POST', C, { name: 'Gamma', provider: 'OPENAI', modelName: 'm', apiKeyId: ANTHROPIC_KEY })
  await call('connection POST create, base URL required', cc.POST, 'POST', C, { name: 'Local', provider: 'OLLAMA', modelName: 'llama' })
  const local = await call('connection POST create, base URL given', cc.POST, 'POST', C, { name: 'Local', provider: 'OLLAMA', modelName: 'llama', baseUrl: 'http://localhost:11434', apiKeyId: OLLAMA_KEY })
  await call('connection POST create, Courier needs no base URL', cc.POST, 'POST', C, { name: 'Local Courier', provider: 'OLLAMA', modelName: 'llama', transport: 'courier' })
  await call('connection POST create, blank name', cc.POST, 'POST', C, { name: '   ', provider: 'OPENAI', modelName: 'm' })
  await call('connection POST create, unknown field', cc.POST, 'POST', C, { name: 'Delta', provider: 'OPENAI', modelName: 'm', colour: 'teal' })
  await call('connection POST create, unparseable body', cc.POST, 'POST', C, INVALID_JSON)
  await call('connection POST create, provider no plugin serves', cc.POST, 'POST', C, { name: 'Orphan', provider: 'NOPE', modelName: 'm' })
  await call('connection POST create, missing fallback', cc.POST, 'POST', C, { name: 'Epsilon', provider: 'OPENAI', modelName: 'm', fallbackProfileId: MISSING_ID })
  await call('connection POST create, Courier fallback', cc.POST, 'POST', C, { name: 'Epsilon', provider: 'OPENAI', modelName: 'm', fallbackProfileId: courier.profile.id })
  const withFallback = await call('connection POST create, fallback and a cheap model', cc.POST, 'POST', C, { name: 'Zeta', provider: 'ANTHROPIC', modelName: 'claude-x', apiKeyId: ANTHROPIC_KEY, fallbackProfileId: alpha.profile.id, isCheap: true, supportsImageUpload: false })
  await call('connection POST create, two faults: bad fallback and missing key', cc.POST, 'POST', C, { name: 'Eta', provider: 'OPENAI', modelName: 'm', fallbackProfileId: MISSING_ID, apiKeyId: MISSING_KEY })
  await call('connection POST create, two faults: missing key and no base URL', cc.POST, 'POST', C, { name: 'Eta', provider: 'OLLAMA', modelName: 'm', apiKeyId: MISSING_KEY })
  await call('connection POST create, two faults: no base URL and a taken name', cc.POST, 'POST', C, { name: 'alpha', provider: 'OLLAMA', modelName: 'm' })
  await call('connection POST create, two faults: foreign key and a taken name', cc.POST, 'POST', C, { name: 'alpha', provider: 'OPENAI', modelName: 'm', apiKeyId: ANTHROPIC_KEY })
  await call('connection POST create, second default', cc.POST, 'POST', C, { name: 'Theta', provider: 'ANTHROPIC', modelName: 'claude-y', isDefault: true, sortIndex: 40 })
  await call('connection GET list', cc.GET, 'GET', C)
  await call('connection GET list, imageCapable no longer filters', cc.GET, 'GET', `${C}?imageCapable=true`)
  await call('connection GET list, an unknown action', cc.GET, 'GET', `${C}?action=zzz`)
  await call('connection POST an unknown action', cc.POST, 'POST', `${C}?action=zzz`, {})
  await call('connection POST reorder', cc.POST, 'POST', `${C}?action=reorder`, { order: [{ id: alpha.profile.id, sortIndex: 9 }, { id: beta.profile.id, sortIndex: 8 }] })
  await call('connection POST reorder, not an array', cc.POST, 'POST', `${C}?action=reorder`, { order: 'first' })
  await call('connection POST reorder, a bad entry', cc.POST, 'POST', `${C}?action=reorder`, { order: [{ id: alpha.profile.id }] })
  await call('connection POST reorder, an unknown id', cc.POST, 'POST', `${C}?action=reorder`, { order: [{ id: MISSING_ID, sortIndex: 1 }] })
  await call('connection POST reorder, unparseable body', cc.POST, 'POST', `${C}?action=reorder`, INVALID_JSON)
  await call('connection GET list after reorder', cc.GET, 'GET', C)
  await call('connection POST reset-sort', cc.POST, 'POST', `${C}?action=reset-sort`, {})
  await call('connection GET list after reset-sort', cc.GET, 'GET', C)
  await call('connection POST test-connection, passes', cc.POST, 'POST', `${C}?action=test-connection`, { provider: 'OPENAI', apiKeyId: OPENAI_KEY })
  await call('connection POST test-connection, provider fails', cc.POST, 'POST', `${C}?action=test-connection`, { provider: 'FAILING' })
  await call('connection POST test-connection, missing key', cc.POST, 'POST', `${C}?action=test-connection`, { provider: 'OPENAI', apiKeyId: MISSING_KEY })
  await call('connection POST test-connection, foreign key', cc.POST, 'POST', `${C}?action=test-connection`, { provider: 'OPENAI', apiKeyId: ANTHROPIC_KEY })
  await call('connection POST test-connection, bad body', cc.POST, 'POST', `${C}?action=test-connection`, { provider: 7 })
  await call('connection POST test-message, passes', cc.POST, 'POST', `${C}?action=test-message`, { provider: 'OPENAI', apiKeyId: OPENAI_KEY, modelName: 'gpt-x' })
  await call('connection POST test-message, provider fails', cc.POST, 'POST', `${C}?action=test-message`, { provider: 'FAILING', modelName: 'gpt-x' })
  await call('connection POST test-message, missing key', cc.POST, 'POST', `${C}?action=test-message`, { provider: 'OPENAI', apiKeyId: MISSING_KEY, modelName: 'gpt-x' })
  await call('connection POST test-message, foreign key', cc.POST, 'POST', `${C}?action=test-message`, { provider: 'OPENAI', apiKeyId: ANTHROPIC_KEY, modelName: 'gpt-x' })
  await call('connection POST auto-configure', cc.POST, 'POST', `${C}?action=auto-configure`, { provider: 'OPENAI', modelName: 'gpt-x' })
  await call('connection POST auto-configure, fails', cc.POST, 'POST', `${C}?action=auto-configure`, { provider: 'OPENAI', modelName: 'explode' })
  await call('connection POST auto-configure, bad body', cc.POST, 'POST', `${C}?action=auto-configure`, { provider: 'OPENAI' })

  const aId = { id: alpha.profile.id }
  await call('connection item GET', ci.GET, 'GET', `${C}/${alpha.profile.id}`, undefined, aId)
  await call('connection item GET, unknown id', ci.GET, 'GET', `${C}/${MISSING_ID}`, undefined, { id: MISSING_ID })
  await call('connection item GET get-tags, none', ci.GET, 'GET', `${C}/${alpha.profile.id}?action=get-tags`, undefined, aId)
  await call('connection item GET get-tags, unknown id', ci.GET, 'GET', `${C}/${MISSING_ID}?action=get-tags`, undefined, { id: MISSING_ID })
  await call('connection item GET an unknown action', ci.GET, 'GET', `${C}/${alpha.profile.id}?action=zzz`, undefined, aId)
  await call('connection item POST add-tag', ci.POST, 'POST', `${C}/${alpha.profile.id}?action=add-tag`, { tagId: noir.id }, aId)
  await call('connection item POST add-tag, second', ci.POST, 'POST', `${C}/${alpha.profile.id}?action=add-tag`, { tagId: pastel.id }, aId)
  await call('connection item POST add-tag, unknown tag', ci.POST, 'POST', `${C}/${alpha.profile.id}?action=add-tag`, { tagId: MISSING_ID }, aId)
  await call('connection item POST add-tag, bad body', ci.POST, 'POST', `${C}/${alpha.profile.id}?action=add-tag`, { tagId: 'nope' }, aId)
  await call('connection item POST add-tag, unknown id', ci.POST, 'POST', `${C}/${MISSING_ID}?action=add-tag`, { tagId: noir.id }, { id: MISSING_ID })
  await call('connection item GET get-tags', ci.GET, 'GET', `${C}/${alpha.profile.id}?action=get-tags`, undefined, aId)
  await call('connection item GET with tags', ci.GET, 'GET', `${C}/${alpha.profile.id}`, undefined, aId)
  await call('connection item POST remove-tag', ci.POST, 'POST', `${C}/${alpha.profile.id}?action=remove-tag`, { tagId: pastel.id }, aId)
  await call('connection item POST no action', ci.POST, 'POST', `${C}/${alpha.profile.id}`, {}, aId)
  await call('connection item POST no action, unknown id', ci.POST, 'POST', `${C}/${MISSING_ID}`, {}, { id: MISSING_ID })
  await call('connection item POST an unknown action', ci.POST, 'POST', `${C}/${alpha.profile.id}?action=zzz`, {}, aId)
  await call('connection item POST auto-configure', ci.POST, 'POST', `${C}/${alpha.profile.id}?action=auto-configure`, {}, aId)
  await call('connection item PUT rename', ci.PUT, 'PUT', `${C}/${alpha.profile.id}`, { name: 'Alpha Prime', isCheap: true }, aId)
  await call('connection item PUT keep own name in another case', ci.PUT, 'PUT', `${C}/${alpha.profile.id}`, { name: 'ALPHA PRIME' }, aId)
  await call('connection item PUT taken name', ci.PUT, 'PUT', `${C}/${alpha.profile.id}`, { name: 'beta' }, aId)
  await call('connection item PUT unknown id', ci.PUT, 'PUT', `${C}/${MISSING_ID}`, { name: 'Nobody' }, { id: MISSING_ID })
  await call('connection item PUT missing key', ci.PUT, 'PUT', `${C}/${alpha.profile.id}`, { apiKeyId: MISSING_KEY }, aId)
  await call('connection item PUT key for another provider', ci.PUT, 'PUT', `${C}/${alpha.profile.id}`, { apiKeyId: ANTHROPIC_KEY }, aId)
  await call('connection item PUT key matching a new provider', ci.PUT, 'PUT', `${C}/${alpha.profile.id}`, { provider: 'ANTHROPIC', apiKeyId: ANTHROPIC_KEY }, aId)
  await call('connection item PUT own fallback', ci.PUT, 'PUT', `${C}/${alpha.profile.id}`, { fallbackProfileId: alpha.profile.id }, aId)
  await call('connection item PUT two faults: taken name and foreign key', ci.PUT, 'PUT', `${C}/${alpha.profile.id}`, { name: 'Beta', apiKeyId: OPENAI_KEY }, aId)
  await call('connection item PUT two faults: own fallback and missing key', ci.PUT, 'PUT', `${C}/${alpha.profile.id}`, { fallbackProfileId: alpha.profile.id, apiKeyId: MISSING_KEY }, aId)
  await call('connection item PUT bad pseudoToolMode', ci.PUT, 'PUT', `${C}/${alpha.profile.id}`, { pseudoToolMode: 'smoke' }, aId)
  await call('connection item PUT unparseable body', ci.PUT, 'PUT', `${C}/${alpha.profile.id}`, INVALID_JSON, aId)
  await call('connection item PUT null counters ignored', ci.PUT, 'PUT', `${C}/${alpha.profile.id}`, { maxImagesPerRequest: null, toolResultVerbatimTurns: null, maxContext: 0 }, aId)
  await call('connection item PUT clear the base URL of a local profile', ci.PUT, 'PUT', `${C}/${local.profile.id}`, { baseUrl: '' }, { id: local.profile.id })
  await call('connection item PUT become Courier', ci.PUT, 'PUT', `${C}/${local.profile.id}`, { transport: 'courier', allowToolUse: true }, { id: local.profile.id })
  await call('connection item PUT Courier keeps a foreign key out', ci.PUT, 'PUT', `${C}/${courier.profile.id}`, { apiKeyId: OPENAI_KEY }, { id: courier.profile.id })
  await call('connection item PUT make default', ci.PUT, 'PUT', `${C}/${alpha.profile.id}`, { isDefault: true }, aId)
  await call('connection item PUT make default again', ci.PUT, 'PUT', `${C}/${alpha.profile.id}`, { isDefault: true }, aId)
  await call('connection GET list after default moves', cc.GET, 'GET', C)
  await call('connection item PUT sampling dropped for a provider that refuses it', ci.PUT, 'PUT', `${C}/${beta.profile.id}`, { provider: 'NOSAMPLING' }, { id: beta.profile.id })
  await call('connection item DELETE an unknown action', ci.DELETE, 'DELETE', `${C}/${alpha.profile.id}?action=zzz`, undefined, aId)
  await call('connection item DELETE unknown id', ci.DELETE, 'DELETE', `${C}/${MISSING_ID}`, undefined, { id: MISSING_ID })
  await call('connection item DELETE the default, named as a fallback', ci.DELETE, 'DELETE', `${C}/${alpha.profile.id}`, undefined, aId)
  await call('connection item GET the profile whose fallback was deleted', ci.GET, 'GET', `${C}/${withFallback.profile.id}`, undefined, { id: withFallback.profile.id })
  autoConfigureFails = true
  await call('connection item POST auto-configure, fails', ci.POST, 'POST', `${C}/${beta.profile.id}?action=auto-configure`, {}, { id: beta.profile.id })
  autoConfigureFails = false
  await call('connection GET list at the end', cc.GET, 'GET', C)

  // --------------------------------------------------------------------- image
  await call('image GET list, empty', ic.GET, 'GET', I)
  const flux = await call('image POST create, minimal', ic.POST, 'POST', I, { name: ' Flux ', provider: 'OPENAI', modelName: 'img-a' })
  const dag = await call('image POST create, key, default, parameters', ic.POST, 'POST', I, {
    name: 'Daguerre', provider: 'OPENAI', modelName: 'img-b', apiKeyId: OPENAI_KEY, isDefault: true,
    parameters: { quality: 'hd', loras: [{ source: 'invented/lora', weight: 0.5 }] }, isDangerousCompatible: true,
  })
  const grok = await call('image POST create, second default', ic.POST, 'POST', I, { name: 'Grok Pictures', provider: 'GROK', modelName: 'g-1', isDefault: true, baseUrl: 'http://example.invalid' })
  await call('image POST create, provider no plugin serves', ic.POST, 'POST', I, { name: 'Orphan', provider: 'NOPE', modelName: 'm' })
  await call('image POST create, missing key', ic.POST, 'POST', I, { name: 'Lumen', provider: 'OPENAI', modelName: 'm', apiKeyId: MISSING_KEY })
  await call('image POST create, taken name', ic.POST, 'POST', I, { name: 'FLUX', provider: 'OPENAI', modelName: 'm' })
  await call('image POST create, two faults: unknown provider and missing key', ic.POST, 'POST', I, { name: 'Lumen', provider: 'NOPE', modelName: 'm', apiKeyId: MISSING_KEY })
  await call('image POST create, two faults: missing key and a taken name', ic.POST, 'POST', I, { name: 'flux', provider: 'OPENAI', modelName: 'm', apiKeyId: MISSING_KEY })
  await call('image POST create, two faults: unknown provider and a taken name', ic.POST, 'POST', I, { name: 'flux', provider: 'NOPE', modelName: 'm' })
  await call('image POST create, blank model', ic.POST, 'POST', I, { name: 'Lumen', provider: 'OPENAI', modelName: '' })
  await call('image POST create, malformed LoRA list', ic.POST, 'POST', I, { name: 'Lumen', provider: 'OPENAI', modelName: 'm', parameters: { loras: 'many' } })
  await call('image POST create, unparseable body', ic.POST, 'POST', I, INVALID_JSON)
  await call('image POST an unknown action', ic.POST, 'POST', `${I}?action=zzz`, {})
  await repos.images.update(flux.id, { tags: [noir.id, MISSING_ID] } as any)
  await repos.images.update(grok.id, { tags: [pastel.id, noir.id] } as any)
  await call('image GET list', ic.GET, 'GET', I)
  await call('image GET list, sorted for a character', ic.GET, 'GET', `${I}?sortByCharacter=${CHARACTER_ID}`)
  await call('image GET list, sorted for an unknown character', ic.GET, 'GET', `${I}?sortByCharacter=${MISSING_ID}`)
  await call('image GET an unknown action', ic.GET, 'GET', `${I}?action=zzz`)
  await call('image GET list-providers', ic.GET, 'GET', `${I}?action=list-providers`)
  await call('image GET list-models', ic.GET, 'GET', `${I}?action=list-models&provider=OPENAI&apiKeyId=${OPENAI_KEY}`)
  await call('image GET list-models, with a fetch error', ic.GET, 'GET', `${I}?action=list-models&provider=FLAKY`)
  await call('image GET list-models, no provider', ic.GET, 'GET', `${I}?action=list-models`)
  await call('image GET list-models, refused', ic.GET, 'GET', `${I}?action=list-models&provider=NOPE`)
  await call('image GET options-schema', ic.GET, 'GET', `${I}?action=options-schema&provider=OPENAI&model=img-a`)
  await call('image GET options-schema, no model', ic.GET, 'GET', `${I}?action=options-schema&provider=GROK`)
  await call('image GET options-schema, no provider', ic.GET, 'GET', `${I}?action=options-schema`)
  await call('image GET options-schema, unknown provider', ic.GET, 'GET', `${I}?action=options-schema&provider=NOPE`)
  await call('image POST validate-key', ic.POST, 'POST', `${I}?action=validate-key`, { provider: 'OPENAI', apiKeyId: OPENAI_KEY })
  await call('image POST validate-key, provider fails', ic.POST, 'POST', `${I}?action=validate-key`, { provider: 'FAILING', apiKeyId: OPENAI_KEY })
  await call('image POST validate-key, missing key', ic.POST, 'POST', `${I}?action=validate-key`, { provider: 'OPENAI', apiKeyId: MISSING_KEY })
  await call('image POST validate-key, foreign key', ic.POST, 'POST', `${I}?action=validate-key`, { provider: 'OPENAI', apiKeyId: ANTHROPIC_KEY })
  await call('image POST validate-key, no provider', ic.POST, 'POST', `${I}?action=validate-key`, { apiKeyId: OPENAI_KEY })
  await call('image POST validate-key, no key', ic.POST, 'POST', `${I}?action=validate-key`, { provider: 'OPENAI' })
  await call('image POST lora-metadata', ic.POST, 'POST', `${I}?action=lora-metadata`, { source: 'invented/lora', hfToken: 'invented-hf-token' })
  await call('image POST lora-metadata, no source', ic.POST, 'POST', `${I}?action=lora-metadata`, { source: '  ' })
  await call('image POST lora-metadata, array body', ic.POST, 'POST', `${I}?action=lora-metadata`, [])
  await call('image POST lora-metadata, bad token', ic.POST, 'POST', `${I}?action=lora-metadata`, { source: 'x/y', hfToken: 4 })
  await call('image POST lora-metadata, unparseable body', ic.POST, 'POST', `${I}?action=lora-metadata`, INVALID_JSON)

  const fId = { id: flux.id }
  await call('image item GET', ii.GET, 'GET', `${I}/${flux.id}`, undefined, fId)
  await call('image item GET, key and default', ii.GET, 'GET', `${I}/${dag.id}`, undefined, { id: dag.id })
  await call('image item GET, unknown id', ii.GET, 'GET', `${I}/${MISSING_ID}`, undefined, { id: MISSING_ID })
  await call('image item GET an unknown action', ii.GET, 'GET', `${I}/${flux.id}?action=zzz`, undefined, fId)
  await call('image item PUT rename', ii.PUT, 'PUT', `${I}/${flux.id}`, { name: 'Flux Two', parameters: { size: '1024x1024' } }, fId)
  await call('image item PUT keep own name in another case', ii.PUT, 'PUT', `${I}/${flux.id}`, { name: 'flux two' }, fId)
  await call('image item PUT taken name', ii.PUT, 'PUT', `${I}/${flux.id}`, { name: 'daguerre' }, fId)
  await call('image item PUT unknown provider', ii.PUT, 'PUT', `${I}/${flux.id}`, { provider: 'NOPE' }, fId)
  await call('image item PUT missing key', ii.PUT, 'PUT', `${I}/${flux.id}`, { apiKeyId: MISSING_KEY }, fId)
  await call('image item PUT two faults: taken name and unknown provider', ii.PUT, 'PUT', `${I}/${flux.id}`, { name: 'Daguerre', provider: 'NOPE' }, fId)
  await call('image item PUT two faults: unknown provider and missing key', ii.PUT, 'PUT', `${I}/${flux.id}`, { provider: 'NOPE', apiKeyId: MISSING_KEY }, fId)
  await call('image item PUT two faults: taken name and missing key', ii.PUT, 'PUT', `${I}/${flux.id}`, { name: 'Daguerre', apiKeyId: MISSING_KEY }, fId)
  await call('image item PUT unknown id', ii.PUT, 'PUT', `${I}/${MISSING_ID}`, { name: 'Nobody' }, { id: MISSING_ID })
  await call('image item PUT unknown field', ii.PUT, 'PUT', `${I}/${flux.id}`, { colour: 'teal' }, fId)
  await call('image item PUT unparseable body', ii.PUT, 'PUT', `${I}/${flux.id}`, INVALID_JSON, fId)
  await call('image item PUT clear the key', ii.PUT, 'PUT', `${I}/${dag.id}`, { apiKeyId: '' }, { id: dag.id })
  await call('image item PUT a key for its own provider', ii.PUT, 'PUT', `${I}/${dag.id}`, { apiKeyId: OPENAI_KEY }, { id: dag.id })
  await call('image item PUT make default', ii.PUT, 'PUT', `${I}/${flux.id}`, { isDefault: true }, fId)
  await call('image GET list after default moves', ic.GET, 'GET', I)
  await call('image item POST generate', ii.POST, 'POST', `${I}/${flux.id}?action=generate`, { prompt: 'A lighthouse at dusk', count: 2 }, fId)
  await call('image item POST generate, fails', ii.POST, 'POST', `${I}/${flux.id}?action=generate`, { prompt: 'fail' }, fId)
  await call('image item POST generate, bad body', ii.POST, 'POST', `${I}/${flux.id}?action=generate`, { prompt: '' }, fId)
  await call('image item POST generate, unknown id', ii.POST, 'POST', `${I}/${MISSING_ID}?action=generate`, { prompt: 'x' }, { id: MISSING_ID })
  await call('image item POST generate, unknown id and bad body', ii.POST, 'POST', `${I}/${MISSING_ID}?action=generate`, { prompt: '' }, { id: MISSING_ID })
  await call('image item POST no action', ii.POST, 'POST', `${I}/${flux.id}`, {}, fId)
  await call('image item POST no action, unknown id', ii.POST, 'POST', `${I}/${MISSING_ID}`, {}, { id: MISSING_ID })
  await call('image item DELETE unknown id', ii.DELETE, 'DELETE', `${I}/${MISSING_ID}`, undefined, { id: MISSING_ID })
  await call('image item DELETE an unknown action', ii.DELETE, 'DELETE', `${I}/${flux.id}?action=zzz`, undefined, fId)
  await call('image item DELETE the default', ii.DELETE, 'DELETE', `${I}/${flux.id}`, undefined, fId)
  await call('image GET list at the end', ic.GET, 'GET', I)

  // ----------------------------------------------------------------- embedding
  await call('embedding GET list, empty', ec.GET, 'GET', E)
  const vec = await call('embedding POST create, minimal', ec.POST, 'POST', E, { name: ' Vector ', provider: 'OPENAI', modelName: 'openai-embed' })
  const builtin = await call('embedding POST create, Built-in default', ec.POST, 'POST', E, { name: 'Built-in', provider: 'BUILTIN', modelName: 'tfidf', isDefault: true })
  enqueueFails = true
  const ollama = await call('embedding POST create, default whose re-embed cannot be queued', ec.POST, 'POST', E, {
    name: 'Local Vectors', provider: 'OLLAMA', modelName: 'nomic', baseUrl: 'http://localhost:11434', apiKeyId: OLLAMA_KEY, isDefault: true, dimensions: 768, truncateToDimensions: 512, normalizeL2: false,
  })
  enqueueFails = false
  const quiet = await call('embedding POST create, quiet (no stats)', ec.POST, 'POST', E, { name: 'Quiet', provider: 'OPENAI', modelName: 'openai-embed', dimensions: 1536 })
  await call('embedding POST create, stats that throw', ec.POST, 'POST', E, { name: 'Stats Throw', provider: 'OPENAI', modelName: 'openai-embed' })
  await call('embedding POST create, provider no plugin serves', ec.POST, 'POST', E, { name: 'Orphan', provider: 'NOPE', modelName: 'm' })
  await call('embedding POST create, missing key', ec.POST, 'POST', E, { name: 'Lumen', provider: 'OPENAI', modelName: 'm', apiKeyId: MISSING_KEY })
  await call('embedding POST create, taken name', ec.POST, 'POST', E, { name: 'vector', provider: 'OPENAI', modelName: 'm' })
  await call('embedding POST create, two faults: unknown provider and missing key', ec.POST, 'POST', E, { name: 'Lumen', provider: 'NOPE', modelName: 'm', apiKeyId: MISSING_KEY })
  await call('embedding POST create, two faults: missing key and a taken name', ec.POST, 'POST', E, { name: 'VECTOR', provider: 'OPENAI', modelName: 'm', apiKeyId: MISSING_KEY })
  await call('embedding POST create, blank provider', ec.POST, 'POST', E, { name: 'Lumen', provider: ' ', modelName: 'm' })
  await call('embedding POST create, bad dimensions', ec.POST, 'POST', E, { name: 'Lumen', provider: 'OPENAI', modelName: 'm', dimensions: -3 })
  await call('embedding POST create, unparseable body', ec.POST, 'POST', E, INVALID_JSON)
  await call('embedding POST an unknown action', ec.POST, 'POST', `${E}?action=zzz`, {})
  await call('embedding GET list', ec.GET, 'GET', E)
  await call('embedding GET an unknown action', ec.GET, 'GET', `${E}?action=zzz`)
  await call('embedding GET list-providers', ec.GET, 'GET', `${E}?action=list-providers`)
  await call('embedding GET list-models, all', ec.GET, 'GET', `${E}?action=list-models`)
  await call('embedding GET list-models, one', ec.GET, 'GET', `${E}?action=list-models&provider=openai`)
  await call('embedding GET list-models, refused', ec.GET, 'GET', `${E}?action=list-models&provider=nope`)
  await call('embedding GET fetch-models', ec.GET, 'GET', `${E}?action=fetch-models&provider=ollama&baseUrl=http://localhost:11434&apiKeyId=${OLLAMA_KEY}`)
  await call('embedding GET fetch-models, no provider', ec.GET, 'GET', `${E}?action=fetch-models`)
  await call('embedding GET fetch-models, refused', ec.GET, 'GET', `${E}?action=fetch-models&provider=nope`)
  await call('embedding POST test', ec.POST, 'POST', `${E}?action=test`, { provider: 'OPENAI', modelName: 'openai-embed', apiKeyId: OPENAI_KEY })
  await call('embedding POST test, Built-in', ec.POST, 'POST', `${E}?action=test`, { provider: 'BUILTIN', modelName: 'tfidf' })
  await call('embedding POST test, provider fails', ec.POST, 'POST', `${E}?action=test`, { provider: 'FAILING', modelName: 'm' })
  await call('embedding POST test, foreign key', ec.POST, 'POST', `${E}?action=test`, { provider: 'OPENAI', modelName: 'm', apiKeyId: ANTHROPIC_KEY })
  await call('embedding POST test, bad body', ec.POST, 'POST', `${E}?action=test`, { provider: 'OPENAI' })

  const vId = { id: vec.id }
  const bId = { id: builtin.id }
  const oId = { id: ollama.id }
  await call('embedding item GET', ei.GET, 'GET', `${E}/${vec.id}`, undefined, vId)
  await call('embedding item GET, key', ei.GET, 'GET', `${E}/${ollama.id}`, undefined, oId)
  await call('embedding item GET, unknown id', ei.GET, 'GET', `${E}/${MISSING_ID}`, undefined, { id: MISSING_ID })
  await call('embedding item PUT rename a non-default', ei.PUT, 'PUT', `${E}/${vec.id}`, { name: 'Vector Two' }, vId)
  await call('embedding item PUT change the model of a non-default', ei.PUT, 'PUT', `${E}/${vec.id}`, { modelName: 'other-embed', dimensions: 256, truncateToDimensions: 128 }, vId)
  await call('embedding item PUT taken name', ei.PUT, 'PUT', `${E}/${vec.id}`, { name: 'built-in' }, vId)
  await call('embedding item PUT keep own name in another case', ei.PUT, 'PUT', `${E}/${vec.id}`, { name: 'VECTOR TWO' }, vId)
  await call('embedding item PUT unknown provider', ei.PUT, 'PUT', `${E}/${vec.id}`, { provider: 'NOPE' }, vId)
  await call('embedding item PUT missing key', ei.PUT, 'PUT', `${E}/${vec.id}`, { apiKeyId: MISSING_KEY }, vId)
  await call('embedding item PUT two faults: unknown provider and a taken name', ei.PUT, 'PUT', `${E}/${vec.id}`, { provider: 'NOPE', name: 'Quiet' }, vId)
  await call('embedding item PUT two faults: taken name and missing key', ei.PUT, 'PUT', `${E}/${vec.id}`, { name: 'Quiet', apiKeyId: MISSING_KEY }, vId)
  await call('embedding item PUT unknown id', ei.PUT, 'PUT', `${E}/${MISSING_ID}`, { name: 'Nobody' }, { id: MISSING_ID })
  await call('embedding item PUT bad dimensions', ei.PUT, 'PUT', `${E}/${vec.id}`, { dimensions: 0 }, vId)
  await call('embedding item PUT unparseable body', ei.PUT, 'PUT', `${E}/${vec.id}`, INVALID_JSON, vId)
  await call('embedding item PUT the default, saved unchanged', ei.PUT, 'PUT', `${E}/${ollama.id}`, { name: 'Local Vectors', modelName: 'nomic', dimensions: 768, truncateToDimensions: 512, isDefault: true }, oId)
  await call('embedding item PUT the default, truncation narrowed', ei.PUT, 'PUT', `${E}/${ollama.id}`, { truncateToDimensions: 256 }, oId)
  await call('embedding item PUT the default, truncation widened', ei.PUT, 'PUT', `${E}/${ollama.id}`, { truncateToDimensions: 1024 }, oId)
  await call('embedding item PUT the default, truncation cleared', ei.PUT, 'PUT', `${E}/${ollama.id}`, { truncateToDimensions: null }, oId)
  await call('embedding item PUT the default, model changed', ei.PUT, 'PUT', `${E}/${ollama.id}`, { modelName: 'nomic-2' }, oId)
  await call('embedding item PUT the default, dimensions changed', ei.PUT, 'PUT', `${E}/${ollama.id}`, { dimensions: 1024 }, oId)
  await call('embedding item PUT the default, provider changed', ei.PUT, 'PUT', `${E}/${ollama.id}`, { provider: 'OPENAI', apiKeyId: OPENAI_KEY, baseUrl: null }, oId)
  await call('embedding item PUT a non-default becomes the default', ei.PUT, 'PUT', `${E}/${builtin.id}`, { isDefault: true }, bId)
  await call('embedding item PUT the Built-in default, model changed', ei.PUT, 'PUT', `${E}/${builtin.id}`, { modelName: 'tfidf-2' }, bId)
  await call('embedding item PUT a non-default, isDefault false', ei.PUT, 'PUT', `${E}/${vec.id}`, { isDefault: false, truncateToDimensions: 64 }, vId)
  await call('embedding GET list after default moves', ec.GET, 'GET', E)
  await call('embedding item POST refit', ei.POST, 'POST', `${E}/${builtin.id}?action=refit`, {}, bId)
  await call('embedding item POST refit, not Built-in', ei.POST, 'POST', `${E}/${vec.id}?action=refit`, {}, vId)
  await call('embedding item POST refit, unknown id', ei.POST, 'POST', `${E}/${MISSING_ID}?action=refit`, {}, { id: MISSING_ID })
  await call('embedding item POST reindex, no body', ei.POST, 'POST', `${E}/${vec.id}?action=reindex`, NO_BODY, vId)
  await call('embedding item POST reindex, all', ei.POST, 'POST', `${E}/${vec.id}?action=reindex`, { scope: 'all' }, vId)
  await call('embedding item POST reindex, mismatched-dim', ei.POST, 'POST', `${E}/${vec.id}?action=reindex`, { scope: 'mismatched-dim' }, vId)
  await call('embedding item POST reindex, mismatched-dim without a size', ei.POST, 'POST', `${E}/${builtin.id}?action=reindex`, { scope: 'mismatched-dim' }, bId)
  await call('embedding item POST reindex, bad scope', ei.POST, 'POST', `${E}/${vec.id}?action=reindex`, { scope: 'some' }, vId)
  await call('embedding item POST reindex, unknown id', ei.POST, 'POST', `${E}/${MISSING_ID}?action=reindex`, {}, { id: MISSING_ID })
  await call('embedding item POST reapply', ei.POST, 'POST', `${E}/${vec.id}?action=reapply`, {}, vId)
  await call('embedding item POST reapply, no truncation', ei.POST, 'POST', `${E}/${quiet.id}?action=reapply`, {}, { id: quiet.id })
  await call('embedding item POST reapply, unknown id', ei.POST, 'POST', `${E}/${MISSING_ID}?action=reapply`, {}, { id: MISSING_ID })
  await call('embedding item POST no action', ei.POST, 'POST', `${E}/${vec.id}`, {}, vId)
  await call('embedding item POST no action, unknown id', ei.POST, 'POST', `${E}/${MISSING_ID}`, {}, { id: MISSING_ID })
  await call('embedding item POST an unknown action', ei.POST, 'POST', `${E}/${vec.id}?action=zzz`, {}, vId)
  await call('embedding item DELETE unknown id', ei.DELETE, 'DELETE', `${E}/${MISSING_ID}`, undefined, { id: MISSING_ID })
  await call('embedding item DELETE the default', ei.DELETE, 'DELETE', `${E}/${builtin.id}`, undefined, bId)
  await call('embedding GET list at the end', ec.GET, 'GET', E)

  // ------------------------------------------- the named exception, run last
  await call('image POST create with a key saved for another provider', ic.POST, 'POST', I, { name: 'Borrowed', provider: 'OPENAI', modelName: 'm', apiKeyId: ANTHROPIC_KEY })
  await call('image PUT a key saved for another provider', ii.PUT, 'PUT', `${I}/${dag.id}`, { apiKeyId: ANTHROPIC_KEY }, { id: dag.id })
  await call('embedding POST create with a key saved for another provider', ec.POST, 'POST', E, { name: 'Borrowed', provider: 'OPENAI', modelName: 'm', apiKeyId: OLLAMA_KEY })
  await call('embedding PUT a key saved for another provider', ei.PUT, 'PUT', `${E}/${vec.id}`, { apiKeyId: ANTHROPIC_KEY }, vId)

  return answers
}

// --- stubs ------------------------------------------------------------------

const characterTags: string[] = []
let autoConfigureFails = false
let enqueueFails = false

const mockRepos = createMockRepositoryContainer() as any

beforeAll(() => {
  jest.useFakeTimers({
    doNotFake: [
      'hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame',
      'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval',
      'clearInterval', 'setTimeout', 'clearTimeout',
    ],
  })
})

afterAll(() => jest.useRealTimers())

let answers: Answer[] = []

beforeAll(async () => {
  mockDb = new Database(':memory:')
  await providerRegistry.initialize([
    fakePlugin('OPENAI', { requiresApiKey: true, requiresBaseUrl: false }, { text: true, image: true, embedding: true, vision: true }),
    fakePlugin('ANTHROPIC', { requiresApiKey: true, requiresBaseUrl: false }, { text: true, vision: true }),
    fakePlugin('OLLAMA', { requiresApiKey: false, requiresBaseUrl: true }, { text: true, embedding: true }),
    fakePlugin('GROK', { requiresApiKey: true, requiresBaseUrl: false }, { text: true, image: true }),
    fakePlugin('BUILTIN', { requiresApiKey: false, requiresBaseUrl: false }, { embedding: true }),
    {
      ...fakePlugin('NOSAMPLING', { requiresApiKey: true, requiresBaseUrl: false }, { text: true }),
      text: { capabilities: { samplingParameters: false }, attachmentSupport: { supportsAttachments: false, supportedMimeTypes: [] }, createProvider: () => ({}) },
    },
  ])

  const connections = new ConnectionProfilesRepository()
  ;(connections as any).findApiKeyById = async (id: string) => {
    const key = STORED_KEYS[id]
    if (!key) return null
    return { id, provider: key.provider, label: key.label, isActive: true, key_value: 'invented-key-value', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }
  }
  const images = new ImageProfilesRepository()
  const embeddings = new EmbeddingProfilesRepository()
  const tags = new TagsRepository()
  mockRepos.connections = connections
  mockRepos.imageProfiles = images
  mockRepos.embeddingProfiles = embeddings
  mockRepos.tags = tags
  mockRepos.characters = { findByIdRaw: async (id: string) => (id === CHARACTER_ID ? { id, tags: [...characterTags] } : null) }
  mockRepos.tfidfVocabularies = {
    findByProfileId: async () => ({ vocabularySize: 1200, avgDocLength: 42.5, includeBigrams: true, fittedAt: '2026-02-03T04:05:06.000Z', extra: 'not served' }),
  }
  mockRepos.memories.countCorpusSince = async () => ({ total: 3, createdSince: 0 })
  mockRepos.embeddingStatus = {
    getStatsByProfileId: async (id: string) => {
      const profile = await embeddings.findById(id)
      if (profile?.name === 'Stats Throw') throw new Error('stats unavailable')
      if (profile?.name === 'Quiet') return { total: 0, embedded: 0, pending: 0, failed: 0 }
      return { total: 5, embedded: 3, pending: 1, failed: 1 }
    },
  }
  jest.mocked(getRepositories).mockReturnValue(mockRepos)
  jest.mocked(getRepositoriesSafe).mockResolvedValue(mockRepos)
  setupAuthMocks(getServerSession as unknown as Parameters<typeof setupAuthMocks>[0], mockRepos)

  const wire = () => {
    jest.mocked(createImageProvider).mockImplementation(((provider: string) => {
      if (!IMAGE_SERVED.has(provider)) throw new Error(`Provider '${provider}' not found in registry`)
      return {} as never
    }) as never)
    jest.mocked(probeProvider).mockImplementation((async (_repos: unknown, input: any) => {
      if (input.apiKeyId === MISSING_KEY) return { ok: false, reason: 'key-not-found', status: 404, message: 'API key not found' }
      if (input.apiKeyId && STORED_KEYS[input.apiKeyId]?.provider !== input.provider) {
        return { ok: false, reason: 'key-for-another-provider', status: 400, message: 'API key provider does not match the requested provider' }
      }
      if (input.provider === 'FAILING') return { ok: true, passed: false, error: 'The provider said no' }
      if (input.provider === 'BUILTIN') return { ok: true, passed: true, message: 'Built-in embeddings need no connection.' }
      return { ok: true, passed: true, message: 'Connected', responsePreview: 'Hello there', modelCount: 3, dimensions: 1536 }
    }) as never)
    jest.mocked(listProviderModels).mockImplementation((async (_repos: unknown, input: any) => {
      if (input.provider === 'NOPE') return { ok: false, reason: 'provider-missing', status: 400, message: 'Provider NOPE is not available' }
      return {
        ok: true,
        list: {
          provider: input.provider,
          models: ['m-1', 'm-2'],
          modelsWithInfo: [{ id: 'm-1', name: 'Model One' }, { id: 'm-2', name: 'Model Two' }],
          count: input.provider === 'BUILTIN' ? 0 : 2,
          source: input.source ?? 'live',
          supportedModels: ['m-1'],
          loraSupport: input.provider === 'OPENAI' ? { maxLoras: 2 } : undefined,
          ...(input.provider === 'FLAKY' ? { fetchError: 'Timed out' } : {}),
        },
      }
    }) as never)
    jest.mocked(autoConfigureProfile).mockImplementation((async (target: any) => {
      if (target.modelName === 'explode' || autoConfigureFails) throw new Error('No catalog knows this model')
      return {
        maxContext: 128000, maxTokens: 4096, temperature: 0.7, topP: 1, modelClass: null,
        isDangerousCompatible: false, supportsTools: true, supportsImages: true,
        fieldSources: { maxContext: { kind: 'catalog' }, maxTokens: { kind: 'catalog' } },
      }
    }) as never)
    jest.mocked(executeImageGenerationTool).mockImplementation((async (input: any) =>
      input.prompt === 'fail'
        ? { success: false, error: 'PROVIDER_ERROR', code: 'PROVIDER_ERROR', message: 'Image generation failed: The muse is out' }
        : { success: true, images: [{ id: 'img-1', url: '/x' }], expandedPrompt: `${input.prompt}, expanded`, provider: 'OPENAI', model: 'img-a' }) as never)
    jest.mocked(lookupHuggingFaceLora).mockImplementation((async (source: string, token?: string) => ({ ok: true, source, usedToken: Boolean(token) })) as never)
    jest.mocked(resolveLoraSupport).mockImplementation(((provider: string) => (provider === 'OPENAI' ? { maxLoras: 2 } : null)) as never)
    jest.mocked(invalidateAllEmbeddings).mockImplementation((async () => 7) as never)
    let jobs = 0
    for (const fn of [enqueueEmbeddingRefit, enqueueEmbeddingReindexAll, enqueueEmbeddingReapplyProfile]) {
      jest.mocked(fn).mockImplementation((async () => {
        if (enqueueFails) throw new Error('queue closed')
        jobs += 1
        return `job-${jobs}`
      }) as never)
    }
  }
  wire()

  answers = await runScript({ tags, images })

  if (RECORD) {
    fs.mkdirSync(path.dirname(FIXTURE), { recursive: true })
    fs.writeFileSync(FIXTURE, JSON.stringify(answers, null, 2) + '\n')
  }
})

afterAll(() => mockDb?.close())

describe('the profile route factory answers as the hand-written routes did', () => {
  const recorded: Answer[] = fs.existsSync(FIXTURE) ? JSON.parse(fs.readFileSync(FIXTURE, 'utf8')) : []

  it('the recording covers every case the script runs, in order', () => {
    expect(answers.map((a) => a.name)).toEqual(recorded.map((a) => a.name))
  })

  it('every answer outside the named exception is byte for byte the recorded one, with the same side effects', () => {
    const differences: string[] = []
    recorded.forEach((before, index) => {
      if (before.name in NAMED_EXCEPTION) return
      const now = answers[index]
      if (!now || now.status !== before.status || now.body !== before.body || JSON.stringify(now.effects) !== JSON.stringify(before.effects)) {
        differences.push(
          `${before.name}\n  before: ${before.status} ${before.body} ${JSON.stringify(before.effects)}\n  now:    ${now?.status} ${now?.body} ${JSON.stringify(now?.effects)}`,
        )
      }
    })
    expect(differences).toEqual([])
  })

  it('a key saved for another provider is refused for image and embedding saves, as for connection profiles', () => {
    for (const [name, expected] of Object.entries(NAMED_EXCEPTION)) {
      const now = answers.find((a) => a.name === name)
      expect({ name, status: now?.status, body: now?.body, effects: now?.effects }).toEqual({ name, ...expected, effects: [] })
    }
  })
})

describe('ensurePluginsLoaded before servedProvider check (#1470)', () => {
  beforeEach(() => {
    jest.mocked(isPluginSystemInitialized).mockReturnValue(true)
    jest.mocked(initializePlugins).mockReset()
  })

  it('calls initializePlugins once before providerRefusal when creating an image profile while uninitialized', async () => {
    const order: string[] = []
    jest.mocked(isPluginSystemInitialized).mockReturnValue(false)
    jest.mocked(initializePlugins).mockImplementationOnce(async () => {
      order.push('initializePlugins')
      return { kind: 'loaded', stats: { total: 1, enabled: 1, disabled: 0, errors: 0 }, warnings: [], errors: [], unreadFolders: [] }
    })
    const prevImpl = jest.mocked(createImageProvider).getMockImplementation()
    jest.mocked(createImageProvider).mockImplementation(((p: string) => {
      order.push('createImageProvider')
      return prevImpl ? prevImpl(p) : ({} as never)
    }) as never)

    try {
      const req = new Request('http://localhost/api/v1/image-profiles', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Ensure Loaded Order Check',
          provider: 'OPENAI',
          modelName: 'gpt-image-1',
        }),
      })
      const res = await imageCollection.POST(req)
      expect(res.status).toBe(201)
      expect(initializePlugins).toHaveBeenCalledTimes(1)
      expect(order).toEqual(['initializePlugins', 'createImageProvider'])
    } finally {
      if (prevImpl) jest.mocked(createImageProvider).mockImplementation(prevImpl)
      jest.mocked(isPluginSystemInitialized).mockReturnValue(true)
    }
  })

  it('accepts a profile create whose provider plugin loads on the ensurePluginsLoaded retry', async () => {
    let loaded = false
    jest.mocked(isPluginSystemInitialized).mockImplementation(() => loaded)
    jest.mocked(initializePlugins).mockImplementationOnce(async () => {
      loaded = true
      return { kind: 'loaded', stats: { total: 1, enabled: 1, disabled: 0, errors: 0 }, warnings: [], errors: [], unreadFolders: [] }
    })
    const prevImpl = jest.mocked(createImageProvider).getMockImplementation()
    jest.mocked(createImageProvider).mockImplementation(((p: string) => {
      if (!loaded) throw new Error(`Image provider ${p} not found`)
      return prevImpl ? prevImpl(p) : ({} as never)
    }) as never)

    try {
      const req = new Request('http://localhost/api/v1/image-profiles', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Retry Loaded Image Profile',
          provider: 'OPENAI',
          modelName: 'gpt-image-1',
        }),
      })
      const res = await imageCollection.POST(req)
      expect(res.status).toBe(201)
      expect(initializePlugins).toHaveBeenCalledTimes(1)
    } finally {
      if (prevImpl) jest.mocked(createImageProvider).mockImplementation(prevImpl)
      jest.mocked(isPluginSystemInitialized).mockReturnValue(true)
    }
  })

  it('does not call initializePlugins on a profile update whose body names no provider (guard)', async () => {
    const createReq = new Request('http://localhost/api/v1/image-profiles', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Rename Without Provider',
        provider: 'OPENAI',
        modelName: 'gpt-image-1',
      }),
    })
    const created = await (await imageCollection.POST(createReq)).json()
    const id = created.id as string

    jest.mocked(isPluginSystemInitialized).mockReturnValue(false)
    jest.mocked(initializePlugins).mockClear()

    try {
      const updateReq = new Request(`http://localhost/api/v1/image-profiles/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Renamed Without Provider' }),
      })
      const res = await imageItem.PUT(updateReq, { params: Promise.resolve({ id }) })
      expect(res.status).toBe(200)
      expect(initializePlugins).not.toHaveBeenCalled()
    } finally {
      jest.mocked(isPluginSystemInitialized).mockReturnValue(true)
    }
  })
})
