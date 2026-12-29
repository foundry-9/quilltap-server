/**
 * The set-up wizard run again over a working instance: its own loader, preload,
 * reducer and Save, over a stand-in server that reads the settings write with
 * the route's schema and, as the route does, lays it over what is stored.
 */
import { layPatchOver } from '@/lib/schemas/patch-schema'
import { CheapLLMSettingsSchema } from '@/lib/schemas/settings.types'
import { ChatSettingsPutSchema } from '@/server/routes/v1/settings/chat/route'
import { existingProfilesFrom, saveStackConfiguration } from '@/lib/ui/first-run/save-configuration'
import { loadExistingConfig } from '@/lib/ui/first-run/wizard-api'
import {
  INITIAL_WIZARD_STATE,
  preloadedWizardState,
  stackSaveInput,
  wizardReducer,
  type WizardAction,
} from '@/lib/ui/first-run/wizard-state'

const P = '11111111-1111-4111-8111-111111111111'
const G = '22222222-2222-4222-8222-222222222222'
const O = '33333333-3333-4333-8333-333333333333'
const NEW = '44444444-4444-4444-8444-444444444444'

interface Row {
  id: string
  name: string
  provider: string
  apiKeyId: string | null
  baseUrl: string | null
  modelName: string
  isDefault: boolean
  isCheap: boolean
}
const row = (id: string, name: string, modelName: string, over: Partial<Row> = {}): Row => ({
  id, name, provider: 'ACME', apiKeyId: 'k', baseUrl: null, modelName, isDefault: false, isCheap: false, ...over,
})

let profiles: Row[]
let cheap: Record<string, unknown> | undefined
let writes: string[]
const realFetch = global.fetch

beforeEach(() => {
  writes = []
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(init.body as string) : undefined
    const ok = (json: unknown) => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => json,
      text: async () => JSON.stringify(json),
    })
    if (method !== 'GET') writes.push(`${method} ${url}`)
    if (url === '/api/v1/api-keys') return ok({ apiKeys: [{ id: 'k', provider: 'ACME', label: 'a', isActive: true }] })
    if (url === '/api/v1/connection-profiles') {
      if (method === 'GET') return ok({ profiles })
      const made = row(NEW, body.name, body.modelName, body)
      if (made.isDefault) profiles.forEach((p) => (p.isDefault = false))
      profiles.push(made)
      return ok({ profile: made })
    }
    if (url.startsWith('/api/v1/connection-profiles/')) {
      Object.assign(profiles.find((p) => url.endsWith(p.id))!, body)
      return ok({})
    }
    if (url === '/api/v1/settings/chat') {
      if (method === 'PUT') cheap = layPatchOver(CheapLLMSettingsSchema, cheap ?? {}, ChatSettingsPutSchema.parse(body).cheapLLMSettings ?? {}) as Record<string, unknown>
      return ok({ cheapLLMSettings: cheap })
    }
    return ok({ profiles: [] })
  }) as unknown as typeof fetch
})
afterEach(() => {
  global.fetch = realFetch
})

/** Open the wizard from Settings, make `edits`, and Save as the last step does, over the setup read afresh. */
async function rerun(...edits: WizardAction[]): Promise<void> {
  let state = wizardReducer(INITIAL_WIZARD_STATE, {
    type: 'LOAD_EXISTING_CONFIG',
    state: preloadedWizardState(await loadExistingConfig()),
  })
  for (const edit of edits) state = wizardReducer(state, edit)
  await saveStackConfiguration({ ...stackSaveInput(state), ...existingProfilesFrom(await loadExistingConfig()) })
}
const chat = (model: string): WizardAction => ({ type: 'SET_CHAT_CONFIG', config: { model } })
const background = (model: string): WizardAction => ({ type: 'SET_CHEAP_CONFIG', config: { model } })
const byId = (id: string) => profiles.find((p) => p.id === id)

