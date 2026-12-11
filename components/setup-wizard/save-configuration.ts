/**
 * Writing a chosen AI stack to the instance: the default chat profile, a
 * Manual background profile, the embedding and image profiles, and the cheap
 * LLM strategy.
 *
 * The provider wizard's Save and Quick Setup's Finish both write here, so a
 * profile is named, kept, updated or created the same way whichever path made
 * the choice. Each part goes through `planProfileWrite`: a run over an existing
 * setup never re-creates what is already there under a taken name (#268).
 *
 * @module components/setup-wizard/save-configuration
 */

import type {
  ChatConfig,
  CheapConfig,
  EmbeddingConfig,
  ImageConfig,
  WizardState,
} from './useProviderWizardState'
import {
  createConnectionProfile,
  createEmbeddingProfile,
  createImageProfile,
  updateChatSettings,
  updateConnectionProfile,
  updateEmbeddingProfile,
  updateImageProfile,
  type loadExistingConfig,
} from './wizard-api'
import { planProfileWrite, type DesiredProfile, type ExistingProfileRef } from './profile-plan'
import { pickProfile } from '@/lib/profiles/pick'

export interface StackSaveInput {
  /** A provider's display name, for the profile names. */
  providerDisplayName: (providerId: string) => string
  /** The stored key each provider's profiles use; absent for a keyless provider. */
  apiKeyIds: Record<string, string | undefined>
  baseUrls: Record<string, string>
  chatConfig: ChatConfig
  cheapConfig: CheapConfig
  embeddingConfig: EmbeddingConfig | null
  imageConfig: ImageConfig | null
  existingProfiles: WizardState['existingProfiles']
  takenProfileNames: WizardState['takenProfileNames']
}

type ExistingConfig = Awaited<ReturnType<typeof loadExistingConfig>>

/**
 * The profiles an existing setup already holds for each part, and every name
 * already taken — what `saveStackConfiguration` needs to keep or update them.
 */
export function existingProfilesFrom(config: ExistingConfig): {
  existingProfiles: WizardState['existingProfiles']
  takenProfileNames: WizardState['takenProfileNames']
} {
  const ref = (
    p: { id: string; name: string; provider: string; modelName: string } | null
  ): ExistingProfileRef | undefined =>
    p ? { id: p.id, name: p.name, provider: p.provider, model: p.modelName } : undefined

  return {
    existingProfiles: {
      chat: ref(pickProfile(config.connectionProfiles, { lastResort: 'none' })),
      cheap: ref(config.connectionProfiles.find((p) => p.isCheap) ?? null),
      embedding: ref(pickProfile(config.embeddingProfiles, { lastResort: 'first' })),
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
  // Names created during this save are taken too, for the parts after them
  const takenConnection = [...taken.connection]

  // 1. Main (default) connection profile
  const chatPlan = planProfileWrite(existing.chat, chatConfig, autoName, takenConnection)
  const chatWrite = {
    provider: chatConfig.provider,
    apiKeyId: apiKeyIds[chatConfig.provider],
    baseUrl: baseUrls[chatConfig.provider],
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
    const cheapPlan = planProfileWrite(existing.cheap, cheapDesired, cheapAutoName, takenConnection)
    const cheapWrite = {
      provider: cheapConfig.provider,
      apiKeyId: apiKeyIds[cheapConfig.provider],
      baseUrl: baseUrls[cheapConfig.provider],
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
  if (embeddingConfig) {
    const emb = embeddingConfig
    const embPlan = planProfileWrite(existing.embedding, { provider: emb.provider, model: emb.model }, autoName, taken.embedding)
    const embWrite = {
      provider: emb.provider,
      apiKeyId: apiKeyIds[emb.provider],
      baseUrl: baseUrls[emb.provider],
      modelName: emb.model,
      dimensions: emb.dimensions,
      isDefault: true,
    }
    if (embPlan.kind === 'create') {
      await createEmbeddingProfile({ ...embWrite, name: embPlan.name })
    } else if (embPlan.kind === 'update') {
      await updateEmbeddingProfile(embPlan.id, { ...embWrite, name: embPlan.name })
    }
  }

  // 4. Image profile, if configured
  if (imageConfig) {
    const img = imageConfig
    const imgPlan = planProfileWrite(existing.image, { provider: img.provider, model: img.model }, autoName, taken.image)
    const imgWrite = {
      provider: img.provider,
      apiKeyId: apiKeyIds[img.provider],
      baseUrl: baseUrls[img.provider],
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
