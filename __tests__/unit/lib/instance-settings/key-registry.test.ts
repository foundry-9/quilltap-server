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
import { HEADSHOULDERS_PASS } from '@/lib/characters/headshoulders-owed'
import { LegacyChatSettingsRowSchema } from '@/lib/instance-settings/legacy-row'
import { HIGHEST_VERSION_KEY } from '@/lib/startup/highest-app-version'
import { PROJECTED_CHARACTERS_KEY } from '@/migrations/lib/wardrobe-projection-evidence'
import ts from 'typescript'

import { defineFence, enclosingFunction, hitAt, type FenceFile, type Hit } from '../../../helpers/fence'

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

describe('whose fact each state key is (refactor 5.1, S15.P3)', () => {
  it('gives every state key a reason a reader can judge', () => {
    for (const key of STATE_KEYS) {
      const { fact } = INSTANCE_SETTING_KEYS[key]
      expect({ key, why: fact.why.trim().split(/\s+/).length >= 3 }).toEqual({ key, why: true })
    }
  })

  it('a pass that is made due again is recorded as done by the one word a restore looks for', () => {
    for (const key of STATE_KEYS) {
      const { fact, encoding, schema } = INSTANCE_SETTING_KEYS[key]
      if (fact.owner !== 'data' || fact.merge !== 'reopen') continue
      expect({ key, encoding, done: schema.safeParse('true').success }).toEqual({ key, encoding: 'text', done: true })
    }
  })
})

/** The functions that are given a key, and which argument it is. A new one goes here. */
const TAKES_A_KEY: Readonly<Record<string, number>> = {
  readInstanceSettingTextSync: 0,
  writeInstanceSettingTextSync: 0,
  deleteInstanceSettingSync: 0,
  // lib/instance-settings/index.ts
  readSetting: 0,
  writeSetting: 0,
  readJsonSetting: 0,
  readSettingForEdit: 0,
  patchJsonSetting: 0,
  changeJsonSetting: 0,
  writeJsonSetting: 1,
  // migrations/lib/file-row-facts-sql.ts
  isFilingMarkerDone: 1,
}
/** The names a key goes by where it is imported. */
const SHARED_KEY_NAMES: Readonly<Record<string, string>> = { HEADSHOULDERS_PASS, HIGHEST_VERSION_KEY, PROJECTED_CHARACTERS_KEY }
const NAMES_THE_TABLE = /\binstance_settings\b/

/** The text of `const NAME = '…'`, whatever is written round it (`as const`, `satisfies`). */
function textOf(node: ts.Expression | undefined): string | undefined {
  let current = node
  while (current && (ts.isAsExpression(current) || ts.isSatisfiesExpression(current) || ts.isParenthesizedExpression(current))) current = current.expression
  return current && ts.isStringLiteralLike(current) ? current.text : undefined
}

function constantsOf(source: ts.SourceFile): Map<string, string> {
  const found = new Map<string, string>()
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue
    for (const { name, initializer } of statement.declarationList.declarations) {
      const text = textOf(initializer)
      if (ts.isIdentifier(name) && text !== undefined) found.set(name.text, text)
    }
  }
  return found
}

/** What the name stands for where it is used: the nearest `const` of a block round it, or of the module. */
function declaredAs(name: ts.Identifier): ts.Expression | undefined {
  for (let scope: ts.Node | undefined = name.parent; scope; scope = scope.parent) {
    if (!ts.isBlock(scope) && !ts.isSourceFile(scope)) continue
    for (const statement of scope.statements) {
      if (!ts.isVariableStatement(statement)) continue
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name) && declaration.name.text === name.text) return declaration.initializer
      }
    }
  }
  return undefined
}

/** A statement's text as far as it can be read here: a `const`, pieces joined with `+`, a template. */
function sqlText(node: ts.Expression | undefined): string {
  if (!node) return ''
  if (ts.isBinaryExpression(node)) return sqlText(node.left) + sqlText(node.right)
  if (ts.isIdentifier(node)) return sqlText(declaredAs(node))
  return textOf(node) ?? (ts.isTemplateExpression(node) ? node.getText() : '')
}

/** The SQL an expression prepares, made in place or held in a `const`, when it can be read here. */
function preparedSql(node: ts.Expression | undefined, depth = 0): string {
  if (!node || depth > 20) return ''
  const on = (next: ts.Expression | undefined) => preparedSql(next, depth + 1)
  if (ts.isIdentifier(node)) return on(declaredAs(node))
  if (ts.isParenthesizedExpression(node) || ts.isPropertyAccessExpression(node)) return on(node.expression)
  if (ts.isConditionalExpression(node)) return `${on(node.whenTrue)}\n${on(node.whenFalse)}`
  if (!ts.isCallExpression(node)) return ''
  const prepares = ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'prepare'
  return prepares ? sqlText(node.arguments[0]) : on(node.expression)
}

