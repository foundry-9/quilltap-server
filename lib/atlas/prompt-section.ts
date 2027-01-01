/**
 * The Atlas as a lorebook — what one character is told of the things in the
 * story, delivered as the `lore` part of the Commonplace Book's whisper beside
 * the character's Knowledge.
 *
 * Three triggers, one list:
 *
 *   - **Always on** (an entry's `alwaysOn` flag): told on every turn to every
 *     character who can reach it, named or not. Packed first, from the same
 *     knowledge budget, with no count cap beyond the budget; never repeated by
 *     either trigger below.
 *   - **Named** ({@link buildNamedAtlasLore}): an entry whose name or alias is
 *     said. The scan, in priority order: the recent spoken lines, newest first
 *     (the referent ledger's window, shared through `recentSpokenLines`), then
 *     the chat's scenario text, only on this seat's first turn under the
 *     current scenario ({@link isFirstTurnUnderScenario}). Certain hits: they
 *     take their space in the knowledge budget first, and are built on every
 *     turn, whether or not memory recall runs.
 *   - **Recalled** ({@link AtlasRecallSource}): an entry the conversation bears
 *     on without naming it. The knowledge injector searches `Atlas/` with the
 *     turn's one query and hands each hit here to be resolved against the
 *     character's pool; what resolves competes with Knowledge by score for the
 *     budget the named entries left. An entry already named is never repeated.
 *
 * This module is the **only** prompt-side reader of the Atlas. It reads, never
 * writes, never throws (a failure logs a `warn` and returns nothing), and is
 * empty-is-absent. Nothing is stored beyond the whisper the Commonplace Book
 * posts: no "already told" state; delivery is derived every turn.
 *
 * Who is told is who can reach the entry: both triggers read the responding
 * character's own pool (`loadAtlasPool`), so a character-vault entry reaches
 * only that character, a group's only its members, and the project's and
 * General's everyone seated; a shadowed or archived entry is never recalled.
 * Terms any workspace character answers to are excluded from the named scan —
 * the referent ledger owns people.
 *
 * Model-facing text is plain and never says "Atlas". Never in system blocks
 * 1–3, and no builder version is bumped.
 *
 * Macros: an entry's knowledge and appearance may carry SillyTavern's
 * `{{char}}` / `{{user}}` (an imported lorebook keeps them, so a card export
 * writes them back). They are expanded here, at render time only
 * ({@link expandAtlasLoreMacros}): `{{char}}` is the tier's character for a
 * character-vault entry and the responding character otherwise; `{{user}}`
 * is the user's name as the rest of the prompt has it.
 *
 * Server-only.
 *
 * @module lib/atlas/prompt-section
 */

import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { spokenText } from '@/lib/chat/absent-mentions';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import { loadAtlasPool, type PooledAtlasEntry } from '@/lib/atlas/pool';
import { buildAtlasMatcher, findNamedEntries, personTerms } from '@/lib/atlas/match';
import { ATLAS_FOLDER } from '@/lib/atlas/folders';
import { atlasEntryPath, noteAtlasText } from '@/lib/atlas/closed-entries';
import { atlasKnowledgeOfBody } from '@/lib/atlas/vault-readers';
import { parseFrontmatter } from '@/lib/doc-edit/markdown-parser';
import { estimateTokens } from '@/lib/tokens/token-counter';
import { isHostScenarioPost } from '@/lib/services/host-notifications/scenario-kinds';
import type { ChatParticipantBase, Provider } from '@/lib/schemas/types';
import { loadOutwardCast, ROOM_VIEWER, seatViewer, type OutwardSubject } from '@/lib/characters/outward';
import { processTemplate } from '@/lib/templates/processor';

/** A workspace person full enough to stand on a seat in the cast. */
function isOutwardSubject(p: { id?: string; name: string }): p is OutwardSubject {
  return typeof p.id === 'string' && p.id.length > 0;
}

/** The most named entries one turn describes (always-on entries are not counted). */
export const ATLAS_LORE_MAX_NAMED = 8;

/** The least room worth cutting a named entry down to; with less left, it is left out. */
export const ATLAS_LORE_MIN_CUT_TOKENS = 120;

/** What marks knowledge cut short to fit. */
export const ATLAS_LORE_CUT_MARK = ' …';

