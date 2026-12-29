/**
 * Chat Settings Management Routes (v1)
 *
 * GET /api/v1/settings/chat - Get chat settings for current user
 * PUT /api/v1/settings/chat - Update chat settings for current user
 */

import { isValidTimeZone } from '@/lib/memory/time/calendar'
import { createContextHandler, type RequestContext } from '@/lib/api/middleware'
import { z } from 'zod'
import { successResponse, serverError, badRequest } from '@/lib/api/responses'
import { logger } from '@/lib/logger'
import { layPatchOver, nestedPatchSchemaOf, type NestedPatch } from '@/lib/schemas/patch-schema'
import {
  InstanceSettingsSchema,
  getInstanceSettings,
  updateInstanceSettings,
  type InstanceSettings,
  type InstanceSettingsPatch,
} from '@/lib/instance-settings'
import { toError } from '@/lib/error-utils'

/**
 * The keys a PUT may no longer carry: `dangerousContentSettings`,
 * `uncensoredImageDescriptionProfileId` and `cheapLLMSettings.imagePromptProfileId`
 * all moved into `conciergeSettings`.
 */
function findRetiredConciergeKeys(body: unknown): string[] {
  if (!body || typeof body !== 'object') return []
  const b = body as Record<string, unknown>
  const retired: string[] = []
  if (typeof b.dangerousContentSettings !== 'undefined') retired.push('dangerousContentSettings')
  if (typeof b.uncensoredImageDescriptionProfileId !== 'undefined') retired.push('uncensoredImageDescriptionProfileId')
  const cheap = b.cheapLLMSettings
  if (cheap && typeof cheap === 'object' && typeof (cheap as Record<string, unknown>).imagePromptProfileId !== 'undefined') {
    retired.push('cheapLLMSettings.imagePromptProfileId')
  }
  return retired
}

/**
 * The write-side shape of a PUT: every operator-settable field of
 * `InstanceSettingsSchema`, each optional and none defaulted, inside nested
 * objects too (`nestedPatchSchemaOf`, bug 244), and **strict** — an unknown key is a 400 rather than silently dropped:
 * a field the client thinks it saved but the route never wrote (Core whisper's
 * toggles, for one) reads back unchanged and looks like a UI that won't take
 * the click.
 *
 * A client sends the fields it changed and {@link updateChatSettings} lays them
 * over what is stored, so an omitted nested field keeps its value; a whole
 * object is accepted too, and an unknown nested key is dropped. A list or a map
 * (`tagStyles`) is one value and is replaced whole. `defaultTimestampConfig` is
 * not writable here. `timezone` is the instance default time zone: an IANA name this
 * runtime accepts, or `null` to clear it.
 */
export const ChatSettingsPutSchema = nestedPatchSchemaOf(
  InstanceSettingsSchema.omit({
    defaultTimestampConfig: true,
  }).extend({
    timezone: z
      .string()
      .refine(isValidTimeZone, { error: 'Not a recognised IANA time zone' })
      .nullable(),
    // The entity column is a free string for old rows; a write names one of
    // the two styles the Salon draws.
    avatarDisplayStyle: z.enum(['CIRCULAR', 'RECTANGULAR']),
  }),
).strict()

export type ChatSettingsPut = z.infer<typeof ChatSettingsPutSchema>

/**
 * Write a validated patch, laid over the settings as they stand inside the
 * write: a change made from an old copy, or beside another window's, touches
 * only the fields it names. The only check the schema cannot make is that a
 * named roleplay template exists.
 */
async function updateChatSettings(repos: RequestContext['repos'], patch: ChatSettingsPut) {
  if (patch.defaultRoleplayTemplateId) {
    const template = await repos.roleplayTemplates.findById(patch.defaultRoleplayTemplateId)
    if (!template) {
      logger.warn('[Settings v1] Rejected an unknown default roleplay template', {
        templateId: patch.defaultRoleplayTemplateId,
      })
      return badRequest('Invalid roleplay template ID')
    }
  }

  const keys = Object.keys(patch) as Array<keyof ChatSettingsPut>
  logger.debug('[Settings v1] Updating chat settings', { keys })
  if (patch.conciergeSettings) {
    // What was sent: a field that is absent here is left as it is stored.
    logger.debug('[Settings v1] Updating Concierge settings', {
      fields: Object.keys(patch.conciergeSettings),
      enabled: patch.conciergeSettings.enabled,
      preScreen: patch.conciergeSettings.preScreen?.enabled,
      summaryClassification: patch.conciergeSettings.preScreen?.summaryClassification,
    })
  }

  const updated = await updateInstanceSettings((current) => {
    const next = layPatchOver(InstanceSettingsSchema, current, patch as NestedPatch<InstanceSettings>)
    return Object.fromEntries(keys.map((key) => [key, next[key]])) as InstanceSettingsPatch
  })
  return successResponse(updated)
}

/**
 * GET /api/v1/settings/chat
 * The instance's chat settings: every field, with the defaults where nothing
 * has been saved yet (answered, not written; a read never writes). The row's
 * identity fields (`id`, `userId`, timestamps) are not part of the answer.
 */
export const GET = createContextHandler(async (req: Request) => {
  try {
    const chatSettings = await getInstanceSettings()
    logger.debug('[Settings v1] Answering chat settings')
    return successResponse(chatSettings)
  } catch (error) {
    logger.error('[Settings v1] Error fetching chat settings', toError(error))
    return serverError('Failed to fetch chat settings')
  }
})

/**
 * PUT /api/v1/settings/chat
 * Update chat settings for the authenticated user
 */
export const PUT = createContextHandler(async (req: Request, { repos }: RequestContext) => {
  const body = await req.json()

  // Settings the Concierge's own object replaced (phase 4). A stale client
  // must fail loudly rather than write a column nothing reads any more.
  const retired = findRetiredConciergeKeys(body)
  if (retired.length > 0) {
    logger.warn('[Settings v1] Rejected a PUT carrying retired Concierge settings', { retired })
    return badRequest(
      `Invalid settings: ${retired.join(', ')} ${retired.length === 1 ? 'was' : 'were'} replaced by conciergeSettings`,
    )
  }

  // A malformed body throws a ZodError, which the middleware answers with a
  // 400 and the issues (#166). Anything else is a real 500.
  const patch = ChatSettingsPutSchema.parse(body)
  return updateChatSettings(repos, patch)
})
