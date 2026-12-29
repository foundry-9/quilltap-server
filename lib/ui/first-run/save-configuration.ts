/**
 * Writing a chosen AI stack to the instance: the default chat profile, a
 * Manual background profile, the embedding and image profiles, and the cheap
 * LLM strategy.
 *
 * The provider wizard's Save and Quick Setup's Finish both write here, so a
 * profile is named, kept, updated or created the same way whichever path made
 * the choice. Each part goes through `planProfileWrite`: a run over an existing
 * setup never re-creates what is already there under a taken name (#268), and a
 * new key or address reaches the profiles that use it even when nothing else
 * about them changed (#809).
 *
 * @module lib/ui/first-run/save-configuration
 */

import type {
  ChatConfig,
  CheapConfig,
  EmbeddingConfig,
  ExistingProfiles,
  ImageConfig,
  TakenProfileNames,
} from './types'
import {
  createConnectionProfile,
  createEmbeddingProfile,
  createImageProfile,
  startBuiltinEmbeddingJobs,
  updateChatSettings,
  updateConnectionProfile,
  updateEmbeddingProfile,
  updateImageProfile,
  type loadExistingConfig,
} from './wizard-api'
import { planProfileWrite, uniqueName, type DesiredProfile, type ExistingProfileRef, type ProfileConnection, type ProfileWritePlan } from './profile-plan'
import { pickProfile } from '@/lib/profiles/pick'
import type { CheapLLMSettings } from '@/lib/schemas/settings.types'
import { BUILTIN_PROVIDER } from '@/lib/ui/profiles/embedding-form'

export interface StackSaveInput {
  /** A provider's display name, for the profile names. */
  providerDisplayName: (providerId: string) => string
  /** The stored key each provider's profiles use; absent for a keyless provider. */
  apiKeyIds: Record<string, string | undefined>
  baseUrls: Record<string, string>
  /**
   * Providers whose key, or whose address, is only what the wizard found: a
   * profile that has one of its own keeps it. Absent for a run that began with
   * nothing, where every key and address was chosen in it.
   */
  unchangedKeys?: ReadonlySet<string>
  /** Whether a provider's profiles are no use without a key; every one, when absent. */
  requiresApiKey?: (providerId: string) => boolean
  unchangedAddresses?: ReadonlySet<string>
  chatConfig: ChatConfig
  cheapConfig: CheapConfig
  embeddingConfig: EmbeddingConfig | null
  imageConfig: ImageConfig | null
  existingProfiles: ExistingProfiles
  takenProfileNames: TakenProfileNames
  /** The Cheap LLM settings as they stand, to see whether a global default would outrank the choice. Never sent back. */
  cheapLLMSettings?: Partial<CheapLLMSettings>
  /** The background choice is the one the wizard found. */
  backgroundUnchanged?: boolean
}

/** What first run calls the Built-in embedder it makes. */
const BUILTIN_EMBEDDING_NAME = 'Built-in TF-IDF'

type ExistingConfig = Awaited<ReturnType<typeof loadExistingConfig>>

/** The profile chosen for background work: the one named in the settings, else the first ticked "cheap". */
export function backgroundProfileOf(config: ExistingConfig): ExistingConfig['connectionProfiles'][number] | undefined {
  const chosen = config.chatSettings?.cheapLLMSettings?.userDefinedProfileId
  return config.connectionProfiles.find((p) => p.id === chosen) ?? config.connectionProfiles.find((p) => p.isCheap)
}

/**
 * The profiles an existing setup already holds for each part, and every name
 * already taken and the Cheap LLM settings — what `saveStackConfiguration`
 * needs to keep or update them.
 */
export function existingProfilesFrom(config: ExistingConfig): {
  existingProfiles: ExistingProfiles
  takenProfileNames: TakenProfileNames
  cheapLLMSettings?: Partial<CheapLLMSettings>
} {
  const ref = (
    p: Pick<ExistingConfig['imageProfiles'][number], 'id' | 'name' | 'provider' | 'modelName' | 'apiKeyId' | 'baseUrl'> | null
  ): ExistingProfileRef | undefined =>
    p
      ? { id: p.id, name: p.name, provider: p.provider, model: p.modelName, apiKeyId: p.apiKeyId, baseUrl: p.baseUrl }
      : undefined
  const builtin = ref(config.embeddingProfiles.find((p) => p.provider === BUILTIN_PROVIDER) ?? null)

  return {
    existingProfiles: {
      chat: ref(pickProfile(config.connectionProfiles, { lastResort: 'none' })),
      cheap: ref(backgroundProfileOf(config) ?? null),
      embedding: ref(pickProfile(config.embeddingProfiles, { lastResort: 'first' })),
      builtinEmbedding: builtin && {
        ...builtin,
        isDefault: config.embeddingProfiles.some((p) => p.id === builtin.id && p.isDefault),
      },
      image: ref(pickProfile(config.imageProfiles, { lastResort: 'first' })),
    },
    takenProfileNames: {
      connection: config.connectionProfiles.map((p) => p.name),
      embedding: config.embeddingProfiles.map((p) => p.name),
      image: config.imageProfiles.map((p) => p.name),
    },
    cheapLLMSettings: config.chatSettings?.cheapLLMSettings,
  }
}

