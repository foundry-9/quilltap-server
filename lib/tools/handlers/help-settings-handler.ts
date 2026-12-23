/**
 * Help Settings Tool Handler
 *
 * Reads Quilltap instance settings for LLM characters to understand
 * and assist with user configuration.
 *
 * SECURITY: API keys, passphrases, and secrets are NEVER included in output.
 * Uses explicit allowlists of safe fields rather than blocklists.
 */

import { logger } from '@/lib/logger'
import { getRepositories } from '@/lib/repositories/factory'
import {
  HelpSettingsToolInput,
  HelpSettingsToolOutput,
  HelpSettingsCategory,
  validateHelpSettingsInput,
} from '../help-settings-tool'
import { readConciergeSettings } from '@/lib/concierge/resolver'
import { getInstanceSettings } from '@/lib/instance-settings'
import { toError } from '@/lib/error-utils'
import { publicErrorMessage } from '@/lib/public-error-text'

const logger_ = logger.child({ module: 'help-settings-handler' })

/**
 * Context required for help settings execution
 */

/** The legacy tag-style map with each style's SVG glyph left out. */
function withoutGlyphSvgs(styles: Record<string, Record<string, unknown>>): Record<string, Record<string, unknown>> {
  return Object.fromEntries(
    Object.entries(styles).map(([tagId, style]) => {
      const { svg: _svg, ...rest } = style;
      return [tagId, rest];
    }),
  );
}

export interface HelpSettingsToolContext {
  /** User ID for scoping queries */
  userId: string
}

/**
 * Error thrown during help settings execution
 */
export class HelpSettingsError extends Error {
  constructor(
    message: string,
    public code: 'VALIDATION_ERROR' | 'DATABASE_ERROR' | 'UNKNOWN_CATEGORY'
  ) {
    super(message)
    this.name = 'HelpSettingsError'
  }
}

/**
 * SECURITY: Allowlisted fields for connection profiles.
 * API keys, tokens, and secrets are NEVER included.
 */
function sanitizeConnectionProfile(profile: Record<string, unknown>): Record<string, unknown> {
  return {
    id: profile.id,
    name: profile.name,
    provider: profile.provider,
    modelName: profile.modelName,
    baseUrl: profile.baseUrl || null,
    allowToolUse: profile.allowToolUse ?? true,
    pseudoToolMode: profile.pseudoToolMode ?? 'auto',
    allowWebSearch: profile.allowWebSearch ?? false,
    useNativeWebSearch: profile.useNativeWebSearch ?? false,
    isDefault: profile.isDefault ?? false,
    sortIndex: profile.sortIndex ?? 0,
  }
}

/**
 * SECURITY: Allowlisted fields for embedding profiles.
 */
function sanitizeEmbeddingProfile(profile: Record<string, unknown>): Record<string, unknown> {
  return {
    id: profile.id,
    name: profile.name,
    provider: profile.provider,
    modelName: profile.modelName,
    dimensions: profile.dimensions,
    isDefault: profile.isDefault ?? false,
  }
}

/**
 * SECURITY: Allowlisted fields for image profiles.
 */
function sanitizeImageProfile(profile: Record<string, unknown>): Record<string, unknown> {
  return {
    id: profile.id,
    name: profile.name,
    provider: profile.provider,
    modelName: profile.modelName,
    isDefault: profile.isDefault ?? false,
  }
}

/**
 * Fetch settings for a specific category
 */