type RenderableEntry = Pick<PooledAtlasEntry, 'name' | 'aliases' | 'graphicPrompt' | 'knowledge'>;

/** Who `{{char}}` and `{{user}}` name in a turn's lore. */
export interface AtlasLoreMacros {
  /** The responding character's name: `{{char}}` outside a character vault. */
  characterName: string;
  /** The user's name, as the rest of the prompt has it (`'User'` when none). */
  userName: string;
}

/**
 * Expand `{{char}}` / `{{user}}` in one piece of an entry's text, through the
 * same `processTemplate` the character's own fields use. `{{char}}` is the
 * tier's character for a character-vault entry (the card's `{{char}}` meant
 * the card's character), the responding character for any other tier. The
 * stored text is never touched: this runs at render time only, so an export
 * writes the macro back as it came. Pure.
 */
export function expandAtlasLoreMacros(
  text: string,
  entry: Partial<Pick<PooledAtlasEntry, 'origin'>>,
  macros: AtlasLoreMacros,
): string {
  if (!text.includes('{{')) return text;
  const owner = entry.origin?.scope === 'character' && entry.origin.name ? entry.origin.name : macros.characterName;
  return processTemplate(text, { char: owner, user: macros.userName });
}

/** An entry with its knowledge and appearance macro-expanded for the prompt. Pure. */
function withLoreMacros<E extends RenderableEntry & Partial<Pick<PooledAtlasEntry, 'origin'>>>(
  entry: E,
  macros: AtlasLoreMacros | undefined,
): E {
  if (!macros) return entry;
  const expand = (text: string | null | undefined) => (text ? expandAtlasLoreMacros(text, entry, macros) : text);
  return { ...entry, knowledge: expand(entry.knowledge), graphicPrompt: expand(entry.graphicPrompt) };
}

/** Render one entry's block, or null when it has nothing to say. Pure. */
export function renderAtlasEntryBlock(entry: RenderableEntry): string | null {
  const look = entry.graphicPrompt?.trim();
  const knowledge = entry.knowledge?.trim();
  if (!look && !knowledge) return null;
  const head = [`### ${entry.name}`];
  if (entry.aliases && entry.aliases.length > 0) head.push(`Also called: ${entry.aliases.join(', ')}`);
  if (look) head.push(`Appearance: ${look}`);
  return knowledge ? `${head.join('\n')}\n\n${knowledge}` : head.join('\n');
}

/** Join lore blocks (named first, then recalled) into the one `lore` part; `''` when none. Pure. */
export function joinAtlasLore(...parts: ReadonlyArray<string | null | undefined>): string {
  return parts.map((part) => part?.trim()).filter((part): part is string => !!part).join('\n\n');
}

/**
 * An entry's block cut to fit `maxTokens`: its head (name, aliases,
 * appearance) whole and its knowledge cut at a word boundary, marked with
 * {@link ATLAS_LORE_CUT_MARK}. Null when even the head does not fit. Pure.
 */
export function cutAtlasEntryBlock(
  entry: RenderableEntry,
  maxTokens: number,
  count: (text: string) => number,
): string | null {
  const knowledge = entry.knowledge?.trim();
  const head = renderAtlasEntryBlock({ ...entry, knowledge: null });
  if (!knowledge) return head && count(head) <= maxTokens ? head : null;
  const room = maxTokens - (head ? count(head) : count(`### ${entry.name}`));
  if (room <= 0) return null;
  let chars = Math.floor(knowledge.length * Math.min(1, room / Math.max(1, count(knowledge))));
  for (let attempt = 0; attempt < 6 && chars > 0; attempt++) {
    const slice = knowledge.slice(0, chars);
    const lastSpace = slice.search(/\s\S*$/);
    const cut = (lastSpace > chars / 2 ? slice.slice(0, lastSpace) : slice).trimEnd();
    const block = renderAtlasEntryBlock({ ...entry, knowledge: `${cut}${ATLAS_LORE_CUT_MARK}` });
    if (block && count(block) <= maxTokens) return block;
    chars = Math.floor(chars * 0.85);
  }
  return null;
}

