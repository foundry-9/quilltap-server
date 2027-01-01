import type { Message } from './types'
import { staffDisplayName } from '@/lib/chat/staff-display-names'
import { isEstablishedFactAnnouncement } from '@/lib/chat/established-fact'
import { formatValue } from '@/lib/pascal/expressions'

const KIND_DISPLAY_OVERRIDES: Record<string, string> = {
  'project-context': 'project information',
  'project-and-general-context': 'project information and context',
  'general-context': 'general context',
  'connection-profile-change': 'connection change',
  'tool-room': 'tools left out for room',
  'background-skip': 'background work skipped',
  'tool-run': 'tool run',
  'carina-response': 'reference answer',
  'carina-error': 'reference desk',
  'memory-recap': 'memory recap',
  'relevant-memories': 'relevant memories',
  'inter-character-memories': 'inter-character memories',
  'opening-outfit': 'opening outfit',
  'disguise-swap': 'Disguise',
  'disguise-reveal': 'Unmasking',
  'disguise-note': 'Disguise (private)',
  'outfit-change': 'outfit change',
  'opened-by-user': 'opened by user',
  'opened-by-character': 'opened by character',
  'deleted-by-user': 'deleted by user',
  'deleted-by-character': 'deleted by character',
  'folder-created-by-user': 'folder created by user',
  'folder-created-by-character': 'folder created by character',
  'folder-deleted-by-user': 'folder deleted by user',
  'folder-deleted-by-character': 'folder deleted by character',
  'created-by-user': 'created by user',
  'created-by-character': 'created by character',
  'edited-by-user': 'edited by user',
  'edited-by-character': 'edited by character',
  'edit-refused': 'edit not saved',
  'moved-by-user': 'moved by user',
  'moved-by-character': 'moved by character',
  'copied-by-user': 'copied by user',
  'copied-by-character': 'copied by character',
  'blob-written-by-user': 'asset added by user',
  'blob-written-by-character': 'asset added by character',
  'silent-mode-enter': 'silent mode (entering)',
  'silent-mode-exit': 'silent mode (leaving)',
  'user-character': 'character you play',
  'character-image': 'character image',
  'join-scenario': 'join scenario',
  'status-change': 'status change',
  'session-opened': 'terminal opened',
  'session-closed': 'terminal closed',
  'autonomous-room-start': 'run begun',
  'autonomous-room-end': 'run ended',
  'autonomous-room-paused': 'run paused',
  'autonomous-room-not-begun': 'run not begun',
  'autonomous-room-halfway': 'halfway through',
  'autonomous-room-nearing-end': 'nearing the end',
  'room-converted': 'now an ordinary chat',
  'mail-delivery': 'mail delivery',
  inform: 'out of character',
  'established-fact': 'Deus Ex Machina',
  'custom-tool-result': 'roll outcome',
  'custom-tool-error': "the table couldn't deal",
  'inventory-change': 'inventory',
  'turn-pass': 'nothing to add',
  nudge: 'invited to speak',
  timestamp: 'time',
  refusal: 'provider refusal',
  'background-refused': 'backdrop refused',
}

/**
 * The name on a Staff message's bar. A Staff row that also carries a
 * `customAnnouncer` — a Pascal outcome whose tool sets `announceAsCharacter` —
 * is spoken by that announcer, so the bar names them, as the bubble's avatar
 * does. `announcerNames` is character id → name; an announcer it cannot name
 * falls back to the Staff member rather than inventing one.
 */
export function getAnnouncementSenderName(
  message: Pick<Message, 'systemSender' | 'customAnnouncer'>,
  announcerNames?: Record<string, string>,
): string {
  const announcer = message.customAnnouncer
  if (announcer?.kind === 'character' && announcer.characterId) {
    const name = announcerNames?.[announcer.characterId]?.trim()
    if (name) return name
  } else if (announcer?.kind === 'custom') {
    const name = announcer.displayName?.trim()
    if (name) return name
  }
  return staffDisplayName(message.systemSender)
}