async function fetchCategorySettings(
  category: HelpSettingsCategory
): Promise<Record<string, unknown>> {
  const repos = getRepositories()

  switch (category) {
    case 'chat': {
      const settings = await getInstanceSettings()

      return {
        tokenDisplaySettings: settings.tokenDisplaySettings,
        contextCompressionSettings: settings.contextCompressionSettings,
        memoryCascadePreferences: settings.memoryCascadePreferences,
        defaultTimestampConfig: settings.defaultTimestampConfig,
        agentModeSettings: settings.agentModeSettings,
        autoDetectRng: settings.autoDetectRng,
        customTools: settings.customTools,
        customToolTriggers: settings.customToolTriggers,
        customToolIntervention: settings.customToolIntervention,
        llmLoggingSettings: settings.llmLoggingSettings,
        avatarDisplayMode: settings.avatarDisplayMode,
        avatarDisplayStyle: settings.avatarDisplayStyle,
        timezone: settings.timezone,
      }
    }

    case 'concierge': {
      const settings = await getInstanceSettings()

      return {
        conciergeSettings: readConciergeSettings(settings),
      }
    }

    case 'connections': {
      const profiles = await repos.connections.findAll()
      return {
        count: profiles.length,
        profiles: profiles.map(p => sanitizeConnectionProfile(p as unknown as Record<string, unknown>)),
      }
    }

    case 'embeddings': {
      const profiles = await repos.embeddingProfiles.findAll()
      return {
        count: profiles.length,
        profiles: profiles.map(p => sanitizeEmbeddingProfile(p as unknown as Record<string, unknown>)),
      }
    }

    case 'images': {
      const profiles = await repos.imageProfiles.findAll()
      const settings = await getInstanceSettings()
      return {
        count: profiles.length,
        profiles: profiles.map(p => sanitizeImageProfile(p as unknown as Record<string, unknown>)),
        storyBackgroundsSettings: settings?.storyBackgroundsSettings || null,
        wardrobeImageSettings: settings?.wardrobeImageSettings || null,
      }
    }

    case 'appearance': {
      const settings = await getInstanceSettings()
      return {
        themePreference: settings?.themePreference || null,
        avatarDisplayMode: settings?.avatarDisplayMode || null,
        avatarDisplayStyle: settings?.avatarDisplayStyle || null,
        // A tag style's SVG glyph never reaches a model; its emoji is what stands for it in text.
        tagStyles: settings?.tagStyles ? withoutGlyphSvgs(settings.tagStyles) : null,
        dynamicBackgrounds: settings?.dynamicBackgrounds || null,
      }
    }

    case 'templates': {
      const templates = await repos.roleplayTemplates.findUserCreated()
      const settings = await getInstanceSettings()
      return {
        count: templates.length,
        templates: templates.map(t => ({
          id: (t as unknown as Record<string, unknown>).id,
          name: (t as unknown as Record<string, unknown>).name,
          description: (t as unknown as Record<string, unknown>).description,
          isDefault: (t as unknown as Record<string, unknown>).isDefault,
        })),
        defaultRoleplayTemplateId: settings?.defaultRoleplayTemplateId || null,
      }
    }

    case 'system': {
      const settings = await getInstanceSettings()
      return {
        llmLoggingSettings: settings?.llmLoggingSettings || null,
        timezone: settings?.timezone || null,
      }
    }

    case 'overview': {
      const [connections, embeddings, images, templates, settings] = await Promise.all([
        repos.connections.findAll(),
        repos.embeddingProfiles.findAll(),
        repos.imageProfiles.findAll(),
        repos.roleplayTemplates.findUserCreated(),
        getInstanceSettings(),
      ])

      return {
        connectionProfiles: {
          count: connections.length,
          providers: [...new Set(connections.map(c => (c as unknown as Record<string, unknown>).provider))],
        },
        embeddingProfiles: {
          count: embeddings.length,
          providers: [...new Set(embeddings.map(e => (e as unknown as Record<string, unknown>).provider))],
        },
        imageProfiles: {
          count: images.length,
          providers: [...new Set(images.map(i => (i as unknown as Record<string, unknown>).provider))],
        },
        roleplayTemplates: {
          count: templates.length,
        },
        theme: settings?.themePreference || 'default',
        agentMode: settings?.agentModeSettings || null,
        contextCompression: settings?.contextCompressionSettings || null,
        conciergeOnDuty: readConciergeSettings(settings).enabled,
      }
    }

    default:
      throw new HelpSettingsError(`Unknown category: ${category}`, 'UNKNOWN_CATEGORY')
  }
}

/**
 * Execute a help settings tool call
 */
export async function executeHelpSettingsTool(
  input: unknown,
  context: HelpSettingsToolContext
): Promise<HelpSettingsToolOutput> {
  try {
    const parsed = validateHelpSettingsInput(input)
    if (!parsed) {
      logger_.warn('Help settings validation failed', {
        userId: context.userId,
        input,
      })
      return {
        success: false,
        category: 'overview',
        error: 'Invalid input: category is required and must be one of: overview, chat, concierge, connections, embeddings, images, appearance, templates, system',
      }
    }

    const { category } = parsed

    const data = await fetchCategorySettings(category)

    return {
      success: true,
      category,
      data,
    }
  } catch (error) {
    logger_.error('Help settings tool execution failed', {
      userId: context.userId,
    }, toError(error))

    return {
      success: false,
      category: typeof input === 'object' && input !== null && 'category' in input
        ? String((input as Record<string, unknown>).category) as HelpSettingsCategory
        : 'overview',
      error: publicErrorMessage(error, 'Unknown error during settings lookup'),
    }
  }
}

/**
 * Format help settings results for inclusion in conversation context
 */
export function formatHelpSettingsResults(output: HelpSettingsToolOutput): string {
  if (!output.success || !output.data) {
    return output.error || 'Failed to read settings.'
  }

  const category = output.category
  const data = output.data

  const header = `Settings: ${category.charAt(0).toUpperCase() + category.slice(1)}`
  const body = JSON.stringify(data, null, 2)

  return `${header}\n\n${body}`
}
