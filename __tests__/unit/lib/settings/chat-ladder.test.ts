/**
 * The chat-setting ladder, table-driven from §5.7 of the settings and
 * inheritance spec (refactor 4.17 spec 6). For each setting, each rung set
 * alone and every pair of rungs set together, the winner is the rule's:
 * chat, then project, then character, then instance (owner decision 11).
 * Phase 5 held each row to the order the code used before the ladder; in
 * Phase 6 row 10, the story background image profile, moved to rule order
 * (the project's profile now comes ahead of the Story Backgrounds card's).
 */

import { describe, expect, it, jest } from '@jest/globals'
import {
  CHAT_SETTING_LADDER,
  CHAT_SETTING_NAMES,
  DEFAULT_CORE_WHISPER_INTERVAL,
  DEFAULT_FRESHNESS_WINDOW_MS,
  LIVE_CHAT_SETTING_NAMES,
  chatSettingCandidates,
  decodeOnOffOverride,
  resolveChatSetting,
  resolveChatSettingWithInherited,
  resolveInheritedChatSettings,
  walkChatSetting,
  type ChatSettingContext,
  type ChatSettingName,
  type LadderRung,
} from '@/lib/settings/chat-ladder'

type Setter = (ctx: ChatSettingContext, value: unknown) => void

interface Row {
  /** The rungs, in the order they are read. */
  order: LadderRung[]
  /** How to set each rung to a value. */
  set: Partial<Record<LadderRung, Setter>>
  /** A distinct value per rung (by position), and the default. */
  values: unknown[]
  fallback: unknown
  timing: 'live' | 'creation'
}

const chat = (field: string): Setter => (ctx, value) => { ctx.chat = { ...(ctx.chat ?? {}), [field]: value } }
const request = (field: string): Setter => (ctx, value) => { ctx.request = { ...(ctx.request ?? {}), [field]: value } }
const project = (field: string): Setter => (ctx, value) => { ctx.project = { ...(ctx.project ?? {}), [field]: value } }
const character = (field: string): Setter => (ctx, value) => { ctx.character = { ...(ctx.character ?? {}), [field]: value } }
const instance = (field: string): Setter => (ctx, value) => { ctx.instance = { ...(ctx.instance ?? {}), [field]: value } }
const instanceGroup = (group: string, field: string): Setter => (ctx, value) => {
  const current = (ctx.instance ?? {}) as Record<string, Record<string, unknown> | undefined>
  ctx.instance = { ...current, [group]: { ...(current[group] ?? {}), [field]: value } }
}

/** Booleans alternate from the default so every winner is visible in the value as well as the source. */
const bools = (fallback: boolean) => [!fallback, fallback, !fallback, fallback]
const ts = (label: string) => ({ format: 'FRIENDLY', mode: 'ALL_MESSAGES', label } as never)