/**
 * Best-effort kind inference for Staff messages persisted before the
 * `systemKind` column landed (or any future writer that forgets to set it).
 * Patterns track the persona-voiced phrasing each writer uses so display
 * labels stay sensible even on legacy rows. Falls back to a generic
 * per-sender label when nothing matches.
 */
function inferKindFromContent(sender: NonNullable<Message['systemSender']>, content: string): string {
  const c = content
  switch (sender) {
    case 'host':
      if (c.startsWith('The Host welcomes')) return 'add'
      if (c.startsWith('The Host bids')) return 'remove'
      if (c.startsWith('The Host notes that') && c.includes(' is now ')) return 'status-change'
      if (c.startsWith('The Host sets the scene')) return 'scenario'
      if (c.startsWith('The Host outlines the company')) return 'roster'
      if (c.startsWith('The Host marks the time')) return 'timestamp'
      if (c.startsWith('The Host introduces')) return 'user-character'
      if (c.startsWith('The Host inclines his head') || c.includes('declining the floor')) return 'turn-pass'
      if (c.startsWith('The Host turns to') && c.includes('invites them to take the floor')) return 'nudge'
      if (c.startsWith('The Host whispers a private note')) {
        if (c.includes('SILENT mode')) return 'silent-mode-enter'
        if (c.includes('silence is lifted')) return 'silent-mode-exit'
        if (c.includes('recounting how they came')) return 'join-scenario'
      }
      return 'announcement'
    case 'lantern':
      if (c.includes('projected a new backdrop')) return 'background'
      if (c.includes('would not take the scene')) return 'background-refused'
      if (c.includes('acting upon the instructions of')) return 'character-image'
      return 'image'
    case 'aurora':
      if (c.includes('refreshed the portrait')) return 'avatar'
      if (c.includes('marks an alteration')) return 'outfit-change'
      if (c.includes('pronounces upon their attire')) return 'opening-outfit'
      return 'wardrobe'
    case 'concierge':
      if (c.includes('on grounds of propriety')) return 'refusal'
      return 'danger'
    case 'prospero':
      if (c.startsWith('Prospero notes that')) return 'connection-profile-change'
      if (c.startsWith('Prospero opens his ledger')) return 'project-context'
      return 'announcement'
    case 'librarian':
      if (c.includes('relocated the')) return 'moved'
      if (c.includes('transcribed a copy')) return 'copied'
      if (c.includes('set down a new volume') || c.includes('set down a fresh, empty page')) return 'created'
      if (c.includes('affixed the illustration') || c.includes('affixed the asset')) return 'blob-written'
      if (c.includes('filed fresh alterations')) return 'edited'
      if (c.includes('rechristened')) return 'renamed'
      if (c.includes('filed the following alterations')) return 'saved'
      if (c.includes('removed "') || c.includes('struck from the catalogue')) return 'deleted'
      if (c.includes('set aside a fresh shelf')) return 'folder-created'
      if (c.includes('dismantled the empty shelf')) return 'folder-deleted'
      if (c.includes('upon the table for your perusal')) return 'attached'
      if (c.includes('deposits a précis')) return 'summary'
      if (c.includes('laid out a fresh, blank page') || c.includes('has set out')) return 'opened'
      return 'announcement'
    case 'commonplaceBook':
      if (c.includes('lays open at your bookmark')) return 'memory-recap'
      if (c.includes('turns to the entries')) return 'relevant-memories'
      if (c.includes('opens to the pages where you have noted those present')) return 'inter-character-memories'
      return 'consolidated'
    case 'ariel':
      if (c.includes('opened a terminal')) return 'session-opened'
      if (c.includes('closed')) return 'session-closed'
      return 'terminal'
    case 'suparna':
      return 'mail-delivery'
    // Pascal always stamps an explicit systemKind (the column landed with the
    // sender), so this is a defensive default rather than a legacy inference.
    case 'pascal':
      return 'custom-tool-result'
  }
  return 'announcement'
}