/** One entry's place in a turn's lore, for the debug record. */
export interface AtlasLoreDebugEntry {
  name: string;
  tokens: number;
  /** True when the knowledge was cut to fit. */
  cut: boolean;
  /** Told because it is always on, not because it was named. */
  alwaysOn?: true;
}

/**
 * Pack entries (in order) into `budgetTokens`, at most `maxBlocks` of them:
 * the named entries in scan order (at most {@link ATLAS_LORE_MAX_NAMED}), or
 * the always-on entries (no count cap). Pure.
 */
export function packNamedAtlasEntries(
  entries: ReadonlyArray<RenderableEntry>,
  budgetTokens: number,
  count: (text: string) => number,
  maxBlocks: number = ATLAS_LORE_MAX_NAMED,
): { content: string; tokens: number; told: AtlasLoreDebugEntry[]; leftOut: string[] } {
  const blocks: string[] = [];
  const told: AtlasLoreDebugEntry[] = [];
  const leftOut: string[] = [];
  let tokens = 0;
  for (const entry of entries) {
    const whole = renderAtlasEntryBlock(entry);
    if (!whole) continue;
    if (blocks.length >= maxBlocks) {
      leftOut.push(entry.name);
      continue;
    }
    const left = budgetTokens - tokens;
    let block: string | null = whole;
    let cut = false;
    if (count(whole) > left) {
      block = left >= ATLAS_LORE_MIN_CUT_TOKENS ? cutAtlasEntryBlock(entry, left, count) : null;
      cut = true;
    }
    if (!block) {
      leftOut.push(entry.name);
      continue;
    }
    const blockTokens = count(block);
    blocks.push(block);
    tokens += blockTokens;
    told.push({ name: entry.name, tokens: blockTokens, cut });
  }
  return { content: blocks.join('\n\n'), tokens, told, leftOut };
}

/** A recalled entry, rendered both ways; the packer picks what fits. */
export interface AtlasRecallBlock {
  entryId: string;
  name: string;
  /** The whole entry. */
  full: string;
  /** The entry's head with only the passage that matched; null when the passage holds no knowledge. */
  excerpt: string | null;
}

/**
 * Resolves a search hit under `Atlas/` to an entry of the character's pool.
 * Null for a file that is not a reachable live entry (shadowed, archived, a
 * note, a picture), for one with nothing to say, and for one already named
 * this turn.
 */
export interface AtlasRecallSource {
  resolve(hit: { mountPointId: string; relativePath: string; content: string }): AtlasRecallBlock | null;
}

/**
 * The least similarity at which an entry is recalled without being named.
 * Higher than Knowledge's floor (0.3): an entry is short and is given whole,
 * so a loose match costs more than a pointer to a file does, and a named
 * entry needs no help from here. A caller's own floor wins when it is higher.
 */
export const ATLAS_RECALL_MIN_SCORE = 0.4;

/** The path prefix the relevant search is scoped to. */
export const ATLAS_RECALL_PATH_PREFIX = `${ATLAS_FOLDER}/`;

const pathKey = (mountPointId: string, relativePath: string) => `${mountPointId}::${relativePath.toLowerCase()}`;

/** The knowledge in an indexed passage: frontmatter (when the passage opens the file) stripped. */
function passageKnowledge(content: string): string | null {
  const text = (content ?? '').replace(/\r\n/g, '\n');
  try {
    const parsed = parseFrontmatter(text);
    return atlasKnowledgeOfBody(parsed.data ? text.slice(parsed.bodyStartOffset) : text);
  } catch {
    return atlasKnowledgeOfBody(text);
  }
}

/**
 * The recall source over a pool, skipping the entries in `toldIds`; with
 * `macros`, an entry's text and the matched passage are macro-expanded
 * ({@link expandAtlasLoreMacros}). Pure.
 */
