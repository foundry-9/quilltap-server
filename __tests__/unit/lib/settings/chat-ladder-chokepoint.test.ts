/**
 * One ladder for inherited chat settings (refactor 4.17 spec 6, §5.7).
 *
 * Every per-chat setting that inherits is resolved by the chat-setting ladder,
 * `lib/settings/chat-ladder.ts`. The fields its project, character and
 * instance rungs read (`LADDER_RUNG_FIELDS`) are read nowhere else but by the
 * editors that write them, the schemas, export, import and backup, and the
 * few places named below with their reason: a second reader is a second
 * ladder, which is how one setting came to have its own order.
 */

import { readSourceFiles, stripComments } from '../../../helpers/source-tree'
import { LADDER_RUNG_FIELDS } from '@/lib/settings/chat-ladder'

const ROOTS = ['lib', 'server', 'web/src']

/** The ladder itself. */
const LADDER = /^lib\/settings\/chat-ladder[^/]*\.ts$/

/** Directories whose files may read the rung fields, and why. */
const ALLOWED_PREFIXES: Record<string, string> = {
  'lib/schemas/': 'the schemas that declare the fields',
  'lib/api/contract/': 'the API contract schemas that carry them',
  'lib/backup/': 'backup and restore carry every field',
  'lib/import/': 'import writes them',
  'lib/export/': 'export carries them (the Markdown transcript falls back to the instance timestamp format)',
  'web/src/app/surfaces/settings-cards/': 'the Settings cards that edit the instance rungs',
  'web/src/app/surfaces/prospero/': 'the project page that edits the project rungs',
  'web/src/app/surfaces/character/': 'the character page that edits the character rungs',
  'server/routes/v1/projects/': 'the project API that writes them',
  'server/routes/v1/characters/': 'the character API that writes and serves them',
  'server/routes/v1/settings/': 'the settings API that writes the instance rungs',
  'lib/tools/almanack/': 'the Almanack reports the instance settings themselves, not a chat\'s value',
}

/** Single files that may read them, and why. */
const ALLOWED_FILES: Record<string, string> = {
  'lib/instance-settings/keys.ts': 'the key registry: id fields of the instance keys',
  'lib/startup/rekey-project-roleplay-template-pointers.ts': 'a start-up rewrite of stored template ids',
  'lib/tools/handlers/help-settings-handler.ts': 'the help chat reports and edits the instance settings themselves',
  'lib/services/chat-message/orchestrator.service.ts': 'hands the instance timestamp format to buildMessageContext, which resolves it on the ladder',
  'web/src/app/surfaces/new-chat/new-chat-form.ts': 'marks which roleplay template is the default; the value is the New Chat store\'s own, already resolved',
  'server/routes/v1/chats/[id]/actions/export-markdown.ts': 'the Markdown export (see lib/export/)',
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** A read of one rung field, as code spells it. */
function patternFor(field: (typeof LADDER_RUNG_FIELDS)[number]): RegExp {
  const segments = field.path.split('.').map(escape)
  if (segments.length > 1) {
    // `group.field` or `group?.field`, possibly through a property chain.
    return new RegExp(`\\b${segments[0]}\\s*\\??\\.\\s*${segments.slice(1).join('\\s*\\??\\.\\s*')}\\b`)
  }
  if (field.sharedWithChat) {
    // The chat row uses the same name: find it on a project or character.
    return new RegExp(`\\b(?:project|character)\\w*\\s*\\??\\.\\s*${segments[0]}\\b`, 'i')
  }
  return new RegExp(`\\??\\.\\s*${segments[0]}\\b`)
}

function isAllowed(rel: string): boolean {
  if (LADDER.test(rel)) return true
  if (rel in ALLOWED_FILES) return true
  return Object.keys(ALLOWED_PREFIXES).some((prefix) => rel.startsWith(prefix))
}

function readers(): string[] {
  const patterns = LADDER_RUNG_FIELDS.map((field) => ({ field, pattern: patternFor(field) }))
  const offenders: string[] = []
  for (const { rel, text } of readSourceFiles({ roots: ROOTS })) {
    if (isAllowed(rel)) continue
    stripComments(text)
      .split('\n')
      .forEach((line, i) => {
        for (const { field, pattern } of patterns) {
          if (pattern.test(line)) offenders.push(`${rel}:${i + 1} reads ${field.rung} ${field.path} (${field.setting})`)
        }
      })
  }
  return offenders
}

describe('chat-setting ladder chokepoint', () => {
  it('scans the source tree', () => {
    expect(readSourceFiles({ roots: ROOTS }).length).toBeGreaterThan(1000)
  })

  it('lists a rung field for every project, character and instance rung', () => {
    expect(LADDER_RUNG_FIELDS.length).toBeGreaterThan(20)
    for (const field of LADDER_RUNG_FIELDS) expect(field.path).toMatch(/^[A-Za-z]+(\.[A-Za-z]+)?$/)
  })

  it('every allowed file exists and still reads a rung field', () => {
    const patterns = LADDER_RUNG_FIELDS.map(patternFor)
    const byRel = new Map(readSourceFiles({ roots: ROOTS }).map((f) => [f.rel, f.text]))
    const stale = Object.keys(ALLOWED_FILES).filter((rel) => {
      const text = byRel.get(rel)
      return text === undefined || !patterns.some((p) => p.test(stripComments(text)))
    })
    expect(stale).toEqual([])
  })

  it('no file reads a rung field outside the ladder and its editors', () => {
    // Resolve the setting with resolveChatSetting / chatSettingCandidates /
    // walkChatSetting (lib/settings/chat-ladder.ts) instead of reading the
    // project, character or instance field and writing a second order.
    expect(readers()).toEqual([])
  })
})