/** The keys a file reads, writes or deletes that the registry lacks, and the ones it cannot be told of. */
function unregisteredKeys(file: FenceFile): Hit[] {
  const keyed = Object.keys(TAKES_A_KEY).some((name) => file.text.includes(name))
  if (!keyed && !NAMES_THE_TABLE.test(file.text)) return []
  const source = file.ast()
  const constants = constantsOf(source)
  const hits: Hit[] = []
  const known = (key: string) => Object.prototype.hasOwnProperty.call(INSTANCE_SETTING_KEYS, key)
  const judge = (argument: ts.Expression): void => {
    const literal = textOf(argument)
    const key = literal ?? (ts.isIdentifier(argument) ? constants.get(argument.text) ?? SHARED_KEY_NAMES[argument.text] : undefined)
    if (key !== undefined && known(key)) return
    const within = enclosingFunction(file, argument.getStart())
    // The door itself: what it is given is judged where it is called.
    if (key === undefined && within !== undefined && within in TAKES_A_KEY) return
    hits.push({ ...hitAt(file, argument.getStart(), argument.getWidth()), within })
  }
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const name = ts.isIdentifier(node.expression) ? node.expression.text
        : ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : ''
      const at = Object.prototype.hasOwnProperty.call(TAKES_A_KEY, name) ? TAKES_A_KEY[name] : undefined
      if (at !== undefined && node.arguments[at]) judge(node.arguments[at])
      const sql = at === undefined && /^(?:get|all|run|iterate)$/.test(name) && ts.isPropertyAccessExpression(node.expression) ? preparedSql(node.expression.expression) : ''
      if (sql && NAMES_THE_TABLE.test(sql)) {
        for (const [, key] of sql.matchAll(/\bkey\b\\?["`]?\s*=\s*'([^']+)'/g)) if (!known(key)) hits.push(hitAt(file, node.getStart(), node.getWidth()))
        if (/\bkey\b[^=]*=\s*\?|VALUES\s*\(\s*\?/i.test(sql) && node.arguments[0]) judge(node.arguments[0])
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return hits
}

defineFence({
  name: 'an instance_settings key that the registry lacks',
  door: 'a line of STATE_KEYS or SETTING_KEYS and its entry (lib/instance-settings/keys.ts), which says what a restore and a wipe do with it',
  roots: ['lib', 'migrations/lib'],
  sees: [
    'lib/instance-settings/index.ts',
    'lib/startup/refresh-vault-wardrobe.ts',
    'lib/startup/version-guard.ts',
    'lib/startup/highest-app-version.ts',
    'migrations/lib/wardrobe-projection-evidence.ts',
    'migrations/lib/legacy-wardrobe-rows.ts',
    'migrations/lib/file-row-facts-sql.ts',
  ],
  find: unregisteredKeys,
  allowed: {
    'lib/instance-settings/index.ts#getBuiltInStoreIdOrThrow': { matches: 1, reason: 'the type of its key names the three store pointers' },
    'lib/instance-settings/index.ts#setBuiltInStorePointer': { matches: 1, reason: 'the type of its key names the three store pointers' },
    'lib/instance-settings/index.ts#writeImportedInstanceSetting': { matches: 1, reason: 'it refuses a key that the registry does not call portable' },
    'lib/instance-settings/index.ts#updateInstanceSettings': { matches: 1, reason: 'the keys of PREFERENCE_KEY_OF_FIELD, which is total over the registry' },
    'lib/instance-settings/restore-rows.ts#restoreInstanceSettingRows': { matches: 1, reason: 'a row of an archive whose key the registry calls a preference or a setting' },
    'lib/instance-settings/state-facts.ts#applyStateFacts': { matches: 3, reason: 'the keys of STATE_KEYS' },
    'migrations/lib/fold-chat-settings-row.ts#foldSingleUserChatSettingsRow': { matches: 1, reason: 'the keys of legacyRowToKeys, which are preference keys' },
    'lib/mount-index/built-in-stores.ts': { matches: 3, reason: 'the pointers of BUILT_IN_STORES, which setBuiltInStorePointer takes by type' },
  },
  catches: [
    `readInstanceSettingTextSync('harbor_lights_counted_v1')`,
    `const FLAG_KEY = 'harbor_lights_counted_v1'\nfunction markRun() { writeInstanceSettingTextSync(FLAG_KEY, 'true') }`,
    `db.prepare('SELECT "value" FROM "instance_settings" WHERE "key" = ?').get('harbor_lights_counted_v1')`,
    `db.prepare(\`SELECT "value" FROM "instance_settings" WHERE "key" = 'harbor_lights_counted_v1'\`).get()`,
    `db.prepare('INSERT INTO "instance_settings" ("key", "value") VALUES (?, ?)').run('harbor_lights_counted_v1', 'true')`,
    `const put = db.prepare('INSERT INTO "instance_settings" ("key", "value") VALUES (?, ?)')\nput.run('harbor_lights_counted_v1', 'true')`,
    `const READ = 'SELECT "value" FROM "instance_settings" WHERE "key" = ?'\nfunction f() { const read = db.prepare(READ).pluck(); return read.get('harbor_lights_counted_v1') }`,
    `function f(db, keys) { const drop = db.prepare('DELETE FROM "instance_settings" WHERE "key" = ?'); for (const key of keys) drop.run(key) }`,
    `function remember(key) { writeInstanceSettingTextSync(key, 'true') }`,
  ],
  passes: [
    `readInstanceSettingTextSync('workspaceScopeId')`,
    `const FLAG_KEY = 'wardrobe_folder_migrated_v1' satisfies StateKey\nwriteInstanceSettingTextSync(FLAG_KEY, 'true')`,
    `db.prepare('SELECT "value" FROM "instance_settings" WHERE "key" = ?').get('highest_app_version')`,
    `function readInstanceSettingTextSync(key) { return db.prepare('SELECT "value" FROM "instance_settings" WHERE "key" = ?').get(key) }`,
    `db.prepare('SELECT "value" FROM "quilltap_meta" WHERE "key" = ?').get('harbor_lights_counted_v1')`,
  ],
})