/**
 * Resolve a Staff message to its raw (un-prettified) kind: the explicit
 * `systemKind` column when present, otherwise the best-effort inference from
 * the persona-voiced content. Shared by the display-label path and the
 * importance-tier lookup so the chip's label and its dot never key off
 * different kinds.
 */
function resolveRawKind(message: Pick<Message, 'systemSender' | 'systemKind' | 'content'>): string {
  if (message.systemKind) return message.systemKind
  if (!message.systemSender) return ''
  return inferKindFromContent(message.systemSender, message.content || '')
}

/**
 * The label for a Staff message's kind chip — the "roll outcome" half of
 * "● PASCAL · ROLL OUTCOME".
 *
 * A roll outcome names the RUN rather than the kind: "scan hawking radiation",
 * not "roll outcome". The generic label described the machinery — Pascal, and
 * something random happening — where what actually happened is that a named
 * tool ran. Every other kind keeps its static label; only this one has a
 * per-message subject worth naming.
 *
 * `chipLabel ?? toolTitle ?? tool` — the definition's rendered per-run label
 * when the roll carries one ("Agent lambda — Jackie"), else the display title,
 * else the declaration name, which every roll record has. All three come from
 * `pascalMeta`, the authoritative account of the deal, rather than from parsing
 * the body. Long rendered labels are the chip CSS's problem
 * (`.qt-chat-system-bar-kind` already ellipsises), not this function's.
 */
export function getSystemKindDisplayLabel(
  message: Pick<Message, 'systemSender' | 'systemKind' | 'content' | 'pascalMeta'>,
): string {
  const raw = resolveRawKind(message)
  if (!raw) return ''

  if (raw === 'custom-tool-result') {
    const named =
      message.pascalMeta?.chipLabel?.trim() ||
      message.pascalMeta?.toolTitle?.trim() ||
      message.pascalMeta?.tool?.trim()
    if (named) return named
  }

  return KIND_DISPLAY_OVERRIDES[raw] ?? raw.replace(/-/g, ' ')
}

/**
 * The "adjusted" badge's tooltip for a Pascal roll the operator changed while
 * it was held (operator intervention): each changed field as *dealt → final*.
 * Null when the roll was never adjusted. Operator-facing only — the Salon's own
 * view of the transcript, which no model reads.
 */
export function getInterventionSummary(message: Pick<Message, 'systemSender' | 'pascalMeta'>): string | null {
  const meta = message.pascalMeta
  const record = meta?.intervention
  if (message.systemSender !== 'pascal' || !meta || !record || record.changed.length === 0) return null
  const { dealt } = record
  const show = (v: unknown) => (typeof v === 'number' ? formatValue(v) : String(v))
  const parts = record.changed.map((key) => {
    if (key.startsWith('params.')) {
      const name = key.slice('params.'.length)
      return `${name} ${show(dealt.params[name])} → ${show(meta.params[name])}`
    }
    if (key.startsWith('effects.')) return `effect ${Number(key.slice('effects.'.length)) + 1} changed`
    switch (key) {
      case 'roll':
        return dealt.diceRolls && meta.diceRolls
          ? `dice [${dealt.diceRolls.join(', ')}] → [${meta.diceRolls.join(', ')}]`
          : `roll ${show(dealt.raw)} → ${show(meta.raw)}`
      case 'value':
        return `value ${show(dealt.value)} → ${show(meta.value)}`
      case 'outcome':
        return `outcome row ${dealt.outcomeIndex + 1} → ${meta.outcomeIndex + 1}`
      case 'state':
        return `verdict ${dealt.state} → ${meta.state}`
      case 'message':
        return 'message rewritten'
      case 'llmAnswer':
        return "the oracle's answer replaced"
      case 'chipLabel':
        return `label "${dealt.chipLabel ?? ''}" → "${meta.chipLabel ?? ''}"`
      case 'title':
        return `title "${dealt.toolTitle ?? ''}" → "${meta.toolTitle ?? ''}"`
      case 'visibility':
        return `${dealt.visibility} → ${dealt.visibility === 'public' ? 'whisper' : 'public'}`
      case 'announcer':
        return `announced by ${dealt.announcer === 'pascal' ? 'the character' : 'Pascal'}, not ${dealt.announcer === 'pascal' ? 'Pascal' : 'the character'}`
      default:
        return key
    }
  })
  return `Adjusted before it was dealt: ${parts.join('; ')}`
}