export function atlasRecallSourceFor(
  entries: ReadonlyArray<PooledAtlasEntry>,
  toldIds: ReadonlySet<string>,
  macros?: AtlasLoreMacros,
): AtlasRecallSource {
  const byPath = new Map<string, PooledAtlasEntry>();
  for (const entry of entries) {
    const relativePath = atlasEntryPath(entry);
    if (relativePath) byPath.set(pathKey(entry.mountPointId, relativePath), entry);
  }
  return {
    resolve(hit) {
      const stored = byPath.get(pathKey(hit.mountPointId, hit.relativePath));
      if (!stored || toldIds.has(stored.id)) return null;
      const entry = withLoreMacros(stored, macros);
      const full = renderAtlasEntryBlock(entry);
      if (!full) return null;
      const raw = passageKnowledge(hit.content);
      const passage = raw && macros ? expandAtlasLoreMacros(raw, stored, macros) : raw;
      return {
        entryId: entry.id,
        name: entry.name,
        full,
        excerpt: passage ? renderAtlasEntryBlock({ ...entry, knowledge: passage }) : null,
      };
    },
  };
}

/** What the first-turn test reads of a stored event. */
export interface AtlasHistoryEvent {
  id?: string;
  type?: string;
  role?: string;
  content?: string;
  systemSender?: string | null;
  systemKind?: string | null;
  participantId?: string | null;
}

/**
 * True when the responding seat has not yet spoken under the current
 * scenario: no persisted spoken ASSISTANT line of theirs after the latest Host
 * row whose `systemKind` is `scenario` or `scenario-change` (or in the whole
 * chat when there is no such row). Lines in `regenerationOfMessageIds` are
 * ignored, so a swipe of a first line is still a first turn. Without a
 * responding participant, any ASSISTANT line counts. Pure.
 */
export function isFirstTurnUnderScenario(input: {
  events: ReadonlyArray<AtlasHistoryEvent>;
  respondingParticipantId?: string | null;
  regenerationOfMessageIds?: readonly string[] | null;
}): boolean {
  const { events } = input;
  const ignored = new Set(input.regenerationOfMessageIds ?? []);
  let start = 0;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (isHostScenarioPost(e)) {
      start = i + 1;
      break;
    }
  }
  for (let i = start; i < events.length; i++) {
    const e = events[i];
    if (e.id && ignored.has(e.id)) continue;
    if ((e.role || '').toUpperCase() !== 'ASSISTANT') continue;
    if (input.respondingParticipantId && e.participantId !== input.respondingParticipantId) continue;
    if (spokenText(e)) return false;
  }
  return true;
}

export interface BuildNamedAtlasLoreInput {
  chat: { id: string; projectId?: string | null; scenarioText?: string | null; participants?: ChatParticipantBase[] | null };
  characterId: string;
  respondingParticipantId?: string | null;
  /** The recent window, oldest first (`recentSpokenLines`). */
  recentLines: Promise<ReadonlyArray<{ content: string }>> | ReadonlyArray<{ content: string }>;
  /** The chat's stored events, oldest first (the shared transcript). */
  loadEvents: () => Promise<ReadonlyArray<AtlasHistoryEvent>>;
  regenerationOfMessageIds?: readonly string[] | null;
  /** The workspace's characters (shared with the referent ledger). */
  workspaceCharacters: Promise<ReadonlyArray<{ id?: string; name: string; aliases?: readonly string[] | null }>>;
  /** Who `{{char}}` / `{{user}}` in an entry's text name ({@link expandAtlasLoreMacros}). */
  macros: AtlasLoreMacros;
  /** What the named entries may spend: the turn's knowledge budget. */
  budgetTokens: number;
  provider: Provider;
  repos: Pick<RepositoryContainer, 'characters'> & Partial<Pick<RepositoryContainer, 'projects'>>;
}

/** The always-on and named half of a turn's lore, and the door for the recalled half. */
export interface NamedAtlasLore {
  /** The always-on entries' blocks, then the named entries'; `''` when there are none. */
  content: string;
  tokens: number;
  told: AtlasLoreDebugEntry[];
  /** For the relevant search; null when the character reaches no entry. */
  recall: AtlasRecallSource | null;
}

const NO_LORE: NamedAtlasLore = { content: '', tokens: 0, told: [], recall: null };