const TABLE: Record<ChatSettingName, Row> = {
  // 1
  agentMode: {
    order: ['chat', 'project', 'character', 'instance'],
    set: {
      chat: chat('agentModeEnabled'),
      project: project('defaultAgentModeEnabled'),
      character: character('defaultAgentModeEnabled'),
      instance: instanceGroup('agentModeSettings', 'defaultEnabled'),
    },
    values: bools(false),
    fallback: false,
    timing: 'live',
  },
  // 2
  answerConfirmation: {
    order: ['chat', 'project', 'instance'],
    set: {
      chat: (ctx, v) => chat('answerConfirmationOverride')(ctx, v ? 'ON' : 'OFF'),
      project: (ctx, v) => project('answerConfirmationOverride')(ctx, v ? 'ON' : 'OFF'),
      instance: instanceGroup('answerConfirmationSettings', 'enabled'),
    },
    values: bools(false),
    fallback: false,
    timing: 'live',
  },
  // 3
  coreWhisperEnabled: {
    order: ['chat', 'character', 'instance'],
    set: {
      chat: chat('coreWhisperEnabled'),
      character: character('coreWhisperEnabled'),
      instance: instanceGroup('coreWhisper', 'enabled'),
    },
    values: bools(true),
    fallback: true,
    timing: 'live',
  },
  // 4
  coreWhisperInterval: {
    order: ['chat', 'instance'],
    set: { chat: chat('coreWhisperInterval'), instance: instanceGroup('coreWhisper', 'interval') },
    values: [3, 7],
    fallback: DEFAULT_CORE_WHISPER_INTERVAL,
    timing: 'live',
  },
  // 5
  webSearchProvider: {
    order: ['chat', 'project', 'instance'],
    set: {
      chat: chat('webSearchProviderName'),
      project: project('webSearchProviderName'),
      instance: instanceGroup('webSearch', 'providerName'),
    },
    values: ['chat-search', 'project-search', 'instance-search'],
    fallback: null,
    timing: 'live',
  },
  // 6
  lanternImageAlerts: {
    order: ['chat', 'project'],
    set: { chat: chat('alertCharactersOfLanternImages'), project: project('defaultAlertCharactersOfLanternImages') },
    values: bools(false),
    fallback: false,
    timing: 'live',
  },
  // 7
  showThinking: {
    order: ['chat', 'instance'],
    set: { chat: chat('showThinking'), instance: instanceGroup('thinkingDisplay', 'defaultVisible') },
    values: bools(true),
    fallback: true,
    timing: 'live',
  },
  // 8
  turnSkipping: {
    order: ['chat'],
    set: { chat: chat('turnSkippingEnabled') },
    values: bools(true),
    fallback: true,
    timing: 'live',
  },
  // 9
  freshnessWindowMs: {
    order: ['chat', 'instance'],
    set: {
      chat: chat('scheduleFreshnessWindowMs'),
      instance: instanceGroup('autonomousRoomSettings', 'defaultFreshnessWindowMs'),
    },
    values: [60_000, 3_600_000],
    fallback: DEFAULT_FRESHNESS_WINDOW_MS,
    timing: 'live',
  },
  // 10 — rule order since Phase 6: the project's profile before the Story Backgrounds card's
  storyBackgroundImageProfile: {
    order: ['chat', 'project', 'instance'],
    set: {
      chat: chat('imageProfileId'),
      project: project('defaultImageProfileId'),
      instance: instanceGroup('storyBackgroundsSettings', 'defaultImageProfileId'),
    },
    values: ['chat-img', 'project-img', 'story-bg-img'],
    fallback: null,
    timing: 'live',
  },
  // 11
  brahmaInlineProfile: {
    order: ['project', 'instance'],
    set: {
      project: project('brahmaConnectionProfileId'),
      instance: instanceGroup('brahmaConsole', 'inlineConnectionProfileId'),
    },
    values: ['project-conn', 'instance-conn'],
    fallback: null,
    timing: 'live',
  },
  // 12
  timestampConfig: {
    order: ['chat', 'character', 'instance'],
    set: {
      chat: request('timestampConfig'),
      character: character('defaultTimestampConfig'),
      instance: instance('defaultTimestampConfig'),
    },
    values: [ts('request'), ts('character'), ts('instance')],
    fallback: null,
    timing: 'creation',
  },
  // 13
  imageProfile: {
    order: ['chat', 'project', 'character'],
    set: {
      chat: request('imageProfileId'),
      project: project('defaultImageProfileId'),
      character: character('defaultImageProfileId'),
    },
    values: ['request-img', 'project-img', 'character-img'],
    fallback: null,
    timing: 'creation',
  },
  // 14
  roleplayTemplate: {
    order: ['chat', 'project', 'instance'],
    set: {
      chat: request('roleplayTemplateId'),
      project: project('defaultRoleplayTemplateId'),
      instance: instance('defaultRoleplayTemplateId'),
    },
    values: ['request-tpl', 'project-tpl', 'instance-tpl'],
    fallback: null,
    timing: 'creation',
  },
  // 15
  avatarGeneration: {
    order: ['chat', 'project'],
    set: { chat: request('avatarGenerationEnabled'), project: project('defaultAvatarGenerationEnabled') },
    values: [true, false],
    fallback: null,
    timing: 'creation',
  },
  // 16
  disabledTools: {
    order: ['project'],
    set: {
      project: (ctx, v) => {
        project('defaultDisabledTools')(ctx, v)
        project('defaultDisabledToolGroups')(ctx, ['group-x'])
      },
    },
    values: [['tool-a']],
    fallback: { disabledTools: [], disabledToolGroups: [] },
    timing: 'creation',
  },
  // 17
  compositionMode: {
    order: ['instance'],
    set: { instance: instance('compositionModeDefault') },
    values: [true],
    fallback: false,
    timing: 'creation',
  },
}