/** The wizard's key and address for a part, less what its existing row is to keep. */
function connectionFor(
  input: StackSaveInput,
  provider: string,
  row: ExistingProfileRef | undefined,
): ProfileConnection {
  const own = row?.provider === provider ? row : undefined
  // A row that lacks a key it needs is given one, whether or not it is new.
  const keepsKey =
    !!own &&
    !!input.unchangedKeys?.has(provider) &&
    (!!own.apiKeyId || input.requiresApiKey?.(provider) === false)
  return {
    apiKeyId: keepsKey ? undefined : input.apiKeyIds[provider],
    baseUrl: own?.baseUrl && input.unchangedAddresses?.has(provider) ? undefined : input.baseUrls[provider],
  }
}

/** The addresses each provider's embedding and image profiles hold, default or not. */
export function profileAddressesFrom(
  config: Pick<ExistingConfig, 'embeddingProfiles' | 'imageProfiles'>,
): Record<string, string[]> {
  return addressesByProvider([...config.embeddingProfiles, ...config.imageProfiles])
}

/**
 * The same once `saveStackConfiguration` has written `input` over the profiles
 * in `config`: a row given a new address no longer holds its old one (#1085).
 */
export function profileAddressesAfterSave(input: StackSaveInput, config: ExistingConfig): Record<string, string[]> {
  const { embedding, image } = input.existingProfiles
  const written = (
    rows: ReadonlyArray<{ id: string; provider: string; baseUrl?: string | null }>,
    chosen: EmbeddingConfig | ImageConfig | null,
    row: ExistingProfileRef | undefined,
  ) => {
    if (!chosen) return rows
    const { provider } = chosen
    const { baseUrl } = connectionFor(input, provider, row)
    if (!baseUrl) return rows
    const replaced = row?.provider === provider ? row.id : undefined
    return [...rows.filter((r) => r.id !== replaced), { provider, baseUrl }]
  }
  return addressesByProvider([
    ...written(config.embeddingProfiles, input.embeddingConfig, embedding),
    ...written(config.imageProfiles, input.imageConfig, image),
  ])
}

function addressesByProvider(
  rows: ReadonlyArray<{ provider: string; baseUrl?: string | null }>,
): Record<string, string[]> {
  const addresses: Record<string, string[]> = {}
  for (const { provider, baseUrl } of rows) {
    if (baseUrl && !addresses[provider]?.includes(baseUrl)) addresses[provider] = [...(addresses[provider] ?? []), baseUrl]
  }
  return addresses
}