/** The always-on and named entries for one character's turn. Never throws. */
export async function buildNamedAtlasLore(input: BuildNamedAtlasLoreInput): Promise<NamedAtlasLore> {
  const { chat, characterId } = input;
  try {
    const pool = await loadAtlasPool(input.repos, { characterId, projectId: chat.projectId ?? null });
    if (pool.entries.length === 0) return NO_LORE;

    const [recent, people] = await Promise.all([input.recentLines, input.workspaceCharacters]);
    const texts = [...recent].reverse().map((line) => line.content);
    let scenarioInScan = false;
    if (chat.scenarioText?.trim()) {
      const events = await input.loadEvents();
      scenarioInScan = isFirstTurnUnderScenario({
        events,
        respondingParticipantId: input.respondingParticipantId,
        regenerationOfMessageIds: input.regenerationOfMessageIds,
      });
      if (scenarioInScan) texts.push(chat.scenarioText);
    }

    // The room as the responding seat knows it: every seat's outward names are
    // people's, whoever is behind them.
    const cast = chat.participants?.length
      ? await loadOutwardCast(
          { id: chat.id, participants: chat.participants },
          input.respondingParticipantId ? seatViewer(input.respondingParticipantId) : ROOM_VIEWER,
          { characters: people.filter(isOutwardSubject), charactersOnly: true },
        )
      : null;
    logger.debug('[AtlasLore] Person terms from the workspace and the cast', {
      chatId: chat.id,
      people: people.length,
      seats: cast?.seated().length ?? 0,
    });
    const matcher = buildAtlasMatcher(pool.entries, { excludeTerms: personTerms(people, { cast }) });
    const count = (text: string) => estimateTokens(text, input.provider);
    const budget = Math.max(0, input.budgetTokens);

    // Macros are expanded as the entries are packed (render time), never in
    // the pool or the store; the matcher reads names and aliases as stored.
    const render = (entry: PooledAtlasEntry) => withLoreMacros(entry, input.macros);

    // Always-on entries first, every turn, from the same budget.
    const alwaysOn = pool.entries.filter((entry) => entry.alwaysOn);
    const alwaysOnIds = new Set(alwaysOn.map((entry) => entry.id));
    const standing = packNamedAtlasEntries(alwaysOn.map(render), budget, count, Number.POSITIVE_INFINITY);

    const named = findNamedEntries(texts, matcher).filter((hit) => !alwaysOnIds.has(hit.entry.id));
    const packed = packNamedAtlasEntries(
      named.map((hit) => render(hit.entry)),
      Math.max(0, budget - standing.tokens),
      count,
    );
    // Found by their names and put into the prompt: a file's text that nobody asked for. An
    // entry that is always on is no search result, and is left out of this on purpose.
    const toldNames = new Set(packed.told.map((entry) => entry.name));
    await noteAtlasText(named.flatMap((hit) => (toldNames.has(hit.entry.name) ? [hit.entry] : [])), 'atlas lore');
    if (alwaysOn.length > 0) {
      logger.debug('[AtlasLore] Packed the always-on entries', {
        chatId: chat.id,
        characterId,
        alwaysOn: alwaysOn.length,
        told: standing.told,
        leftOut: standing.leftOut,
        tokens: standing.tokens,
        budgetTokens: input.budgetTokens,
        op: 'always-on-lore',
        context: 'atlas',
      });
    }
    logger.debug('[AtlasLore] Packed the named entries', {
      chatId: chat.id,
      characterId,
      poolEntries: pool.entries.length,
      texts: texts.length,
      terms: matcher?.termCount ?? 0,
      hits: named.length,
      told: packed.told,
      leftOut: packed.leftOut,
      tokens: packed.tokens,
      budgetTokens: input.budgetTokens,
      scenarioInScan,
      macroCharacter: input.macros.characterName,
      op: 'named-lore',
      context: 'atlas',
    });
    return {
      content: joinAtlasLore(standing.content, packed.content),
      tokens: standing.tokens + packed.tokens,
      told: [...standing.told.map((entry) => ({ ...entry, alwaysOn: true as const })), ...packed.told],
      // Every always-on and named entry is spoken for, told or not: one left
      // out for room must not come back through the relevant search.
      recall: atlasRecallSourceFor(
        pool.entries,
        new Set([...alwaysOnIds, ...named.map((hit) => hit.entry.id)]),
        input.macros,
      ),
    };
  } catch (error) {
    logger.warn('[AtlasLore] Failed to build the named entries; turn continues', {
      chatId: chat.id,
      characterId,
      context: 'atlas',
      error: getErrorMessage(error),
    });
    return NO_LORE;
  }
}