describe('one profile that is both the default and the background one', () => {
  beforeEach(() => {
    profiles = [row(P, 'House voice', 'big', { isDefault: true, isCheap: true })]
    cheap = { strategy: 'USER_DEFINED', userDefinedProfileId: P, fallbackToLocal: true, allowCheapFallback: false }
  })

  it('stays on its model when only the background model changes; the background work gets a profile of its own', async () => {
    await rerun(background('small'))
    expect(byId(P)).toMatchObject({ modelName: 'big', isDefault: true })
    expect(byId(NEW)).toMatchObject({ modelName: 'small', isDefault: false, isCheap: true, apiKeyId: 'k' })
    expect(cheap).toMatchObject({ strategy: 'USER_DEFINED', userDefinedProfileId: NEW })
  })

  it('takes a new chat model, and leaves the background work on the old one', async () => {
    await rerun(chat('huge'))
    expect(byId(P)).toMatchObject({ modelName: 'huge', isDefault: true })
    expect(byId(NEW)).toMatchObject({ modelName: 'big', isDefault: false, isCheap: true })
    expect(cheap).toMatchObject({ strategy: 'USER_DEFINED', userDefinedProfileId: NEW })
  })

  it('keeps both choices when both change', async () => {
    await rerun(chat('huge'), background('small'))
    expect(byId(P)).toMatchObject({ modelName: 'huge', isDefault: true })
    expect(byId(NEW)).toMatchObject({ modelName: 'small', isDefault: false })
  })

  it('stays the one profile when both move to the same model', async () => {
    await rerun(chat('huge'), background('huge'))
    expect(profiles).toHaveLength(1)
    expect(profiles[0]).toMatchObject({ name: 'House voice', modelName: 'huge', isDefault: true })
    expect(cheap).toMatchObject({ userDefinedProfileId: P })
  })
})

it('leaves the old default where it was when the chat moves to another provider, so that provider keeps a profile (#991)', async () => {
  profiles = [row(P, 'House voice', 'big', { isDefault: true })]
  cheap = { strategy: 'PROVIDER_CHEAPEST' }
  await rerun({ type: 'SET_CHAT_CONFIG', config: { provider: 'ZENITH', model: 'zen-1' } })
  expect(byId(P)).toMatchObject({ provider: 'ACME', modelName: 'big' })
  expect(byId(NEW)).toMatchObject({ provider: 'ZENITH', modelName: 'zen-1', isDefault: true })
})

describe('the Cheap LLM settings', () => {
  const MAIN = () => row(P, 'Main', 'big', { isDefault: true })
  const THRIFTY = () => row(G, 'Thrifty', 'small', { isCheap: true })
  const DRESSER = () => row(O, 'Dresser', 'mid')

  it.each([
    ['LOCAL_FIRST', null],
    ['PROVIDER_CHEAPEST', null],
    ['USER_DEFINED', G],
    ['USER_DEFINED', O],
    ['USER_DEFINED', null],
  ])('are not touched by a Save that changed nothing (%s, %s)', async (strategy, userDefinedProfileId) => {
    profiles = [MAIN(), THRIFTY(), DRESSER()]
    cheap = { strategy, userDefinedProfileId, defaultCheapProfileId: O, outfitSelectionProfileId: O, fallbackToLocal: false, allowCheapFallback: true }
    const before = { ...cheap }
    await rerun()
    expect(writes).toEqual([])
    expect(cheap).toEqual(before)
  })

  it('open on the background profile chosen by hand, ticked "cheap" or not', async () => {
    profiles = [MAIN(), THRIFTY(), DRESSER()]
    cheap = { strategy: 'USER_DEFINED', userDefinedProfileId: O }
    expect(preloadedWizardState(await loadExistingConfig()).cheapConfig).toEqual({ strategy: 'USER_DEFINED', provider: 'ACME', model: 'mid' })
    await rerun(background('mid2'))
    expect(byId(O)).toMatchObject({ name: 'Dresser', modelName: 'mid2' })
    expect(byId(G)).toMatchObject({ modelName: 'small' })
    expect(cheap).toMatchObject({ userDefinedProfileId: O })
  })

  it('keep the Green Room model and the fallback choices when the background choice changes; a global default, which would outrank it, gives way', async () => {
    profiles = [MAIN(), THRIFTY(), DRESSER()]
    cheap = { strategy: 'LOCAL_FIRST', userDefinedProfileId: null, defaultCheapProfileId: O, outfitSelectionProfileId: O, fallbackToLocal: false, allowCheapFallback: true }
    await rerun({ type: 'SET_CHEAP_CONFIG', config: { strategy: 'USER_DEFINED', provider: 'ACME', model: 'small' } })
    expect(cheap).toEqual({
      strategy: 'USER_DEFINED',
      userDefinedProfileId: G,
      defaultCheapProfileId: null,
      outfitSelectionProfileId: O,
      fallbackToLocal: false,
      allowCheapFallback: true,
    })
  })

  it('are not written over when they cannot be read', async () => {
    profiles = [MAIN()]
    const answer = global.fetch
    global.fetch = jest.fn(async (url: string, init?: RequestInit) =>
      url === '/api/v1/settings/chat' ? { ok: false, status: 500, json: async () => ({}) } : answer(url, init),
    ) as unknown as typeof fetch
    await expect(loadExistingConfig()).rejects.toThrow('settings')
  })
})