/** Write the stack. Throws on the first write the server refuses. */
export async function saveStackConfiguration(input: StackSaveInput): Promise<void> {
  const { chatConfig, cheapConfig, embeddingConfig, imageConfig } = input
  const autoName = (d: DesiredProfile) => `${input.providerDisplayName(d.provider)} - ${d.model}`
  const cheapAutoName = (d: DesiredProfile) => `Cheap - ${autoName(d)}`
  const existing = input.existingProfiles ?? {}
  const taken = input.takenProfileNames ?? { connection: [], embedding: [], image: [] }
  // Names created during this save are taken too, for the parts after them
  const takenConnection = [...taken.connection]

  // 1. Main (default) connection profile
  const chatConnection = connectionFor(input, chatConfig.provider, existing.chat)
  const chatPlan = planProfileWrite(existing.chat, chatConfig, autoName, takenConnection, chatConnection)
  const chatWrite = {
    provider: chatConfig.provider,
    ...chatConnection,
    modelName: chatConfig.model,
    isDefault: true,
  }
  if (chatPlan.kind === 'create') {
    await createConnectionProfile({ ...chatWrite, name: chatPlan.name })
    takenConnection.push(chatPlan.name)
  } else if (chatPlan.kind === 'update') {
    await updateConnectionProfile(chatPlan.id, { ...chatWrite, name: chatPlan.name })
    takenConnection.push(chatPlan.name)
  }

  // 2. If the background model is manual, its own connection profile
  let cheapProfileId: string | undefined
  if (cheapConfig.strategy === 'USER_DEFINED' && cheapConfig.provider && cheapConfig.model) {
    const cheapDesired = { provider: cheapConfig.provider, model: cheapConfig.model }
    // One profile may be the default and the background one. The default has
    // been written by now, so the row is the chat's: background work shares it
    // only on the same model, and otherwise gets a profile of its own.
    const isChatsOwn = !!existing.cheap && existing.cheap.id === existing.chat?.id && chatPlan.kind !== 'create'
    const shares = isChatsOwn && cheapDesired.provider === chatConfig.provider && cheapDesired.model === chatConfig.model
    const cheapRow = isChatsOwn ? undefined : existing.cheap
    const cheapConnection = connectionFor(input, cheapConfig.provider, cheapRow)
    const cheapPlan: ProfileWritePlan =
      shares && existing.cheap
        ? { kind: 'keep', id: existing.cheap.id }
        : planProfileWrite(cheapRow, cheapDesired, cheapAutoName, takenConnection, cheapConnection)
    const cheapWrite = {
      provider: cheapConfig.provider,
      ...cheapConnection,
      modelName: cheapConfig.model,
      isCheap: true,
    }
    if (cheapPlan.kind === 'create') {
      cheapProfileId = (await createConnectionProfile({ ...cheapWrite, name: cheapPlan.name })).id
    } else {
      if (cheapPlan.kind === 'update') {
        await updateConnectionProfile(cheapPlan.id, { ...cheapWrite, name: cheapPlan.name })
      }
      cheapProfileId = cheapPlan.id
    }
  }

  // 3. Embedding profile, if configured. Creating a default one starts the
  //    embedding jobs on the server.
  if (embeddingConfig?.provider === BUILTIN_PROVIDER) {
    await saveBuiltinEmbedding(existing.builtinEmbedding, embeddingConfig.model, taken.embedding)
  } else if (embeddingConfig) {
    const emb = embeddingConfig
    const embDesired = { provider: emb.provider, model: emb.model }
    const embConnection = connectionFor(input, emb.provider, existing.embedding)
    const embPlan = planProfileWrite(existing.embedding, embDesired, autoName, taken.embedding, embConnection)
    const embWrite = {
      provider: emb.provider,
      ...embConnection,
      modelName: emb.model,
      dimensions: emb.dimensions,
      isDefault: true,
    }
    if (embPlan.kind === 'create') {
      await createEmbeddingProfile({ ...embWrite, name: embPlan.name })
    } else if (embPlan.kind === 'update') {
      // The size goes with the model; a new key alone must not re-embed everything.
      const dimensions = existing.embedding?.model === emb.model ? undefined : (emb.dimensions ?? null)
      await updateEmbeddingProfile(embPlan.id, { ...embWrite, dimensions, name: embPlan.name })
    }
  }

  // 4. Image profile, if configured
  if (imageConfig) {
    const img = imageConfig
    const imgDesired = { provider: img.provider, model: img.model }
    const imgConnection = connectionFor(input, img.provider, existing.image)
    const imgPlan = planProfileWrite(existing.image, imgDesired, autoName, taken.image, imgConnection)
    const imgWrite = {
      provider: img.provider,
      ...imgConnection,
      modelName: img.model,
      isDefault: true,
    }
    if (imgPlan.kind === 'create') {
      await createImageProfile({ ...imgWrite, name: imgPlan.name })
    } else if (imgPlan.kind === 'update') {
      await updateImageProfile(imgPlan.id, { ...imgWrite, name: imgPlan.name })
    }
  }

  // 5. The cheap LLM strategy, when the choice changed or its profile did
  const settings = input.cheapLLMSettings
  if (input.backgroundUnchanged && (!cheapProfileId || cheapProfileId === existing.cheap?.id)) return
  // A global default outranks the strategy, so left in place it would undo a new choice.
  const outranked =
    !!settings?.defaultCheapProfileId &&
    (!input.backgroundUnchanged || settings.defaultCheapProfileId === existing.cheap?.id)
  await updateChatSettings({
    strategy: cheapConfig.strategy,
    ...(cheapProfileId ? { userDefinedProfileId: cheapProfileId } : {}),
    ...(outranked ? { defaultCheapProfileId: null } : {}),
  })
}

/**
 * Make the Built-in (TF-IDF) embedder the default. Every instance is given one
 * at first run, so it is normally only marked default (the server then refits
 * its vocabulary and re-embeds); one that was deleted is made again.
 */
async function saveBuiltinEmbedding(
  existing: ExistingProfiles['builtinEmbedding'],
  model: string,
  takenNames: readonly string[],
): Promise<void> {
  if (existing?.isDefault) return
  if (existing) {
    await updateEmbeddingProfile(existing.id, { name: existing.name, modelName: existing.model, isDefault: true })
    return
  }
  const { id } = await createEmbeddingProfile({
    name: uniqueName(BUILTIN_EMBEDDING_NAME, takenNames),
    provider: BUILTIN_PROVIDER,
    modelName: model,
    isDefault: true,
  })
  await startBuiltinEmbeddingJobs(id)
}
