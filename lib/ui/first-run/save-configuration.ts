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
import { planProfileWrite, uniqueName, type DesiredProfile, type ExistingProfileRef, type ProfileConnection } from './profile-plan'
import { pickProfile } from '@/lib/profiles/pick'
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
}

/** What first run calls the Built-in embedder it makes. */
const BUILTIN_EMBEDDING_NAME = 'Built-in TF-IDF'

type ExistingConfig = Awaited<ReturnType<typeof loadExistingConfig>>

/**
 * The profiles an existing setup already holds for each part, and every name
 * already taken — what `saveStackConfiguration` needs to keep or update them.
 */
export function existingProfilesFrom(config: ExistingConfig): {
  existingProfiles: ExistingProfiles
  takenProfileNames: TakenProfileNames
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
      cheap: ref(config.connectionProfiles.find((p) => p.isCheap) ?? null),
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
  }
}

/** Write the stack. Throws on the first write the server refuses. */
export async function saveStackConfiguration(input: StackSaveInput): Promise<void> {
  const { chatConfig, cheapConfig, embeddingConfig, imageConfig, apiKeyIds, baseUrls } = input
  const autoName = (d: DesiredProfile) => `${input.providerDisplayName(d.provider)} - ${d.model}`
  const cheapAutoName = (d: DesiredProfile) => `Cheap - ${autoName(d)}`
  const existing = input.existingProfiles ?? {}
  const taken = input.takenProfileNames ?? { connection: [], embedding: [], image: [] }
  /** The wizard's key and address for a part, less what its existing row is to keep. */
  const connectionFor = (provider: string, row: ExistingProfileRef | undefined): ProfileConnection => {
    const own = row?.provider === provider ? row : undefined
    // A row that lacks a key it needs is given one, whether or not it is new.
    const keepsKey =
      !!own &&
      !!input.unchangedKeys?.has(provider) &&
      (!!own.apiKeyId || input.requiresApiKey?.(provider) === false)
    return {
      apiKeyId: keepsKey ? undefined : apiKeyIds[provider],
      baseUrl: own?.baseUrl && input.unchangedAddresses?.has(provider) ? undefined : baseUrls[provider],
    }
  }
  // Names created during this save are taken too, for the parts after them
  const takenConnection = [...taken.connection]

  // 1. Main (default) connection profile
  const chatConnection = connectionFor(chatConfig.provider, existing.chat)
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
    const cheapConnection = connectionFor(cheapConfig.provider, existing.cheap)
    const cheapPlan = planProfileWrite(existing.cheap, cheapDesired, cheapAutoName, takenConnection, cheapConnection)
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
    const embConnection = connectionFor(emb.provider, existing.embedding)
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
    const imgConnection = connectionFor(img.provider, existing.image)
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

  // 5. The cheap LLM strategy
  await updateChatSettings({
    strategy: cheapConfig.strategy,
    userDefinedProfileId: cheapProfileId,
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