/** The semantic states an author may assign to a custom tool's outcome row. */
export type PascalOutcomeState = 'success' | 'partial' | 'failure' | 'info'

const PASCAL_OUTCOME_STATES: ReadonlySet<string> = new Set<PascalOutcomeState>([
  'success',
  'partial',
  'failure',
  'info',
])

/**
 * The outcome state a Pascal roll landed on, or null for every other Staff
 * message. Keys off the roll record rather than the kind, so any future Pascal
 * announcement that carries a `pascalMeta` accents itself the same way; a row
 * with no record (or a state this build doesn't know) falls back to the
 * importance colouring.
 */
export function getAnnouncementOutcomeState(
  message: Pick<Message, 'systemSender' | 'pascalMeta'>,
): PascalOutcomeState | null {
  if (message.systemSender !== 'pascal') return null
  const state = message.pascalMeta?.state
  if (!state || !PASCAL_OUTCOME_STATES.has(state)) return null
  return state
}

/**
 * Per-kind accent classes for an announcement's bar/chip wrapper. A Pascal
 * roll wears its outcome state — the same `qt-pascal-result` family the
 * Workbench's outcome rows and the Proving Bench's miniature wear, so a
 * success reads as a success wherever it appears. A machine-delivered
 * established fact (Deus Ex Machina) wears `qt-chat-established-fact`.
 * Empty for every other Staff message, which keeps its plain bar.
 */
export function getAnnouncementAccentClasses(
  message: Pick<Message, 'systemSender' | 'systemKind' | 'pascalMeta'>,
): string {
  if (isEstablishedFactAnnouncement(message)) return 'qt-chat-established-fact'
  const state = getAnnouncementOutcomeState(message)
  return state ? `qt-pascal-result qt-pascal-result--${state}` : ''
}

export type AnnouncementImportance = 'high' | 'medium' | 'low'

/**
 * Single source of truth for announcement importance tiers. Keyed by
 * `systemSender`, then by raw kind (as resolved by {@link resolveRawKind}).
 * `'*'` is a per-sender fallback; a sender absent from the table, or a kind
 * with no entry and no `'*'`, falls through to {@link DEFAULT_IMPORTANCE}.
 *
 * Tiers drive the coloured dot before the sender name in the Salon: red (high),
 * amber (medium), hollow grey (low).
 */
