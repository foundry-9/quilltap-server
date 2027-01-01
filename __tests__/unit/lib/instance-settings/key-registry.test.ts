/**
 * The instance-settings key registry (`lib/instance-settings/keys.ts`,
 * refactor 4.17 spec 6 §5.1): every key declared once, every flat setting in
 * exactly one key, and a fresh instance's values exactly what a fresh
 * `chat_settings` row held before the registry existed.
 */

import {
  INSTANCE_SETTING_KEYS,
  InstanceSettingsSchema,
  PREFERENCE_GROUP_FIELDS,
  PREFERENCE_GROUP_KEYS,
  PREFERENCE_KEYS,
  PREFERENCE_KEY_OF_FIELD,
  PREFERENCE_VALUE_KEYS,
  SETTING_KEYS,
  STATE_KEYS,
  classOfInstanceSettingKey,
  defaultInstanceSettings,
} from '@/lib/instance-settings/keys'
import { LegacyChatSettingsRowSchema } from '@/lib/instance-settings/legacy-row'

/**
 * What `defaultChatSettings(userId)` in `chat-settings.repository.ts` returned
 * before the registry (4.17.0-dev, 2026-12-09), less `userId`: a fresh
 * instance's chat settings. Copied as literals so the registry cannot agree
 * with itself by construction. Since 5.1 a regenerate asks about memories, and a
 * saved choice carries its mark.
 */
const TODAYS_DEFAULT_CHAT_SETTINGS = {
  avatarDisplayMode: 'ALWAYS',
  avatarDisplayStyle: 'CIRCULAR',
  tagStyles: {},
  cheapLLMSettings: { strategy: 'PROVIDER_CHEAPEST', fallbackToLocal: true, allowCheapFallback: false },
  themePreference: { activeThemeId: null, colorMode: 'system' },
  dynamicBackgrounds: { enabled: false, allowUncensored: false, refreshMinutes: 3 },
  defaultTimestampConfig: { mode: 'NONE', format: 'FRIENDLY', useFictionalTime: false, autoPrepend: true, intervalMinutes: 15 },
  memoryCascadePreferences: {
    onMessageDelete: 'ASK_EVERY_TIME', onSwipeRegenerate: 'ASK_EVERY_TIME', onMessageDeleteCoversTurn: false, onSwipeRegenerateCoversTurn: false,
  },
  autonomousRoomSettings: {
    dailyTokenBudget: null,
    defaultFreshnessWindowMs: 12 * 60 * 60 * 1000,
    visibilityDefault: 'owner_only',
    destructiveToolPolicy: 'opt_in_per_room',
  },
  tokenDisplaySettings: { showPerMessageTokens: false, showPerMessageCost: false, showChatTotals: false },
  contextCompressionSettings: {
    enabled: true,
    windowSize: 5,
    compressionTargetTokens: 800,
    systemPromptTargetTokens: 1500,
    projectContextReinjectInterval: 5,
  },
  llmLoggingSettings: { enabled: true, retentionDays: 30 },
  autoDetectRng: true,
  customTools: true,
  customToolTriggers: false,
  customToolIntervention: true,
  compositionModeDefault: false,
  composerSpellcheck: true,
  composerEmoji: true,
  composerUnicode: true,
  composerSlashCommands: true,
  composerDocReferences: true,
  impersonationVoiceMode: 'off',
  textReplacementsEnabled: true,
  autoScrollOnResponseComplete: false,
  agentModeSettings: { maxTurns: 10, defaultEnabled: false },
  storyBackgroundsSettings: { enabled: false, defaultImageProfileId: null },
  wardrobeImageSettings: { imageProfileId: null, generateFromTools: false },
  conciergeSettings: {
    enabled: true,
    uncensoredTextProfileId: null,
    uncensoredImageProfileId: null,
    uncensoredVisionProfileId: null,
    imagePromptProfileId: null,
    autoSwitchAfterRefusals: 2,
    newChatsStartAs: 'moderated',
    display: { mode: 'SHOW', showWarningBadges: true },
    preScreen: {
      enabled: false,
      threshold: 0.7,
      scanTextChat: true,
      scanImagePrompts: true,
      scanImageGeneration: false,
      customClassificationPrompt: null,
      summaryClassification: false,
    },
  },
  autoLockSettings: { enabled: false, idleMinutes: 15 },
  coreWhisper: { enabled: true, interval: 12, silenceThreshold: 3, packetTokenBudget: 4096, fireOnContextTransition: true },
  thinkingDisplay: { defaultVisible: true, defaultCollapsed: true },
  answerConfirmationSettings: { enabled: false },
  smartTypographySettings: { displayQuotes: false, dashes: true, ellipsis: true, punctuationWarnings: true },
  defaultRoleplayTemplateId: null,
}

/** The row fields that are not settings. */
const IDENTITY_FIELDS = ['id', 'userId', 'createdAt', 'updatedAt']