/** The value a rung resolves to when set to `values[index]`. */
function expectedValue(name: ChatSettingName, raw: unknown): unknown {
  if (name === 'disabledTools') return { disabledTools: raw, disabledToolGroups: ['group-x'] }
  return raw
}

function subsets<T>(items: T[]): T[][] {
  const singles = items.map((i) => [i])
  const pairs: T[][] = []
  for (let a = 0; a < items.length; a++) {
    for (let b = a + 1; b < items.length; b++) pairs.push([items[a], items[b]])
  }
  return [...singles, ...pairs]
}

describe('CHAT_SETTING_LADDER', () => {
  it('is a total record over the seventeen settings of §5.7', () => {
    expect(CHAT_SETTING_NAMES).toHaveLength(17)
    expect([...CHAT_SETTING_NAMES].sort()).toEqual(Object.keys(TABLE).sort())
  })

  it.each(CHAT_SETTING_NAMES)('%s has exactly its rungs, in rule order, and its timing', (name) => {
    const entry = CHAT_SETTING_LADDER[name]
    expect(entry.rungs.map((r) => r.rung)).toEqual(TABLE[name].order)
    expect(entry.timing).toBe(TABLE[name].timing)
  })
})

describe('resolveChatSetting: each rung alone and every pair', () => {
  for (const name of CHAT_SETTING_NAMES) {
    const row = TABLE[name]
    describe(name, () => {
      it('answers the default when no rung is set', () => {
        expect(resolveChatSetting(name, {})).toEqual({ value: row.fallback, source: 'default' })
      })

      for (const set of subsets(row.order)) {
        // The earlier rung in rule order wins.
        const winner = row.order.find((r) => set.includes(r))!
        it(`${set.join(' + ')} → ${winner}`, () => {
          const ctx: ChatSettingContext = {}
          for (const rung of set) row.set[rung]!(ctx, row.values[row.order.indexOf(rung)])
          const resolved = resolveChatSetting(name, ctx)
          expect(resolved.source).toBe(winner)
          expect(resolved.value).toEqual(expectedValue(name, row.values[row.order.indexOf(winner)]))
        })
      }
    })
  }
})

describe('codecs', () => {
  it('reads answerConfirmationOverride ON / OFF / anything else as on / off / unset', () => {
    expect(decodeOnOffOverride('ON')).toBe(true)
    expect(decodeOnOffOverride('OFF')).toBe(false)
    expect(decodeOnOffOverride(null)).toBeUndefined()
    expect(decodeOnOffOverride(undefined)).toBeUndefined()
    expect(decodeOnOffOverride('maybe')).toBeUndefined()
  })

  it('reads a NULL nullable boolean as unset', () => {
    expect(resolveChatSetting('agentMode', {
      chat: { agentModeEnabled: null },
      project: { defaultAgentModeEnabled: true },
    })).toEqual({ value: true, source: 'project' })
  })

  it('reads a NULL turnSkippingEnabled as on', () => {
    expect(resolveChatSetting('turnSkipping', { chat: { turnSkippingEnabled: null } })).toEqual({ value: true, source: 'default' })
    expect(resolveChatSetting('turnSkipping', { chat: { turnSkippingEnabled: false } }).value).toBe(false)
  })

  it('reads an empty profile or provider id as unset', () => {
    expect(resolveChatSetting('storyBackgroundImageProfile', {
      chat: { imageProfileId: '' },
      project: { defaultImageProfileId: 'project-img' },
    }).source).toBe('project')
    expect(resolveChatSetting('webSearchProvider', {
      chat: { webSearchProviderName: '' },
      instance: { webSearch: { providerName: 'instance-search' } },
    }).source).toBe('instance')
  })

  it('keeps a zero freshness window or cadence as set', () => {
    expect(resolveChatSetting('coreWhisperInterval', {
      chat: { coreWhisperInterval: 0 },
      instance: { coreWhisper: { interval: 5 } },
    })).toEqual({ value: 0, source: 'chat' })
  })
})