const IMPORTANCE_TABLE: Record<NonNullable<Message['systemSender']>, Record<string, AnnouncementImportance>> = {
  // File changes are high-signal; opening/perusing is incidental.
  librarian: {
    saved: 'high',
    deleted: 'high',
    renamed: 'high',
    'folder-created': 'high',
    'folder-deleted': 'high',
    attached: 'high',
    summary: 'medium',
    opened: 'low',
    // Character-initiated changes carry an explicit `<kind>-by-user|character`
    // systemKind, so key both the bare (legacy-inferred) and suffixed forms.
    created: 'high',
    'created-by-user': 'high',
    'created-by-character': 'high',
    edited: 'high',
    'edited-by-user': 'high',
    'edited-by-character': 'high',
    // The note above it said the edit was made; this one says it was not.
    'edit-refused': 'high',
    moved: 'high',
    'moved-by-user': 'high',
    'moved-by-character': 'high',
    copied: 'high',
    'copied-by-user': 'high',
    'copied-by-character': 'high',
    'blob-written': 'high',
    'blob-written-by-user': 'high',
    'blob-written-by-character': 'high',
    '*': 'medium',
  },
  // Who is in the room (and their status) matters; the clock does not.
  host: {
    add: 'high',
    remove: 'high',
    'status-change': 'high',
    'user-character': 'high',
    scenario: 'medium',
    roster: 'medium',
    timestamp: 'low',
    'join-scenario': 'low',
    'silent-mode-enter': 'low',
    'silent-mode-exit': 'low',
    // Autonomous-room lifecycle: run boundaries and the near-end pacing nudge
    // are high-signal; the start banner and the halfway nudge are medium.
    'autonomous-room-start': 'medium',
    'autonomous-room-end': 'high',
    'autonomous-room-paused': 'high',
    'autonomous-room-not-begun': 'high',
    'autonomous-room-halfway': 'medium',
    'autonomous-room-nearing-end': 'high',
    // The room stopped running itself: the user took a seat.
    'room-converted': 'high',
    // A turn pass ("nothing to add") is incidental — quiet, hollow dot.
    'turn-pass': 'low',
    // A nudge is a deliberate operator summon — worth an amber dot, but not the
    // red reserved for structural room changes (add / remove / status).
    nudge: 'medium',
    // An established fact (Deus Ex Machina) changes what is true in the story.
    'established-fact': 'high',
    // A change of face is a change of who is in the room.
    'disguise-swap': 'high',
    'disguise-reveal': 'high',
    'disguise-note': 'high',
    '*': 'medium',
  },
  concierge: { danger: 'high', refusal: 'high', '*': 'high' },
  lantern: { background: 'medium', 'background-refused': 'high', 'character-image': 'medium', image: 'medium', '*': 'medium' },
  aurora: { avatar: 'medium', 'outfit-change': 'medium', 'opening-outfit': 'medium', wardrobe: 'medium', '*': 'medium' },
  ariel: { 'session-opened': 'medium', 'session-closed': 'medium', terminal: 'medium', '*': 'medium' },
  prospero: {
    'connection-profile-change': 'medium',
    // A model too small for the chat's tools or its background work: the
    // operator has something to change.
    'tool-room': 'medium',
    'background-skip': 'high',
    'project-context': 'low',
    'general-context': 'low',
    'project-and-general-context': 'low',
    announcement: 'low',
    '*': 'low',
    // "Mentioned characters not in the chat" would rank medium, but no writer
    // emits a kind for it today, so it has no row here.
  },
  commonplaceBook: {
    'memory-recap': 'low',
    'relevant-memories': 'low',
    'inter-character-memories': 'low',
    consolidated: 'low',
    '*': 'low',
  },
  // Carina reference answers render as their own full row (never a collapsed
  // chip), so this importance tier is only a defensive fallback.
  carina: { 'carina-response': 'medium', '*': 'medium' },
  // A fresh letter is a real event the recipient should act on.
  suparna: { 'mail-delivery': 'high', '*': 'high' },
  // A roll outcome is binding on the scene — the table dealt it, and nobody in
  // the room may argue with it. Pascal's results render as their own full row
  // (never a collapsed chip), so this tier is largely a defensive fallback —
  // and doubly so for the dot, which a roll record overrides with the outcome's
  // own state (see getAnnouncementOutcomeState): a success has no business
  // wearing the red dot that "high" would give it.
  // An Inventory change (who took up or set down what) is a plain line, not a
  // roll: no outcome accent, and no more urgent than a wardrobe note.
  pascal: { 'custom-tool-result': 'high', 'custom-tool-error': 'high', 'inventory-change': 'medium', '*': 'high' },
}

const DEFAULT_IMPORTANCE: AnnouncementImportance = 'medium'

/**
 * Map a Staff-authored message to its importance tier for the Salon's coloured
 * announcement dots. Keys off {@link resolveRawKind} so it stays in lockstep
 * with the displayed kind label.
 */
export function getAnnouncementImportance(
  message: Pick<Message, 'systemSender' | 'systemKind' | 'content'>,
): AnnouncementImportance {
  if (!message.systemSender) return DEFAULT_IMPORTANCE
  const senderTable = IMPORTANCE_TABLE[message.systemSender]
  if (!senderTable) return DEFAULT_IMPORTANCE
  const kind = resolveRawKind(message)
  return senderTable[kind] ?? senderTable['*'] ?? DEFAULT_IMPORTANCE
}