describe('the key registry', () => {
  it('declares every named key, and only those, under its class', () => {
    const declared = Object.keys(INSTANCE_SETTING_KEYS).sort()
    expect(declared).toEqual([...PREFERENCE_KEYS, ...SETTING_KEYS, ...STATE_KEYS].sort())
    for (const key of PREFERENCE_KEYS) expect(INSTANCE_SETTING_KEYS[key].class).toBe('preference')
    for (const key of SETTING_KEYS) expect(INSTANCE_SETTING_KEYS[key].class).toBe('setting')
    for (const key of STATE_KEYS) expect(INSTANCE_SETTING_KEYS[key].class).toBe('state')
  })

  it('folds the row into 25 preference keys, none of them already a setting or state key', () => {
    expect(PREFERENCE_KEYS).toHaveLength(25)
    const others = new Set<string>([...SETTING_KEYS, ...STATE_KEYS])
    expect(PREFERENCE_KEYS.filter((key) => others.has(key))).toEqual([])
  })

  it('treats a key it does not name as state', () => {
    expect(classOfInstanceSettingKey('memoryExtractionConcurrency')).toBe('state')
    expect(classOfInstanceSettingKey('timezone')).toBe('preference')
    expect(classOfInstanceSettingKey('characterLog')).toBe('setting')
    expect(classOfInstanceSettingKey('generalMountPointId')).toBe('state')
  })

  it('gives every default a value its own schema accepts', () => {
    for (const [key, entry] of Object.entries(INSTANCE_SETTING_KEYS)) {
      if (entry.class === 'state') continue
      const parsed = entry.schema.safeParse(entry.default)
      expect({ key, ok: parsed.success }).toEqual({ key, ok: true })
    }
  })

  it('names id fields only at paths the key value can hold', () => {
    for (const [key, entry] of Object.entries(INSTANCE_SETTING_KEYS)) {
      for (const field of entry.idFields ?? []) {
        if (field.path === '') continue
        const shape = objectShape(entry.schema) ?? {}
        expect({ key, path: field.path, present: field.path in shape }).toEqual({ key, path: field.path, present: true })
      }
    }
  })
})

/** The fields of an object schema, through any default / optional / nullable wrapper. */
function objectShape(schema: unknown): Record<string, unknown> | null {
  let current = schema as { shape?: Record<string, unknown>; unwrap?: () => unknown } | undefined
  for (let depth = 0; current && depth < 5; depth++) {
    if (current.shape) return current.shape
    if (typeof current.unwrap !== 'function') return null
    current = current.unwrap() as typeof current
  }
  return null
}

describe('InstanceSettingsSchema', () => {
  it('has exactly the fields of the retired chat_settings row without its identity fields', () => {
    const rowFields = Object.keys(LegacyChatSettingsRowSchema.shape).filter((field) => !IDENTITY_FIELDS.includes(field))
    expect(Object.keys(InstanceSettingsSchema.shape).sort()).toEqual(rowFields.sort())
    expect(rowFields).toHaveLength(37)
  })

  it('maps every field to exactly one key', () => {
    const owners = new Map<string, string[]>()
    for (const key of PREFERENCE_VALUE_KEYS) owners.set(key, [...(owners.get(key) ?? []), key])
    for (const group of PREFERENCE_GROUP_KEYS) {
      for (const field of PREFERENCE_GROUP_FIELDS[group]) owners.set(field, [...(owners.get(field) ?? []), group])
    }
    for (const field of Object.keys(InstanceSettingsSchema.shape)) {
      expect({ field, keys: owners.get(field) }).toEqual({ field, keys: [PREFERENCE_KEY_OF_FIELD[field as never]] })
    }
    expect([...owners.keys()].sort()).toEqual(Object.keys(InstanceSettingsSchema.shape).sort())
  })

  it('gives the retired row each field schema of its own, so defaults agree field by field', () => {
    for (const field of Object.keys(InstanceSettingsSchema.shape)) {
      const own = (InstanceSettingsSchema.shape as Record<string, unknown>)[field]
      const row = (LegacyChatSettingsRowSchema.shape as Record<string, unknown>)[field]
      expect({ field, same: own === row }).toEqual({ field, same: true })
    }
  })
})

describe('a stored token display value from before 5.0.1', () => {
  it('still parses, and loses the retired showSystemEvents switch', () => {
    const stored = { showPerMessageTokens: true, showPerMessageCost: false, showChatTotals: true, showSystemEvents: true }
    const parsed = InstanceSettingsSchema.shape.tokenDisplaySettings.parse(stored)
    expect(parsed).toEqual({ showPerMessageTokens: true, showPerMessageCost: false, showChatTotals: true })
  })
})

describe('defaultInstanceSettings', () => {
  it("equals a fresh row's settings before the registry", () => {
    const defaults = defaultInstanceSettings() as Record<string, unknown>
    for (const [field, value] of Object.entries(TODAYS_DEFAULT_CHAT_SETTINGS)) {
      expect({ field, value: defaults[field] }).toEqual({ field, value })
    }
    // The two fields a fresh row left unset read as null, which their schemas accept.
    const extra = Object.keys(defaults).filter((field) => !(field in TODAYS_DEFAULT_CHAT_SETTINGS)).sort()
    expect(extra).toEqual(['imageDescriptionProfileId', 'timezone'])
    expect(defaults.imageDescriptionProfileId).toBeNull()
    expect(defaults.timezone).toBeNull()
  })

  it('parses as InstanceSettings unchanged', () => {
    const defaults = defaultInstanceSettings()
    expect(InstanceSettingsSchema.parse(defaults)).toEqual(defaults)
  })

  it('hands out a fresh copy every call', () => {
    const first = defaultInstanceSettings()
    first.conciergeSettings.preScreen.enabled = true
    first.tagStyles['tag-1'] = { foregroundColor: '#000', backgroundColor: '#fff' } as never
    const second = defaultInstanceSettings()
    expect(second.conciergeSettings.preScreen.enabled).toBe(false)
    expect(second.tagStyles).toEqual({})
  })
})