describe('creation settings', () => {
  it('lets an explicit null in the request decide the image profile and roleplay template', () => {
    const ctx: ChatSettingContext = {
      request: { imageProfileId: null, roleplayTemplateId: null },
      project: { defaultImageProfileId: 'project-img', defaultRoleplayTemplateId: 'project-tpl' },
    }
    expect(resolveChatSetting('imageProfile', ctx)).toEqual({ value: null, source: 'chat' })
    expect(resolveChatSetting('roleplayTemplate', ctx)).toEqual({ value: null, source: 'chat' })
  })

  it('passes over a null timestamp config or avatar choice in the request', () => {
    const ctx: ChatSettingContext = {
      request: { timestampConfig: null, avatarGenerationEnabled: null },
      character: { defaultTimestampConfig: ts('character') },
      project: { defaultAvatarGenerationEnabled: true },
    }
    expect(resolveChatSetting('timestampConfig', ctx).source).toBe('character')
    expect(resolveChatSetting('avatarGeneration', ctx)).toEqual({ value: true, source: 'project' })
  })

  it('reads the chat\'s stored value on the chat rung when there is no request', () => {
    expect(resolveChatSetting('timestampConfig', {
      chat: { timestampConfig: ts('chat') },
      instance: { defaultTimestampConfig: ts('instance') },
    })).toEqual({ value: ts('chat'), source: 'chat' })
    expect(resolveChatSetting('timestampConfig', {
      chat: { timestampConfig: null },
      instance: { defaultTimestampConfig: ts('instance') },
    }).source).toBe('instance')
  })

  it('takes the instance default image profile as the image profile\'s default', () => {
    expect(resolveChatSetting('imageProfile', { instanceDefaultImageProfileId: 'default-img' }))
      .toEqual({ value: 'default-img', source: 'default' })
    expect(resolveChatSetting('storyBackgroundImageProfile', { instanceDefaultImageProfileId: 'default-img' }))
      .toEqual({ value: 'default-img', source: 'default' })
  })
})

describe('chatSettingCandidates and skip', () => {
  it('lists every set rung in order, without the default', () => {
    expect(chatSettingCandidates('storyBackgroundImageProfile', {
      chat: { imageProfileId: 'chat-img' },
      project: { defaultImageProfileId: 'project-img' },
      instance: { storyBackgroundsSettings: { defaultImageProfileId: 'story-bg-img' } },
      instanceDefaultImageProfileId: 'default-img',
    })).toEqual([
      { value: 'chat-img', source: 'chat' },
      { value: 'project-img', source: 'project' },
      { value: 'story-bg-img', source: 'instance' },
    ])
  })

  it('skips the named rungs (what Inherit would give)', () => {
    expect(resolveChatSetting('agentMode', {
      chat: { agentModeEnabled: true },
      project: { defaultAgentModeEnabled: false },
    }, { skip: ['chat'] })).toEqual({ value: false, source: 'project' })
  })
})

describe('walkChatSetting', () => {
  it('loads a rung\'s source only when the walk reaches it', async () => {
    const loadProject = jest.fn(async () => ({ defaultImageProfileId: 'project-img' }))
    const loadDefault = jest.fn(async () => 'default-img')
    const found = await walkChatSetting(
      'storyBackgroundImageProfile',
      { chat: { imageProfileId: 'chat-img' } },
      (value) => value ?? undefined,
      { project: loadProject, instanceDefaultImageProfileId: loadDefault },
    )
    expect(found).toEqual({ value: 'chat-img', source: 'chat' })
    expect(loadProject).not.toHaveBeenCalled()
    expect(loadDefault).not.toHaveBeenCalled()
  })

  it('passes over a candidate the caller refuses, then offers the default last', async () => {
    const seen: string[] = []
    const found = await walkChatSetting(
      'storyBackgroundImageProfile',
      { chat: { imageProfileId: 'chat-img' }, instance: { storyBackgroundsSettings: { defaultImageProfileId: 'story-bg-img' } } },
      (value, source) => {
        seen.push(`${source}:${value}`)
        return source === 'default' ? value : undefined
      },
      {
        project: async () => ({ defaultImageProfileId: 'project-img' }),
        instanceDefaultImageProfileId: async () => 'default-img',
      },
    )
    expect(seen).toEqual(['chat:chat-img', 'project:project-img', 'instance:story-bg-img', 'default:default-img'])
    expect(found).toEqual({ value: 'default-img', source: 'default' })
  })

  it('answers null when nothing is accepted, and accepts a null value', async () => {
    expect(await walkChatSetting('brahmaInlineProfile', {}, () => undefined)).toBeNull()
    expect(await walkChatSetting('imageProfile', { request: { imageProfileId: null } }, (value) => value))
      .toEqual({ value: null, source: 'chat' })
  })
})

describe('what Inherit gives (Phase 6)', () => {
  it('lists every live setting, and only those', () => {
    expect([...LIVE_CHAT_SETTING_NAMES].sort())
      .toEqual(CHAT_SETTING_NAMES.filter((n) => CHAT_SETTING_LADDER[n].timing === 'live').sort())
  })

  it('skips the chat rung and names the project or character it comes from', () => {
    const inherited = resolveInheritedChatSettings({
      chat: { agentModeEnabled: false, coreWhisperEnabled: false, imageProfileId: 'chat-img' },
      project: { defaultAgentModeEnabled: true, defaultImageProfileId: 'project-img' },
      character: { coreWhisperEnabled: true },
      instance: {
        thinkingDisplay: { defaultVisible: false },
        storyBackgroundsSettings: { defaultImageProfileId: 'story-bg-img' },
      },
    }, { project: 'Harbour Lights', character: 'Ada Quill' })

    expect(Object.keys(inherited).sort()).toEqual([...LIVE_CHAT_SETTING_NAMES].sort())
    expect(inherited.agentMode).toEqual({ value: true, source: 'project', sourceName: 'Harbour Lights' })
    expect(inherited.coreWhisperEnabled).toEqual({ value: true, source: 'character', sourceName: 'Ada Quill' })
    expect(inherited.showThinking).toEqual({ value: false, source: 'instance' })
    expect(inherited.lanternImageAlerts).toEqual({ value: false, source: 'default' })
    expect(inherited.storyBackgroundImageProfile)
      .toEqual({ value: 'project-img', source: 'project', sourceName: 'Harbour Lights' })
  })

  it('puts a chat\'s own value back on top, through the chat rung\'s codec', () => {
    const inherited = { value: true, source: 'project' as const, sourceName: 'Harbour Lights' }
    expect(resolveChatSettingWithInherited('agentMode', { agentModeEnabled: false }, inherited))
      .toEqual({ value: false, source: 'chat' })
    expect(resolveChatSettingWithInherited('agentMode', { agentModeEnabled: null }, inherited)).toEqual(inherited)
    expect(resolveChatSettingWithInherited('answerConfirmation', { answerConfirmationOverride: 'ON' }, null))
      .toEqual({ value: true, source: 'chat' })
    expect(resolveChatSettingWithInherited('agentMode', {}, undefined)).toBeNull()
  })
})
