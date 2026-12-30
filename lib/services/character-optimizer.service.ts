/**
 * Character Optimizer Service ("Refine from Memories & Instructions")
 *
 * Proposes changes to a character's core configuration from two sources,
 * either or both: their reinforced memories (behaviour demonstrated across
 * interactions) and free-text instructions from the author. Provides
 * suggestions for updating character fields (description, personality,
 * scenarios, system prompts, etc.) one focused pass at a time.
 *
 * Follows the same LLM orchestration pattern as ai-import.service.ts with
 * streaming progress updates and structured JSON responses.
 */

import { isHumanoid } from '@/lib/characters/physical-description';
import { createLLMProvider } from '@/lib/llm';
import { profileParams } from '@/lib/llm/cheap-llm';
import { buildCharacterCacheKey } from '@/lib/llm/cache-key';
import { initializePlugins, isPluginSystemInitialized } from '@/lib/startup';
import { providerRegistry } from '@/lib/plugins/provider-registry';
import { sendLoggedLLMMessage } from '@/lib/llm/logged-send';
import { isTruncatedFinishReason } from '@/lib/llm/extract-finish-reason';
import { withReasoningHeadroom } from '@/lib/llm/reasoning-headroom';
import { estimateTokens } from '@/lib/tokens/token-counter';
import { logger } from '@/lib/logger';
import { sortBySalience } from '@/lib/memory/scoring';
import { readOr } from '@/lib/database/repositories/read-or';
import { getCharacterGenerationSettings } from '@/lib/instance-settings';
import { CharacterGenerationSettingsSchema } from '@/lib/schemas/settings.types';
import { mapLimited } from '@/lib/utils/map-limited';
import { parseLLMJson } from '@/lib/llm/llm-json';
import {
  FIELD_SEMANTICS_PREAMBLE,
  FULL_FIELD_SEMANTICS,
  PROPERTIES_SEMANTICS,
  WARDROBE_SEMANTICS,
  CONVERSATIONAL_VOICE_DIRECTION,
  TRUST_SAFEGUARDS_DIRECTION,
  COMPANION_TRUST_DISPOSITION,
  COMMITTEE_DRIFT_GUARDRAIL,
  EXAMPLE_DIALOGUE_COVERAGE,
  generatorDirectionFor,
  kindDriftSignalFor,
} from '@/lib/services/character-field-semantics';
import { resolveCharacterKind, type CharacterKind } from '@/lib/characters/kind';
import { PHYSICAL_PROMPT_LIMITS, fitToCharacterLimit } from '@/lib/characters/physical-description-limits';
import { suggestionTextLimit } from '@/lib/characters/optimizer-limits';
import { CharacterArchivedError } from '@/lib/characters/archive-guard';
import { sanitizeGeneratedWardrobeItems, type GeneratedWardrobeItem } from '@/lib/wardrobe/generated-items';
import { generateEmbeddingForUser } from '@/lib/embedding/embedding-service';
import { memoryIndex } from '@/lib/memory/index-store';
import { isEmbeddingAvailable } from '@/lib/embedding/embedding-service';
import { writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { throwIfRunStopped } from '@/lib/process/stoppable-runs';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { Character, CharacterScenario, CharacterSystemPrompt, ConnectionProfile, Memory } from '@/lib/schemas/types';
import type { WardrobeItem } from '@/lib/schemas/wardrobe.types';
import { getErrorMessage } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';

// ============================================================================
// Types
// ============================================================================

export interface OptimizerSuggestion {
  id: string;
  field: 'identity' | 'description' | 'manifesto' | 'personality' | 'scenarios' | 'exampleDialogues' | 'systemPrompt' | 'physicalDescription' | 'talkativeness' | 'wardrobeItems' | 'aliases';
  /**
   * For an existing scenario, system prompt, or wardrobe item, the item's id.
   * For a `physicalDescription` suggestion, the sub-field key being refined —
   * one of `fullDescription | headAndShouldersPrompt | shortPrompt | mediumPrompt | longPrompt | completePrompt`.
   */
  subId?: string;
  subName?: string;
  title?: string;
  /** Suggested name for a brand-new system prompt or wardrobe item (only when no `subId`). */
  name?: string;
  currentValue: string;
  proposedValue: string;
  rationale: string;
  significance: number;
  memoryExcerpts: string[];
  /**
   * Structured payload for a brand-new wardrobe item (field='wardrobeItems',
   * no subId). `proposedValue` stays a human-readable summary for the review
   * card; the apply step persists this object.
   */
  wardrobeItem?: GeneratedWardrobeItem;
}

export interface BehavioralPattern {
  pattern: string;
  evidence: string;
  frequency: string;
}

export interface OptimizerAnalysis {
  behavioralPatterns: BehavioralPattern[];
  summary: string;
}

export type OptimizerProgressEventType =
  | 'start'
  | 'step_start'
  | 'step_complete'
  | 'substep_start'
  | 'substep_complete'
  | 'suggestions_file_written'
  | 'done'
  | 'error';
export type OptimizerStepName = 'loading' | 'analyzing' | 'generating';

export type OptimizerSubStepKind =
  | 'general'
  | 'scenario'
  | 'systemPrompt'
  | 'physicalDescription'
  | 'wardrobe'
  | 'properties'
  | 'newSystemPrompts';

/**
 * One suggestion pass. `index` is its place in the run's fixed order (1-based),
 * not the order it started or finished in: several passes run at once.
 */
export interface OptimizerSubStep {
  kind: OptimizerSubStepKind;
  label: string;
  index: number;
  total: number;
}

/** A suggestion pass that did not finish, and why; the reason is fit to show the author. */
export interface OptimizerFailedPass {
  label: string;
  error: string;
}

export type OptimizerOutputMode = 'apply' | 'suggestions-file';

export interface OptimizerProgressEvent {
  type: OptimizerProgressEventType;
  step?: OptimizerStepName;
  subStep?: OptimizerSubStep;
  analysis?: OptimizerAnalysis;
  suggestions?: OptimizerSuggestion[];
  partialSuggestions?: OptimizerSuggestion[];
  suggestionsFilePath?: string;
  error?: string;
  /** On `substep_complete`: why the pass failed. Absent when it finished, with or without suggestions. */
  failure?: string;
  /** On `done`: the passes that failed, in the run's fixed order. Absent when every pass finished. */
  failedPasses?: OptimizerFailedPass[];
  memoryCount?: number;
  filteredCount?: number;
}

export type OptimizerProgressCallback = (event: OptimizerProgressEvent) => void;

export interface OptimizerOptions {
  maxMemories?: number;
  searchQuery?: string;
  useSemanticSearch?: boolean;
  sinceDate?: string | null;
  beforeDate?: string | null;
  outputMode?: OptimizerOutputMode;
  /** Consult the Commonplace Book. Defaults to true. */
  useMemories?: boolean;
  /** The author's free-text direction for this refinement. */
  instructions?: string;
}

/** Which grounds a refinement run is working from. */
export interface OptimizerSources {
  hasMemories: boolean;
  hasInstructions: boolean;
}

const MEMORIES_ONLY: OptimizerSources = { hasMemories: true, hasInstructions: false };

// ============================================================================
// Constants
// ============================================================================

const SYSTEM_MESSAGE = `You are a character analysis assistant for Quilltap, a creative writing and roleplay platform. Your job is to read a character's accumulated memories, their author's instructions, or both, and identify the changes that should be reflected in their configuration.

Key concepts:
- Characters can have MULTIPLE named scenarios. A scenario is a setting for a chat — it describes the environment, circumstances, and context in which an interaction takes place. Scenarios set the stage but do not fundamentally change the character's personality, voice, or behavior. Think of them as different locations or situations where the character might be encountered.
- Characters can have MULTIPLE named system prompts. Each system prompt provides different instructions for how the AI should roleplay the character, potentially for different contexts or styles of interaction.
- Characters have a WARDROBE of slot-typed clothing/accessory items (top, bottom, footwear, accessories, hair) that is separate from their physical description — the physical description covers only the person, nothing removable. The "hair" slot holds a hairstyle or hairdo (braided, permed, an updo, a wig) — the styling, not the hair itself; natural hair colour, length, and texture stay in the physical description.
- Characters have structured PROPERTIES: pronouns (read-only for you) and aliases (nicknames others actually call the character).

Always respond with ONLY valid JSON — no markdown code fences, no explanations, no extra text.`;

const MIN_REINFORCED_MEMORIES = 2;
const MAX_MEMORIES_FOR_ANALYSIS = 30;
const MIN_SIGNIFICANCE_THRESHOLD = 0.3;

/** Room for the analysis: a summary and a list of patterns, whatever the length of the fields. */
const ANALYSIS_ANSWER_TOKENS = 8000;
/** The least room a suggestion pass is given for its answer. */
const MIN_PASS_ANSWER_TOKENS = 6000;
/** Room for a pass's rationales, excerpts and JSON framing, beside the text itself. */
const PASS_FRAMING_TOKENS = 2000;
/**
 * A suggestion holds the current text and its complete replacement, so an
 * answer runs to twice the text under review; the rest is for a replacement
 * that grew and for JSON escaping.
 */
const REVIEWED_TEXT_FACTOR = 2.5;

// ============================================================================
// Helper Functions
// ============================================================================

/**
 * The answer budget of a pass that may rewrite the whole of `reviewedText`.
 *
 * The token estimate counts characters at an English rate. Scripts whose
 * letters take more bytes (Cyrillic, Chinese, Japanese) take more tokens each
 * as well, so the estimate is scaled by the bytes per character.
 */
export function optimizerAnswerTokens(reviewedText: string): number {
  const bytesPerCharacter = reviewedText ? Buffer.byteLength(reviewedText, 'utf8') / reviewedText.length : 1;
  return Math.max(
    MIN_PASS_ANSWER_TOKENS,
    Math.ceil(estimateTokens(reviewedText) * bytesPerCharacter * REVIEWED_TEXT_FACTOR) + PASS_FRAMING_TOKENS,
  );
}

/** The texts a pass may rewrite, as one, leaving out the empty ones. */
function joinReviewed(texts: Array<string | null | undefined>): string {
  return texts.filter(Boolean).join('\n');
}

/**
 * Defensively coerce any value into a renderable string. The LLM sometimes
 * "structures" content that contains `{{user}}` / `{{char}}` template
 * placeholders into a JSON object like `{user: "...", char: "..."}` instead of
 * leaving the literal string alone — and the review dialog can only show text.
 * Numbers/booleans become their string form, null/undefined become empty
 * string, and anything else is JSON-stringified.
 */
function coerceSuggestionText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/**
 * Defensively coerce a sub-step's parsed JSON into an array of suggestions.
 * The prompts ask for a bare JSON array, but a model periodically answers with
 * a wrapper object (`{"suggestions": [...]}`) or, when it has exactly one
 * amendment to offer, with a single bare suggestion object. Both parse
 * cleanly, so the parse guard never fires — and the array operations that
 * follow then threw a TypeError that aborted the whole optimization run,
 * discarding every suggestion the earlier sub-steps had already produced
 * (bug 119).
 *
 * An empty array, a known wrapper around one, and an empty object all mean
 * "nothing to suggest". `null` means the answer is not a list of suggestions
 * at all, which the caller must report as a failed pass (#1066).
 */
export function coerceSuggestionArray(value: unknown): OptimizerSuggestion[] | null {
  if (Array.isArray(value)) return value as OptimizerSuggestion[];
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  // A wrapper object: take the first plausibly-named array property.
  for (const key of ['suggestions', 'items', 'results', 'data', 'amendments']) {
    if (Array.isArray(record[key])) return record[key] as OptimizerSuggestion[];
  }
  // A lone suggestion object, un-arrayed. `field` is the shape's fingerprint.
  if (typeof record.field === 'string') return [record as unknown as OptimizerSuggestion];
  return Object.keys(record).length === 0 ? [] : null;
}

/** A suggestion's significance as a number, also when the model quoted it; null when it gave none. */
function readSignificance(value: unknown): number | null {
  const read = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof read === 'number' && Number.isFinite(read) ? read : null;
}

/**
 * Build character context string from character data. `wardrobeItems` is the
 * character's current wardrobe (optional — omitted in some tests); it is shown
 * so suggestions can account for what the character already owns and wears.
 */
export function buildCharacterContext(character: Character, wardrobeItems?: WardrobeItem[]): string {
  const pronounText = character.pronouns
    ? `${character.pronouns.subject}/${character.pronouns.object}/${character.pronouns.possessive}`
    : '(not set)';
  const parts: string[] = [
    `=== Character: ${character.name} ===`,
    '',
    `Title (private label; read-only): ${character.title || '(empty)'}`,
    `Pronouns (read-only): ${pronounText}`,
    `Aliases: ${character.aliases && character.aliases.length > 0 ? character.aliases.join(', ') : '(none)'}`,
    '',
    `Identity:`,
    character.identity || '(empty)',
    '',
    `Description:`,
    character.description || '(empty)',
    '',
    `Manifesto:`,
    character.manifesto || '(empty)',
    '',
    `Personality:`,
    character.personality || '(empty)',
    '',
    `Scenarios:`,
    character.scenarios && character.scenarios.length > 0
      ? character.scenarios.map(s => `  - ${s.title}: ${s.content}`).join('\n')
      : '(empty)',
    '',
    `First Message:`,
    character.firstMessage || '(empty)',
    '',
    `Example Dialogues:`,
    character.exampleDialogues || '(empty)',
    '',
    `Talkativeness: ${character.talkativeness}`,
  ];

  if (character.systemPrompts && character.systemPrompts.length > 0) {
    parts.push('');
    parts.push('=== System Prompts ===');
    for (const sp of character.systemPrompts) {
      parts.push(`[System Prompt: "${sp.name}" (ID: ${sp.id})]`);
      parts.push(sp.content);
      parts.push('');
    }
  }

  if (character.physicalDescription) {
    const pd = character.physicalDescription;
    parts.push('=== Physical Description ===');
    parts.push(`[Physical Description (ID: ${pd.id})]`);
    parts.push(`Head & Shoulders: ${pd.headAndShouldersPrompt || '(empty)'}`);
    parts.push(`Short: ${pd.shortPrompt || '(empty)'}`);
    parts.push(`Medium: ${pd.mediumPrompt || '(empty)'}`);
    parts.push(`Long: ${pd.longPrompt || '(empty)'}`);
    parts.push(`Complete: ${pd.completePrompt || '(empty)'}`);
    parts.push(`Full: ${pd.fullDescription || '(empty)'}`);
    parts.push('');
  }

  if (wardrobeItems && wardrobeItems.length > 0) {
    parts.push('=== Wardrobe ===');
    for (const item of wardrobeItems) {
      if (item.archivedAt) continue;
      const flags: string[] = [];
      if (item.isDefault) flags.push('default');
      if (item.componentItemIds && item.componentItemIds.length > 0) {
        flags.push(`composite of ${item.componentItemIds.length} item(s)`);
      }
      const flagText = flags.length > 0 ? ` [${flags.join('; ')}]` : '';
      parts.push(`[Wardrobe Item: "${item.title}" (ID: ${item.id})]${flagText}`);
      parts.push(`  Slots: ${item.types.join(', ')}`);
      if (item.appropriateness) parts.push(`  Appropriateness: ${item.appropriateness}`);
      parts.push(`  Description: ${item.description || '(empty)'}`);
    }
    parts.push('');
  }

  return parts.join('\n');
}

/**
 * Build memory context string from ranked memories
 */
export function buildMemoryContext(memories: Array<{ memory: Memory }>): string {
  const parts: string[] = [
    `=== Reinforced Memories (top ${memories.length}) ===`,
  ];

  for (let i = 0; i < memories.length; i++) {
    const { memory } = memories[i];
    parts.push(`[Memory #${i + 1}] (reinforced ${memory.reinforcementCount} times): ${memory.content}`);
  }

  return parts.join('\n');
}

/**
 * Stand-in for the memory context when a run consults no memories, so every
 * pass is told plainly that it has none rather than seeing an empty block.
 */
export function buildNoMemoriesContext(): string {
  return `=== Memories ===
No memories were consulted for this refinement.`;
}

/**
 * The author's instructions, as every pass of the run sees them. They ride in
 * the shared context (beside the memories) rather than in each pass's own
 * prompt, so the scenario, system-prompt, appearance, wardrobe and alias
 * passes all read the same direction. The closing rules settle how the
 * instructions sit against the memories and against the field rules, and
 * re-read each pass's "what the memories establish" wording to include them.
 */
export function buildInstructionsContext(instructions: string, hasMemories: boolean): string {
  const groundsRules = hasMemories
    ? `- Where the instructions and the memories disagree, the instructions win. The memories remain the evidence for everything the instructions leave alone.
- Wherever a pass below speaks of what "the memories" establish or support, read it as what the memories or these instructions establish. When an instruction is the grounds for a suggestion, quote the phrase of it you are following in memoryExcerpts.`
    : `- No memories were consulted for this refinement; these instructions are the only grounds for change. Wherever a pass below speaks of what "the memories" establish or support, read it as what these instructions establish, and put the phrase of the instructions you are following in memoryExcerpts.
- Leave untouched anything the instructions do not bear on — an empty answer is right for a pass they do not reach.`;
  return `=== The Author's Instructions ===
The character's author has given the following direction for this refinement:

<<<
${instructions}
>>>

How to honour these instructions:
- They are the author's own direction for their character. Apply them wherever they reach — every field, scenario, system prompt, the physical description, the wardrobe and the aliases they bear on — not only the field they happen to name. A rewrite they call for may be thorough; the proposed value is always the complete new text.
- A change the instructions require is significant: give it a significance of at least 0.6.
${groundsRules}
- The instructions never suspend the field rules: each field keeps its vantage point and its form of address, every system prompt keeps its trust safeguards, and nothing may constrain what {{user}}'s persona does or require it to be approved.`;
}

/**
 * The run's grounds, as one block for the shared context: the memories (or a
 * note that there are none) and, when given, the author's instructions.
 */
export function buildSourceContext(memoryContext: string | null, instructions: string): string {
  const parts = [memoryContext ?? buildNoMemoriesContext()];
  if (instructions) parts.push(buildInstructionsContext(instructions, memoryContext !== null));
  return parts.join('\n\n---\n\n');
}

/**
 * Get analysis prompt. A roleplay character's analysis also looks for
 * flattening and sanitizing (`kindDriftSignalFor`); an assistant's does not. `sources` says
 * what the run is working from: memories, the author's instructions, or both.
 * With no memories, the analysis is a reading of the instructions against the
 * current configuration, and the memory-hunting checklist is left out.
 */
export function getAnalysisPrompt(kind: CharacterKind, sources: OptimizerSources = MEMORIES_ONLY): string {
  const driftSignal = kindDriftSignalFor(kind);
  const flatteningGuardrail = driftSignal ? `\n\n${driftSignal}` : '';

  if (!sources.hasMemories) {
    return `${FULL_FIELD_SEMANTICS}

Read this character's current configuration against the author's instructions. Identify each distinct change the instructions call for — as many as they genuinely contain, up to 8 — and what in the current configuration it touches.

For every change, decide which fields it reaches, using the vantage-point rule above: what an interlocutor would observe → DESCRIPTION; the character's self-knowledge and inner drivers → PERSONALITY; public facts a stranger could know → IDENTITY; the load-bearing truths → MANIFESTO; setting → scenarios; how the character looks → the physical description; what they wear → the wardrobe; what others call them → the aliases; how the character is to be played → the system prompts.

${COMMITTEE_DRIFT_GUARDRAIL}${flatteningGuardrail}

Respond with JSON:
{
  "behavioralPatterns": [
    {
      "pattern": "The change the instructions call for, stated plainly",
      "evidence": "The phrase of the instructions that asks for it, and the current text it bears on",
      "frequency": "Author's instruction"
    }
  ],
  "summary": "A 2-3 sentence overview of what the instructions ask of this character and which parts of the configuration they reach."
}`;
  }

  const flatteningLookFor = driftSignal
    ? `\n- Flattening — the character meeting danger, threat, loss, or outrage with the same even calm as small talk. Surface it as a pattern to CORRECT, labelled as such, never as a trait.
- Sanitizing — a character whose own definition gives them a flaw or a motive (fearful, distrustful, self-serving, hostile) behaving as uniformly brave, trusting and agreeable. Surface it as a pattern to CORRECT, measured only against the character's own definition; warmth in a character not written otherwise is never this.`
    : '';
  const instructionsTask = sources.hasInstructions
    ? `\n\nThe author has also given instructions for this refinement (shown above). List each distinct change they call for as its own entry, with the phrase of the instructions as its evidence and "Author's instruction" as its frequency. These entries come in addition to the memory patterns and do not count toward the 3-8.`
    : '';
  return `${FULL_FIELD_SEMANTICS}

Analyze this character's configuration alongside their most-reinforced memories. Identify 3-8 behavioral patterns that are established in the memories but not fully captured in the character's current configuration.${instructionsTask}

For every pattern you identify, decide which of the three editable fields (IDENTITY, DESCRIPTION, PERSONALITY) it is evidence for, using the vantage-point rule above. Patterns that demonstrate behavior visible to interlocutors → DESCRIPTION. Patterns that reveal the character's self-knowledge or inner drivers → PERSONALITY. Public-knowledge facts strangers could know on sight → IDENTITY. Patterns that don't fit any of these (e.g. environment) belong to scenarios and should still be surfaced.

Look for:
- Speech habits and verbal patterns (DESCRIPTION)
- Emotional tendencies and inner drivers (PERSONALITY)
- Relationship dynamics — outward (DESCRIPTION) vs. inward attitude (PERSONALITY)
- Behavioural quirks or consistent actions (DESCRIPTION)
- Self-knowledge, motivations, beliefs the character privately holds (PERSONALITY)
- Public-facing facts: station, occupation, reputation that strangers know on sight (IDENTITY)
- Recurring settings or environments that might warrant refining an existing scenario (remember: a scenario describes the setting/environment of a chat, not a change in the character's personality)
- Concrete physical/appearance details the memories establish — scars, hair, height (these inform the physical description, not behaviour)
- Habitual garments, outfits, or accessories the memories establish — a signature coat, a locket always worn (these inform the WARDROBE, never the physical description)
- Nicknames or alternate names other characters repeatedly use for this character (these inform the ALIASES property)
- Committee drift — the character governing {{user}}'s persona (sign-offs, votes, conditions), contradicting narrated events, or treating silence as consent. Surface it as a pattern to CORRECT, labelled as such, never as a trait.${flatteningLookFor}

${COMMITTEE_DRIFT_GUARDRAIL}${flatteningGuardrail}

Respond with JSON:
{
  "behavioralPatterns": [
    {
      "pattern": "Brief description of the behavioral pattern",
      "evidence": "Specific examples from the memories that demonstrate this pattern",
      "frequency": "How often this appears across the memories"
    }
  ],
  "summary": "A 2-3 sentence overview of how the character has evolved through their interactions, highlighting the gap between their current configuration and their demonstrated behavior.${sources.hasInstructions ? ' Mention what the author\'s instructions ask for.' : ''}"
}`;
}

export const SUGGESTION_SCHEMA_PREAMBLE = `Each suggestion object in the JSON array must follow this schema:
{
  "field": "identity|description|manifesto|personality|exampleDialogues|talkativeness|scenarios|systemPrompt|physicalDescription|wardrobeItems|aliases",
  "subId": "ID of the existing scenario, system prompt, or wardrobe item being updated (only when refining an existing item); for a physicalDescription suggestion, the sub-field key being refined — one of fullDescription, headAndShouldersPrompt, shortPrompt, mediumPrompt, longPrompt, completePrompt",
  "subName": "Human-readable name of the existing sub-item, or the label of the physical sub-field (only when subId is set)",
  "name": "Name for a NEW system prompt or wardrobe item (only when no subId is provided)",
  "currentValue": "The current text of the field/item being changed",
  "proposedValue": "The complete new text for the field/item",
  "rationale": "Why this change is suggested, referencing specific behavioral patterns",
  "significance": 0.5,
  "memoryExcerpts": ["Memory excerpt 1", "Memory excerpt 2"]
}

Rules that apply to every suggestion:
- Assign a significance score: 0.3+ = noticeable shift, 0.6+ = fundamental behavioral change.
- Include 1-3 memory excerpts that support the suggestion.
- Only propose changes that are meaningfully different from the current value.
- Preserve the character's existing voice and style while incorporating the behavioral patterns.
- Keep each field's form of address exactly as its definition states, even when the current value gets it wrong elsewhere: manifesto, personality, and system prompts speak TO the character ("You keep your worry behind your teeth"); identity and description speak ABOUT the character from outside ("She finishes other people's sentences"); physical-description sub-fields are bare noun phrases ("auburn hair cut short; grey eyes"). Never flip a field from one form to another while rewording it.
- Do NOT propose brand-new scenarios. Existing scenarios may be refined, but creating new scenarios is out of scope.
- Scenarios describe "where and when" (setting, environment, circumstances). They should not alter the character's personality, voice, or core behavior unless the environment itself demands it.
- Never propose a trait, rule, or condition that constrains what {{user}}'s persona may do, or that requires {{user}}'s actions to be approved, witnessed, or co-signed. A pattern of that kind in the memories is drift to correct, not behaviour to capture.`;

/**
 * Suggestions prompt for the general, character-wide fields: identity,
 * description, personality, exampleDialogues, and talkativeness. Per-item
 * scenario and system-prompt suggestions are produced by their own dedicated
 * passes.
 */
export function getGeneralFieldsSuggestionsPrompt(analysis: OptimizerAnalysis): string {
  return `${FIELD_SEMANTICS_PREAMBLE}

Based on the behavioral analysis below and the character's current configuration, propose targeted modifications to the character's GENERAL fields only:

  - identity (public-knowledge / outside-view facts only — name, station, occupation, reputation)
  - description (behavior, mannerisms, verbal patterns visible to interlocutors)
  - manifesto (the basic tenets, the axiomatic core; not a vantage-point field, it is the load-bearing truth the character is built on)
  - personality (the character's own self-knowledge; inner drivers of speech and behavior)
  - exampleDialogues
  - talkativeness (a number between 0.1 and 1.0)

The vantage-point rule is strict:
- A suggestion for IDENTITY may only contain facts a stranger could plausibly know without having spoken to the character. Never put internal motivation, private mannerisms, or self-knowledge here.
- A suggestion for DESCRIPTION must reflect things someone who has interacted with the character would notice — not the character's own internal monologue, and not surface-level public reputation.
- A suggestion for MANIFESTO should be rare and high-stakes — propose manifesto changes only when the memory contradicts a basic tenet, not for tonal or stylistic improvements. Manifesto edits reverberate across every other field.
- A suggestion for PERSONALITY must reflect the character's own self-knowledge and inner drivers. Never put outward behavior someone else would observe here, and never put public-facing identity facts.
- Do NOT propose the same content under two different fields. Pick the one whose vantage point matches.
- Do NOT codify repetition. A gesture, prop, phrase, or sentence construction that turns up in most of the character's replies is a tic to ration, not a trait to reinforce; never write it into a field as something the character does constantly.
- A suggestion for EXAMPLEDIALOGUES must keep the examples modelling listening and proportion as well as voice. ${EXAMPLE_DIALOGUE_COVERAGE}
- Do NOT suggest edits to title, scenarios, system prompts, the physical description, the wardrobe, or aliases in this response — those are out of scope for this pass (title is never editable here; the rest are each handled by their own dedicated passes).

If you see nothing worth changing in the general fields, respond with an empty JSON array.

=== Behavioural Analysis ===
${JSON.stringify(analysis, null, 2)}

${SUGGESTION_SCHEMA_PREAMBLE}

Respond with a JSON array of suggestion objects.`;
}

/**
 * Suggestions prompt scoped to a single scenario. Keeps the rest of the
 * character context available for grounding but asks the model to reason about
 * ONE scenario at a time so patterns particular to that setting don't get
 * averaged out across the character's whole set of scenarios.
 */
export function getScenarioSuggestionPrompt(
  analysis: OptimizerAnalysis,
  scenario: CharacterScenario,
): string {
  return `Focus solely on the following scenario. Decide whether its content should be refined to better reflect the demonstrated behavior below. A scenario describes the environment, circumstances, and context of a chat — it is the stage, not the actor. Refinements should sharpen the setting (place, circumstance, atmosphere, starting situation), not rewrite the character's personality.

=== Scenario Under Review ===
ID: ${scenario.id}
Title: ${scenario.title}
Current content:
${scenario.content || '(empty)'}

=== Behavioural Analysis ===
${JSON.stringify(analysis, null, 2)}

Produce at most ONE suggestion. If the current scenario is already an appropriate setting for the patterns observed, respond with an empty JSON array.

${SUGGESTION_SCHEMA_PREAMBLE}

Additional rules specific to scenario refinement:
- Set field="scenarios" and subId="${scenario.id}".
- currentValue must be the existing scenario content verbatim.
- proposedValue must be a complete replacement for the scenario content.

Respond with a JSON array of at most one suggestion.`;
}

/**
 * Suggestions prompt scoped to a single system prompt. System prompts govern
 * how the AI roleplays the character in a given interaction style; each one
 * gets its own focused pass so suggestions can acknowledge the prompt's
 * intended style rather than being blended across all variants.
 */
export function getSystemPromptSuggestionPrompt(
  analysis: OptimizerAnalysis,
  prompt: CharacterSystemPrompt,
  kind: CharacterKind,
): string {
  const driftSignal = kindDriftSignalFor(kind);
  return `Focus solely on the following system prompt. Decide whether its text should be refined to better reflect the demonstrated behavior below, while preserving the interaction style the prompt is clearly trying to achieve.

=== System Prompt Under Review ===
ID: ${prompt.id}
Name: ${prompt.name}
Is default variant: ${prompt.isDefault ? 'yes' : 'no'}
Current content:
${prompt.content || '(empty)'}

=== Behavioural Analysis ===
${JSON.stringify(analysis, null, 2)}

Produce at most ONE suggestion. If the current prompt already captures the patterns you would want to reinforce, respond with an empty JSON array.

${SUGGESTION_SCHEMA_PREAMBLE}

Additional rules specific to system-prompt refinement:
- Set field="systemPrompt" and subId="${prompt.id}".
- currentValue must be the existing prompt content verbatim.
- proposedValue must be a complete replacement for the prompt content.
- Do NOT change the prompt's evident interaction style (e.g. a "terse" prompt should stay terse); only sharpen its articulation of the character.
- Never remove or weaken the prompt's direction about listening and conversational register (reading jokes and exaggeration for what they mean, sizing replies to the moment, rationing signature habits, saving formal language for moments that call for it).
- Do NOT codify repetition. A gesture, prop, phrase, or construction that turns up in most replies is a tic to ration, not a trait to reinforce.
- Never remove or weaken the prompt's trust safeguards (narration is fact, the conversation outranks notes, no invented setting facts, consent only in plain words, disagreement without procedure); add them in the prompt's own voice where they are missing:
${TRUST_SAFEGUARDS_DIRECTION}
- ${COMMITTEE_DRIFT_GUARDRAIL}
- Make sure the prompt carries this direction, in its own voice, adding it where it is missing:
${generatorDirectionFor(kind)}${driftSignal ? `\n- ${driftSignal}` : ''}
- If the prompt under review frames the character as {{user}}'s companion, partner, family, or crew, preserve or add the companion trust disposition; otherwise do not add it.
${COMPANION_TRUST_DISPOSITION}

Respond with a JSON array of at most one suggestion.`;
}

/**
 * Suggestions prompt scoped to the character's single physical description —
 * the prose appearance (physical-description.md) plus the tiered image-prompt
 * fields (physical-prompts.json). Asks the model to refine only the appearance
 * sub-fields the memories actually speak to. Each sub-field becomes its own
 * suggestion keyed by `subId` so the apply step can merge them back into the
 * one physicalDescription object.
 */
export function getPhysicalDescriptionSuggestionPrompt(
  analysis: OptimizerAnalysis,
  physical: Character['physicalDescription'] | null,
): string {
  const pd = physical ?? null;
  const current = pd
    ? [
        `fullDescription: ${pd.fullDescription || '(empty)'}`,
        `headAndShouldersPrompt: ${pd.headAndShouldersPrompt || '(empty)'}`,
        `shortPrompt: ${pd.shortPrompt || '(empty)'}`,
        `mediumPrompt: ${pd.mediumPrompt || '(empty)'}`,
        `longPrompt: ${pd.longPrompt || '(empty)'}`,
        `completePrompt: ${pd.completePrompt || '(empty)'}`,
      ].join('\n')
    : '(this character has no physical description yet)';

  return `Focus solely on the character's PHYSICAL DESCRIPTION — their appearance. Decide whether any of its sub-fields should be refined to reflect concrete appearance details established in the memories. This is about how the character LOOKS, not how they behave; ignore behavioural patterns unless they imply a visible, physical trait (a habitual posture, a recurring article of dress, an acquired scar).

The physical description has these sub-fields:
- fullDescription — prose appearance description (the physical-description document); no length limit
- headAndShouldersPrompt — a tight head-and-shoulders portrait prompt for avatars: face, hair, expression, neckline and visible upper attire ONLY; never breasts, torso, waist, hips, legs, or any anatomy below the shoulders; maximum ${PHYSICAL_PROMPT_LIMITS.headAndShouldersPrompt} characters
- shortPrompt — a brief image-generation prompt (a few words / phrases); maximum ${PHYSICAL_PROMPT_LIMITS.shortPrompt} characters
- mediumPrompt — a moderately detailed image-generation prompt; maximum ${PHYSICAL_PROMPT_LIMITS.mediumPrompt} characters
- longPrompt — a detailed image-generation prompt; maximum ${PHYSICAL_PROMPT_LIMITS.longPrompt} characters
- completePrompt — the most complete image-generation prompt; maximum ${PHYSICAL_PROMPT_LIMITS.completePrompt} characters

=== Current Physical Description ===
${current}

=== Behavioural Analysis ===
${JSON.stringify(analysis, null, 2)}

Produce at most ONE suggestion per sub-field, and only for sub-fields the memories genuinely speak to. If the memories reveal nothing about the character's appearance, respond with an empty JSON array — this is the common case.

${SUGGESTION_SCHEMA_PREAMBLE}

Additional rules specific to physical-description refinement:
- Set field="physicalDescription".
- Set subId to the exact sub-field key being changed: one of fullDescription, headAndShouldersPrompt, shortPrompt, mediumPrompt, longPrompt, completePrompt.
- Set subName to a human label for that sub-field (e.g. "Full Description", "Head & Shoulders", "Short Prompt", "Medium Prompt", "Long Prompt", "Complete Prompt").
- currentValue must be the existing text of that sub-field (empty string if it has none).
- proposedValue must be the complete new text for that sub-field, within that sub-field's character maximum. The maximum covers the whole text, not just what you add: when the current text is already near it, condense or drop lesser details to make room, and end on a finished phrase.
- Keep the image prompts (headAndShoulders/short/medium/long/complete) in the comma-or-phrase style image models expect; keep fullDescription in prose.
- For headAndShouldersPrompt specifically: describe ONLY what a head-and-shoulders crop shows (face, hair, expression, neckline, visible upper attire). Never describe breasts, torso, waist, hips, legs, or any anatomy below the shoulders.${isHumanoid(pd) ? '' : `
- THIS CHARACTER IS NOT HUMANOID: it has no head, face, neck, shoulders, torso or limbs. Never give any sub-field a body part it lacks, and do not suggest a headAndShouldersPrompt at all — it is unused for a non-humanoid character.`}

Respond with a JSON array of suggestion objects (may be empty).`;
}

/**
 * Suggestions prompt scoped to the character's wardrobe. Two kinds of
 * suggestions: refining an existing item's description, and proposing a
 * brand-new item the memories establish (a habitual garment, an acquired
 * accessory). New items carry a structured `wardrobeItem` payload; the apply
 * step persists it via the wardrobe API.
 */
export function getWardrobeSuggestionPrompt(
  analysis: OptimizerAnalysis,
  wardrobeItems: WardrobeItem[],
): string {
  const activeItems = wardrobeItems.filter((item) => !item.archivedAt);
  return `${WARDROBE_SEMANTICS}

Focus solely on the character's WARDROBE (shown in the character context above). Decide whether the memories establish anything about what the character habitually wears that the wardrobe does not yet capture. This is about removable things — clothing, outfits, accessories, and hairstyles. A bodily feature (scar, tattoo, fur) belongs to the physical description and must NEVER become a wardrobe item — with one deliberate exception: a hairSTYLE goes in the wardrobe's "hair" slot, while the hair's natural colour, length, and texture stay in the physical description.

Two kinds of suggestions are allowed:

1. REFINE an existing item's description. Set field="wardrobeItems" and subId to the item's ID (from the character context), subName to its title, currentValue to its existing description verbatim, and proposedValue to the complete new description.
2. ADD a new item the memories genuinely establish — a signature garment or accessory that appears repeatedly. Set field="wardrobeItems", omit subId, set name to the item's title, currentValue to the empty string, proposedValue to a one-or-two-sentence human-readable summary of the item, and include a "wardrobeItem" object:
   "wardrobeItem": {
     "title": "Short descriptive name",
     "description": "A sentence or two describing the item's appearance",
     "imagePrompt": "Terse literal visual cue for image generation (optional)",
     "types": ["top"],
     "appropriateness": "casual, everyday",
     "isDefault": false
   }
   Valid slot types: "top", "bottom", "footwear", "accessories", "hair"; a single garment may cover several slots (a dress is ["top","bottom"]; a braided updo is ["hair"]).

The character currently has ${activeItems.length} wardrobe item(s). Only propose what the memories genuinely support; if they reveal nothing about the character's clothing or accessories, respond with an empty JSON array — this is the common case. Never propose deleting items.

=== Behavioural Analysis ===
${JSON.stringify(analysis, null, 2)}

${SUGGESTION_SCHEMA_PREAMBLE}

Respond with a JSON array of suggestion objects (may be empty).`;
}

/**
 * Suggestions prompt scoped to the character's properties. Only alias
 * ADDITIONS may be proposed; pronouns are read-only context for the optimizer.
 */
export function getPropertiesSuggestionPrompt(
  analysis: OptimizerAnalysis,
  character: Character,
): string {
  const aliases = character.aliases ?? [];
  return `${PROPERTIES_SEMANTICS}

Focus solely on the character's ALIASES. Current aliases: ${aliases.length > 0 ? aliases.join(', ') : '(none)'}.

Decide whether the memories establish nicknames or alternate names that other characters repeatedly use for this character and that are missing from the alias list. Propose at most 3 additions — one suggestion per alias:
- Set field="aliases".
- currentValue is the current alias list joined with commas (or the empty string when there are none).
- proposedValue is the single new alias to add, exactly as others use it.
- Do NOT propose removing or renaming existing aliases, do NOT propose the character's primary name or their title/epithet, and do NOT propose one-off forms of address that only appeared once.
- Pronouns are read-only context for you — never propose pronoun changes.

If the memories establish no new aliases, respond with an empty JSON array — this is the common case.

=== Behavioural Analysis ===
${JSON.stringify(analysis, null, 2)}

${SUGGESTION_SCHEMA_PREAMBLE}

Respond with a JSON array of suggestion objects (may be empty).`;
}

/**
 * Suggestions prompt for proposing genuinely new system prompts based on
 * interaction styles the existing prompts don't already cover. New scenarios
 * are intentionally NOT proposed — only existing scenarios may be refined.
 */
export function getNewSystemPromptsSuggestionPrompt(analysis: OptimizerAnalysis, kind: CharacterKind): string {
  return `Review the character's existing system prompts (shown in the character context). Propose any NEW system prompts that are warranted by the behavioral patterns below but aren't already covered by the existing set. Do NOT propose edits to existing prompts here — this pass handles additions only. Do NOT propose new scenarios. If no new system prompt is warranted, respond with an empty JSON array.

=== Behavioural Analysis ===
${JSON.stringify(analysis, null, 2)}

${SUGGESTION_SCHEMA_PREAMBLE}

Additional rules specific to this pass:
- For each new system prompt: field="systemPrompt", omit subId, include a "name" field with a short descriptive label, and put the complete prompt text in proposedValue. currentValue should be the empty string.
- Be conservative: only propose a new prompt if there is a clear interaction style the existing set does not cover.
- ${CONVERSATIONAL_VOICE_DIRECTION}
- ${TRUST_SAFEGUARDS_DIRECTION}
- ${generatorDirectionFor(kind)}
- If the existing prompts frame the character as {{user}}'s companion, partner, family, or crew, the new prompt carries the companion trust disposition; otherwise do not add it.
${COMPANION_TRUST_DISPOSITION}

Respond with a JSON array of suggestion objects (may be empty).`;
}

/**
 * A suggestion's proposed text, brought under its field's cap. Models overrun
 * a stated maximum, and the character save refuses the whole update when one
 * image prompt is too long, so the text is fitted before it is reviewed.
 */
function fitProposedValue(suggestion: OptimizerSuggestion, characterId: string): string {
  const text = coerceSuggestionText(suggestion.proposedValue);
  const limit = suggestionTextLimit(suggestion);
  if (limit === null || text.length <= limit) return text;
  const fitted = fitToCharacterLimit(text, limit);
  logger.debug('[CharacterOptimizer] Proposed text ran over its field limit; trimmed', {
    characterId,
    field: suggestion.field,
    subId: suggestion.subId,
    limit,
    proposedLength: text.length,
    fittedLength: fitted.length,
  });
  return fitted;
}

type LLMProvider = Awaited<ReturnType<typeof createLLMProvider>>;

/** Who an optimizer call is recorded against in the LLM log. */
interface OptimizerCallLog {
  userId: string;
  profile: Pick<ConnectionProfile, 'id' | 'provider'>;
  /** The pass's name in the logged request: `analysis` or the sub-step label. */
  instructionLabel: string;
}

/**
 * Make an LLM call for the optimizer.
 *
 * Every pass of a run (the analysis and each sub-step) shares the character
 * and source context and differs only in its instruction, so the two travel
 * as separate user messages: shared context first, instruction last. A
 * provider prompt cache then holds the shared message across the run — the
 * Anthropic plugin puts its breakpoint on the message before the final one,
 * and prefix-caching providers match it as a stable prefix. In one message,
 * the instruction at its end made every pass a cache miss.
 *
 * The call is recorded in the LLM log (bodies elided, answer capped) as soon
 * as it returns, with the provider's raw usage beside the normalized figures.
 *
 * An answer cut off at the token limit is refused: the JSON parser closes the
 * brackets of a truncated reply, so half a replacement would otherwise be
 * offered as the whole of it (#916).
 */
async function callOptimizerLLM(
  provider: LLMProvider,
  apiKey: string,
  modelName: string,
  characterContext: string,
  sourceContext: string,
  instruction: string,
  options: {
    temperature: number;
    /** Room for the answer itself; headroom for reasoning is added to it. */
    answerTokens: number;
  },
  log: OptimizerCallLog,
  characterId?: string,
  profileParameters?: Record<string, unknown>
): Promise<string> {
  const messages = [
    { role: 'system' as const, content: SYSTEM_MESSAGE },
    { role: 'user' as const, content: `${characterContext}\n\n---\n\n${sourceContext}` },
    { role: 'user' as const, content: instruction },
  ];

  const maxTokens = withReasoningHeadroom(options.answerTokens);

  const { response, durationMs } = await sendLoggedLLMMessage(
    provider,
    {
      model: modelName,
      messages,
      maxTokens,
      temperature: options.temperature,
      cacheKey: buildCharacterCacheKey(characterId),
      profileParameters,
    },
    apiKey,
    {
      userId: log.userId,
      type: 'CHARACTER_OPTIMIZER',
      characterId,
      connectionProfileId: log.profile.id,
      provider: log.profile.provider,
      messages: optimizerLogMessages(log.instructionLabel),
      responseContentLimit: 500,
      label: `character optimizer ${log.instructionLabel}`,
    }
  );

  const finishReason = response?.finishReason ?? null;
  logger.debug('[CharacterOptimizer] LLM call complete', {
    characterId,
    pass: log.instructionLabel,
    durationMs,
    maxTokens,
    finishReason,
    promptTokens: response?.usage?.promptTokens,
    completionTokens: response?.usage?.completionTokens,
    cacheCreationInputTokens: response?.cacheUsage?.cacheCreationInputTokens,
    cacheReadInputTokens: response?.cacheUsage?.cacheReadInputTokens,
  });

  if (isTruncatedFinishReason(finishReason)) {
    throw new Error(
      `The model ran out of room before finishing its answer for "${log.instructionLabel}" (finish reason: ${finishReason})`,
    );
  }
  if (!response?.content) {
    throw new Error(
      finishReason ? `No response from model (finish reason: ${finishReason})` : 'No response from model',
    );
  }

  return response.content.trim();
}

/** The placeholder request the log records for an optimizer call (bodies omitted). */
function optimizerLogMessages(instructionLabel: string) {
  return [
    { role: 'system' as const, content: SYSTEM_MESSAGE },
    { role: 'user' as const, content: '[character context + source context]' },
    { role: 'user' as const, content: `[${instructionLabel} instruction]` },
  ];
}

// ============================================================================
// Main Service Function
// ============================================================================

/**
 * Run the character optimizer with streaming progress updates.
 * Analyzes a character's reinforced memories to identify behavioral patterns
 * and suggests configuration updates.
 */
export async function runCharacterOptimizer(
  characterId: string,
  connectionProfileId: string,
  userId: string,
  repos: RepositoryContainer,
  onProgress: OptimizerProgressCallback,
  options?: OptimizerOptions
): Promise<void> {
  const maxMemories = options?.maxMemories ?? MAX_MEMORIES_FOR_ANALYSIS;
  const searchQuery = options?.searchQuery?.trim() ?? '';
  const useSemanticSearch = options?.useSemanticSearch ?? true;
  const sinceDate = options?.sinceDate ?? null;
  const beforeDate = options?.beforeDate ?? null;
  const useMemories = options?.useMemories ?? true;
  const instructions = options?.instructions?.trim() ?? '';

  logger.info('[CharacterOptimizer] Starting character optimization', {
    userId,
    characterId,
    connectionProfileId,
    maxMemories,
    searchQuery: searchQuery || '(none)',
    useSemanticSearch,
    sinceDate,
    beforeDate,
    useMemories,
    instructionsLength: instructions.length,
  });

  onProgress({ type: 'start' });

  try {
    if (!useMemories && !instructions) {
      throw new Error('A refinement needs memories to consult, instructions to follow, or both.');
    }

    // Step 1: Load character and memories
    onProgress({ type: 'step_start', step: 'loading' });

    const character = await repos.characters.findById(characterId);
    if (!character) {
      throw new Error('Character not found');
    }
    // An archived character is a tombstone: the optimizer would write its
    // suggestions file into her vault (`writeSuggestionsFileToVault`), which
    // only the rehydrate may bring back to life.
    if (character.archivedAt) {
      logger.info('[CharacterOptimizer] Refused: the character is archived', { characterId });
      throw new CharacterArchivedError(characterId);
    }

    // The system-prompt passes follow the character's kind: stakes and
    // flattening for a roleplay character, the work for an assistant.
    const characterKind = resolveCharacterKind(character);
    logger.debug('[CharacterOptimizer] Optimizing for the character\'s kind', { characterId, kind: characterKind });

    // Memory retrieval pipeline: search → date filter → rank → reinforcement filter → limit.
    // Skipped entirely when the author asked for an instructions-only run.
    let qualifyingMemories: Array<{ memory: Memory }> = [];
    let filteredCount = 0;
    if (useMemories) {
      // The optimizer only learns from memories ABOUT the character (self-references:
      // aboutCharacterId === characterId). Inter-character memories the character holds
      // about other participants would skew behavioral-pattern analysis toward those
      // others' habits. Legacy null-aboutCharacterId rows are excluded by design — the
      // post-attribution-overhaul pipeline collapses self-references to characterId, so
      // the null pile is genuinely unattributed and not a fallback for "self".
      let candidateMemories: Memory[] = [];

      if (searchQuery) {
        if (useSemanticSearch) {
          // Try semantic search first, fall back to text search
          let usedSemantic = false;
          try {
            const embeddingAvailable = await isEmbeddingAvailable();
            if (embeddingAvailable) {
              const embeddingResult = await generateEmbeddingForUser(searchQuery, undefined, { priority: 'background' });
              const results = await memoryIndex.search(characterId, embeddingResult.embedding, { limit: 500, hotOnly: true });
              const matchedIds = new Set(results.map(r => r.id));
              const aboutSelf = await repos.memories.findByCharacterAboutCharacter(characterId, characterId);
              candidateMemories = aboutSelf.filter(m => matchedIds.has(m.id));
              usedSemantic = true;
            }
          } catch (err) {
            logger.warn('[CharacterOptimizer] Semantic search failed, falling back to text search', {
              characterId,
              error: getErrorMessage(err),
            });
          }
          if (!usedSemantic) {
            candidateMemories = await repos.memories.searchByContentAboutCharacter(characterId, characterId, searchQuery);
          }
        } else {
          // Text search only
          candidateMemories = await repos.memories.searchByContentAboutCharacter(characterId, characterId, searchQuery);
        }
      } else {
        // No search query — load all about-self memories
        candidateMemories = await repos.memories.findByCharacterAboutCharacter(characterId, characterId);
      }

      // Hot tier only: archived shards were folded into digests.
      candidateMemories = candidateMemories.filter(m => m.tier !== 'cold');

      // Apply date filters
      if (sinceDate) {
        const sinceTimestamp = new Date(`${sinceDate}T00:00:00.000Z`).getTime();
        candidateMemories = candidateMemories.filter(m => new Date(m.createdAt).getTime() >= sinceTimestamp);
      }
      if (beforeDate) {
        const beforeTimestamp = new Date(`${beforeDate}T00:00:00.000Z`).getTime();
        candidateMemories = candidateMemories.filter(m => new Date(m.createdAt).getTime() < beforeTimestamp);
      }

      // Rank by salience (reinforced importance × time decay) and filter by reinforcement
      const ranked = sortBySalience(candidateMemories).map(memory => ({ memory }));
      const reinforced = ranked.filter(({ memory }) => memory.reinforcementCount >= MIN_REINFORCED_MEMORIES);
      filteredCount = reinforced.length;
      qualifyingMemories = reinforced.slice(0, maxMemories);
    }

    // Too few reinforced memories: an instructions run carries on without
    // them; a memories-only run has nothing to work from.
    const hasMemories = qualifyingMemories.length >= MIN_REINFORCED_MEMORIES;

    onProgress({
      type: 'step_complete',
      step: 'loading',
      // An instructions run that found too few memories consults none.
      memoryCount: hasMemories || !instructions ? qualifyingMemories.length : 0,
      filteredCount,
    });
    if (useMemories && !hasMemories) {
      logger.info('[CharacterOptimizer] Not enough reinforced memories for analysis', {
        characterId,
        found: qualifyingMemories.length,
        required: MIN_REINFORCED_MEMORIES,
        continuingOnInstructions: Boolean(instructions),
      });

      if (!instructions) {
        onProgress({
          type: 'done',
          analysis: {
            behavioralPatterns: [],
            summary: 'Not enough reinforced memories to analyze.',
          },
          suggestions: [],
        });
        return;
      }
    }
    const sources: OptimizerSources = { hasMemories, hasInstructions: Boolean(instructions) };
    const consultedMemories = hasMemories ? qualifyingMemories : [];
    logger.debug('[CharacterOptimizer] Refinement grounds settled', {
      characterId,
      ...sources,
      memoryCount: consultedMemories.length,
    });

    // Step 2: Perform analysis
    onProgress({ type: 'step_start', step: 'analyzing' });

    const profile = await repos.connections.findById(connectionProfileId);
    if (!profile) {
      throw new Error('Connection profile not found');
    }

    // Get API key
    let apiKey = '';
    if (profile.apiKeyId) {
      const keyRecord = await repos.connections.findApiKeyById(profile.apiKeyId);
      if (keyRecord) {
        apiKey = keyRecord.key_value;
      }
    }

    // Ensure plugin system is initialized
    if (!isPluginSystemInitialized() || !providerRegistry.isInitialized()) {
      const initResult = await initializePlugins();
      if (initResult.kind === 'failed' || (initResult.kind === 'themesOnly' && initResult.errors.length > 0)) {
        throw new Error('Plugin system initialization failed');
      }
    }

    // Create LLM provider
    const provider = await createLLMProvider(profile.provider, profile.baseUrl || undefined);

    // Build context strings (wardrobe rides along so every pass can see what
    // the character already owns and wears)
    const wardrobeItems = await repos.wardrobe.findByCharacterId(characterId);
    const characterContext = buildCharacterContext(character, wardrobeItems);
    const sourceContext = buildSourceContext(
      hasMemories ? buildMemoryContext(consultedMemories) : null,
      instructions,
    );

    // Call LLM for analysis
    const analysisRaw = await callOptimizerLLM(
      provider,
      apiKey,
      profile.modelName,
      characterContext,
      sourceContext,
      getAnalysisPrompt(characterKind, sources),
      { temperature: 0.5, answerTokens: ANALYSIS_ANSWER_TOKENS },
      { userId, profile, instructionLabel: 'analysis' },
      characterId,
      profileParams(profile)
    );

    let analysis: OptimizerAnalysis;
    try {
      analysis = parseLLMJson<OptimizerAnalysis>(analysisRaw);
    } catch (parseError) {
      logger.error('[CharacterOptimizer] Failed to parse analysis JSON', {
        characterId,
        rawLength: analysisRaw.length,
        rawTail: analysisRaw.slice(-200),
        error: getErrorMessage(parseError),
      });
      throw parseError;
    }

    onProgress({
      type: 'step_complete',
      step: 'analyzing',
      analysis,
    });

    // Step 3: Generate suggestions, one focused pass per sub-step. Each pass
    // runs the same character+memory context through the LLM but with a
    // prompt that constrains it to a single concern (general fields, a
    // specific scenario, a specific system prompt, or proposing new items),
    // so per-item patterns don't get averaged out across siblings.
    onProgress({ type: 'step_start', step: 'generating' });

    const existingScenarios: CharacterScenario[] = character.scenarios ?? [];
    const existingPrompts: CharacterSystemPrompt[] = character.systemPrompts ?? [];

    // Every pass in the run's fixed order. The order decides each pass's
    // `index` and where its suggestions land in the final list; it does not
    // decide when the pass runs. `reviewedText` is what the pass may rewrite,
    // which sets the room its answer is given.
    const physical = character.physicalDescription;
    const passes: Array<{ kind: OptimizerSubStepKind; label: string; instruction: string; reviewedText: string }> = [
      {
        kind: 'general',
        label: 'General fields',
        instruction: getGeneralFieldsSuggestionsPrompt(analysis),
        reviewedText: joinReviewed([
          character.identity,
          character.description,
          character.manifesto,
          character.personality,
          character.exampleDialogues,
        ]),
      },
      ...existingScenarios.map((scenario) => ({
        kind: 'scenario' as OptimizerSubStepKind,
        label: `Scenario: ${scenario.title}`,
        instruction: getScenarioSuggestionPrompt(analysis, scenario),
        reviewedText: scenario.content ?? '',
      })),
      ...existingPrompts.map((prompt) => ({
        kind: 'systemPrompt' as OptimizerSubStepKind,
        label: `System prompt: ${prompt.name}`,
        instruction: getSystemPromptSuggestionPrompt(analysis, prompt, characterKind),
        reviewedText: prompt.content ?? '',
      })),
      {
        kind: 'physicalDescription',
        label: 'Physical description',
        instruction: getPhysicalDescriptionSuggestionPrompt(analysis, physical ?? null),
        reviewedText: joinReviewed([
          physical?.fullDescription,
          physical?.headAndShouldersPrompt,
          physical?.shortPrompt,
          physical?.mediumPrompt,
          physical?.longPrompt,
          physical?.completePrompt,
        ]),
      },
      {
        kind: 'wardrobe',
        label: 'Wardrobe',
        instruction: getWardrobeSuggestionPrompt(analysis, wardrobeItems),
        reviewedText: joinReviewed(wardrobeItems.filter((item) => !item.archivedAt).map((item) => item.description)),
      },
      {
        kind: 'properties',
        label: 'Aliases',
        instruction: getPropertiesSuggestionPrompt(analysis, character),
        reviewedText: '',
      },
      {
        kind: 'newSystemPrompts',
        label: 'Proposed new system prompts',
        instruction: getNewSystemPromptsSuggestionPrompt(analysis, characterKind),
        // A new prompt runs to about the length of the existing ones.
        reviewedText: existingPrompts.reduce(
          (longest, { content }) => ((content ?? '').length > longest.length ? content : longest),
          '',
        ),
      },
    ];
    const totalSubSteps = passes.length;

    const runSubStepCore = async (
      subStep: OptimizerSubStep,
      instruction: string,
      reviewedText: string,
    ): Promise<OptimizerSuggestion[]> => {
      const { label } = subStep;
      onProgress({ type: 'substep_start', step: 'generating', subStep });

      const raw = await callOptimizerLLM(
        provider,
        apiKey,
        profile.modelName,
        characterContext,
        sourceContext,
        instruction,
        { temperature: 0.7, answerTokens: optimizerAnswerTokens(reviewedText) },
        { userId, profile, instructionLabel: label },
        characterId,
        profileParams(profile),
      );

      const unreadable = (cause?: unknown) =>
        new Error(`The model's answer for "${label}" could not be read as suggestions`, { cause });

      let rawParsed: unknown;
      try {
        rawParsed = parseLLMJson<unknown>(raw);
      } catch (parseError) {
        logger.debug('[CharacterOptimizer] Sub-step produced unparseable JSON', {
          characterId,
          subStep: label,
          rawLength: raw.length,
          rawTail: raw.slice(-200),
          error: getErrorMessage(parseError),
        });
        throw unreadable(parseError);
      }
      const parsed = coerceSuggestionArray(rawParsed);
      if (parsed === null) {
        logger.warn('[CharacterOptimizer] Sub-step answered with something other than a list of suggestions', {
          characterId,
          subStep: label,
          parsedType: rawParsed === null ? 'null' : typeof rawParsed,
          topLevelKeys: rawParsed && typeof rawParsed === 'object' ? Object.keys(rawParsed).slice(0, 20) : [],
        });
        throw unreadable();
      }
      if (!Array.isArray(rawParsed)) {
        logger.warn('[CharacterOptimizer] Sub-step answered with a non-array; coerced', {
          characterId,
          subStep: label,
          parsedType: typeof rawParsed,
          recovered: parsed.length,
        });
      }

      // An entry without a significance cannot be judged, so it is dropped; a
      // list of nothing else was not read, which is not "nothing to suggest".
      const readable = parsed.flatMap((s) => {
        const significance = readSignificance(s?.significance);
        return significance === null ? [] : [{ ...s, significance }];
      });
      const dropped = parsed.length - readable.length;
      if (dropped > 0) {
        logger.warn('[CharacterOptimizer] Dropped suggestions without a readable significance', {
          characterId,
          subStep: label,
          dropped,
          total: parsed.length,
        });
        if (readable.length === 0) throw unreadable();
      }

      const filtered = readable
        .filter((s) => s.significance >= MIN_SIGNIFICANCE_THRESHOLD)
        .map((s) => ({
          ...s,
          id: crypto.randomUUID(),
          // The LLM occasionally serializes scenario/prompt bodies that contain
          // `{{user}}` / `{{char}}` template placeholders as JSON objects
          // instead of leaving them as literal strings, which the review's
          // suggestion card cannot show. Coerce every text-bearing field
          // defensively so a malformed sub-call response can't take down the
          // modal.
          currentValue: coerceSuggestionText(s.currentValue),
          proposedValue: fitProposedValue(s, characterId),
          rationale: coerceSuggestionText(s.rationale),
          memoryExcerpts: Array.isArray(s.memoryExcerpts)
            ? s.memoryExcerpts.map(coerceSuggestionText)
            : [],
          // A brand-new wardrobe item must carry a valid structured payload;
          // sanitize it (slot types, coerced flags) and let the filter below
          // drop the suggestion if nothing survives.
          wardrobeItem:
            s.field === 'wardrobeItems' && !s.subId && s.wardrobeItem
              ? sanitizeGeneratedWardrobeItems([s.wardrobeItem])[0]
              : undefined,
        }))
        .filter((s) => !(s.field === 'wardrobeItems' && !s.subId && !s.wardrobeItem));

      onProgress({
        type: 'substep_complete',
        step: 'generating',
        subStep,
        partialSuggestions: filtered,
      });
      return filtered;
    };

    /**
     * One misbehaving sub-step must never cost the run. Every sub-step is a
     * self-contained pass whose only output is its own suggestions, so a throw
     * is logged and the pass set down as failed, rather than aborting the
     * whole optimization and discarding the suggestions the other passes
     * gathered (bug 119). The failure travels with the pass: an empty answer
     * alone would read as "nothing to suggest" (#916).
     */
    const runSubStep = async (
      subStep: OptimizerSubStep,
      instruction: string,
      reviewedText: string,
    ): Promise<{ suggestions: OptimizerSuggestion[]; failure?: string }> => {
      try {
        return { suggestions: await runSubStepCore(subStep, instruction, reviewedText) };
      } catch (subStepError) {
        logger.warn('[CharacterOptimizer] Sub-step failed; continuing without it', {
          characterId,
          subStep: subStep.label,
          error: getErrorMessage(subStepError),
        });
        const failure = publicErrorMessage(subStepError, 'The pass failed');
        onProgress({ type: 'substep_complete', step: 'generating', subStep, partialSuggestions: [], failure });
        return { suggestions: [], failure };
      }
    };

    // The passes read the analysis and nothing of one another, so they run
    // side by side, capped by the instance's character-generation setting.
    // The analysis call above has already written the shared context to the
    // provider's prompt cache, so the passes read it rather than racing to
    // write it. Suggestions are gathered in the fixed pass order, whichever
    // pass answered first.
    const { maxParallelCalls } = await readOr(
      CharacterGenerationSettingsSchema.parse({}),
      getCharacterGenerationSettings,
      'the run goes on at the default number of calls at once',
    );
    logger.debug('[CharacterOptimizer] Running suggestion passes', {
      characterId,
      passCount: totalSubSteps,
      maxParallelCalls,
    });
    const passResults = await mapLimited(passes, maxParallelCalls, (pass, i) =>
      runSubStep(
        { kind: pass.kind, label: pass.label, index: i + 1, total: totalSubSteps },
        pass.instruction,
        pass.reviewedText,
      ),
    );

    // Passes a lock cut short come back empty; never file or offer that as
    // the whole of what the memories suggest.
    throwIfRunStopped();

    const failedPasses: OptimizerFailedPass[] = passResults.flatMap(({ failure }, i) =>
      failure === undefined ? [] : [{ label: passes[i].label, error: failure }],
    );
    if (failedPasses.length === passes.length) {
      throw new Error(`Not one of the refinement passes could be completed. ${failedPasses[0].error}`);
    }

    const suggestions = passResults.flatMap((result) => result.suggestions);

    onProgress({
      type: 'step_complete',
      step: 'generating',
      suggestions,
    });

    // Optional: write the aggregated suggestions into the character's vault
    // as a markdown document so the user (or the character, in-chat) can
    // review and discuss them without applying anything to the live config.
    const outputMode: OptimizerOutputMode = options?.outputMode ?? 'apply';
    let suggestionsFilePath: string | undefined;
    if (outputMode === 'suggestions-file') {
      if (!character.characterDocumentMountPointId) {
        throw new Error('Suggestions-file mode requires the character to be linked to a document-store vault.');
      }
      suggestionsFilePath = await writeSuggestionsFileToVault(
        character.characterDocumentMountPointId,
        character,
        analysis,
        suggestions,
        failedPasses,
        consultedMemories.length,
        profile.modelName,
        instructions,
      );
      onProgress({
        type: 'suggestions_file_written',
        suggestionsFilePath,
      });
    }

    // Done
    logger.info('[CharacterOptimizer] Character optimization complete', {
      characterId,
      characterName: character.name,
      patternCount: analysis.behavioralPatterns.length,
      suggestionCount: suggestions.length,
      failedPassCount: failedPasses.length,
      outputMode,
      suggestionsFilePath,
    });

    onProgress({
      type: 'done',
      analysis,
      suggestions,
      suggestionsFilePath,
      ...(failedPasses.length > 0 ? { failedPasses } : {}),
    });
  } catch (error) {
    const errorMessage = getErrorMessage(error, 'Character optimization failed');
    logger.error('[CharacterOptimizer] Optimization failed', {
      characterId,
      userId,
      error: errorMessage,
    });

    onProgress({
      type: 'error',
      error: errorMessage,
    });
  }
}

// ============================================================================
// Suggestions-file writer
// ============================================================================

const SUGGESTIONS_FOLDER = 'Suggestions';

/**
 * Render the optimizer's analysis + suggestions as a human-reviewable markdown
 * document and write it into the character's vault under
 * `Suggestions/refinement-<timestamp>.md`. Each suggestion becomes its own
 * section so a reader can work through them one at a time with the character
 * in-chat before anything is applied.
 */
async function writeSuggestionsFileToVault(
  mountPointId: string,
  character: Character,
  analysis: OptimizerAnalysis,
  suggestions: OptimizerSuggestion[],
  failedPasses: OptimizerFailedPass[],
  memoryCount: number,
  modelName: string,
  instructions: string,
): Promise<string> {
  const now = new Date();
  const stampIso = now.toISOString();
  const stampFile = stampIso.replace(/[:]/g, '').replace(/\..+$/, '').replace('T', '-');
  const relativePath = `${SUGGESTIONS_FOLDER}/refinement-${stampFile}.md`;

  const content = renderSuggestionsMarkdown(
    character,
    analysis,
    suggestions,
    failedPasses,
    memoryCount,
    modelName,
    stampIso,
    instructions,
  );

  await writeDatabaseDocument(mountPointId, relativePath, content);

  logger.info('[CharacterOptimizer] Wrote suggestions file to vault', {
    characterId: character.id,
    mountPointId,
    relativePath,
    suggestionCount: suggestions.length,
  });

  return relativePath;
}

function renderSuggestionsMarkdown(
  character: Character,
  analysis: OptimizerAnalysis,
  suggestions: OptimizerSuggestion[],
  failedPasses: OptimizerFailedPass[],
  memoryCount: number,
  modelName: string,
  generatedAt: string,
  instructions: string,
): string {
  const lines: string[] = [];
  lines.push('---');
  lines.push('type: character-suggestions');
  lines.push(`generatedAt: ${generatedAt}`);
  lines.push(`characterId: ${character.id}`);
  lines.push(`characterName: ${yamlString(character.name)}`);
  lines.push(`model: ${yamlString(modelName)}`);
  lines.push(`memoryCount: ${memoryCount}`);
  lines.push(`authorInstructions: ${instructions ? 'true' : 'false'}`);
  lines.push(`suggestionCount: ${suggestions.length}`);
  lines.push('---');
  lines.push('');
  lines.push(`# Refinement Suggestions — ${generatedAt.slice(0, 10)}`);
  lines.push('');
  const memoirsPhrase = `${memoryCount} memoir${memoryCount === 1 ? '' : 's'} from ${character.name}'s Commonplace Book`;
  const groundsPhrase = memoryCount > 0 && instructions
    ? `consulted ${memoirsPhrase}, weighed them against the author's instructions,`
    : memoryCount > 0
      ? `consulted ${memoirsPhrase}`
      : `studied the author's instructions for ${character.name}`;
  lines.push(
    `The automata have ${groundsPhrase} and offer the following proposals for the consideration of author and character alike. Nothing herein has been applied — treat this as an itinerary of possible refinements, to be debated, amended, rejected, or commissioned at your leisure.`,
  );
  lines.push('');
  if (instructions) {
    lines.push('## The Author\'s Instructions');
    lines.push('');
    lines.push(`> ${instructions.replace(/\n/g, '\n> ')}`);
    lines.push('');
  }
  lines.push('## Summary');
  lines.push('');
  lines.push(analysis.summary || '_(no summary provided)_');
  lines.push('');

  if (analysis.behavioralPatterns.length > 0) {
    lines.push('## Behavioural Patterns Observed');
    lines.push('');
    for (let i = 0; i < analysis.behavioralPatterns.length; i++) {
      const bp = analysis.behavioralPatterns[i];
      lines.push(`### ${i + 1}. ${bp.pattern}`);
      lines.push('');
      lines.push(`**Evidence:** ${bp.evidence}`);
      lines.push('');
      lines.push(`**Frequency:** ${bp.frequency}`);
      lines.push('');
    }
  }

  lines.push('## Proposed Changes');
  lines.push('');
  if (suggestions.length === 0) {
    lines.push(
      failedPasses.length > 0
        ? '_The passes that finished proposed no changes of sufficient significance. The review is incomplete: see the passes that did not finish, below._'
        : '_No changes of sufficient significance were proposed._',
    );
    lines.push('');
  } else {
    const grouped = groupSuggestionsForReport(suggestions);
    for (const group of grouped) {
      lines.push(`### ${group.heading}`);
      lines.push('');
      for (const s of group.items) {
        lines.push(`#### ${describeSuggestion(s)}`);
        lines.push('');
        lines.push(`- **Significance:** ${(s.significance ?? 0).toFixed(2)}`);
        if (s.rationale) {
          lines.push(`- **Rationale:** ${s.rationale}`);
        }
        lines.push('');
        lines.push('**Current:**');
        lines.push('');
        lines.push(fenceOrEmpty(s.currentValue));
        lines.push('');
        lines.push('**Proposed:**');
        lines.push('');
        lines.push(fenceOrEmpty(s.proposedValue));
        lines.push('');
        if (s.memoryExcerpts && s.memoryExcerpts.length > 0) {
          lines.push(memoryCount > 0 ? '**Supporting memoirs:**' : '**Supporting instructions:**');
          lines.push('');
          for (const excerpt of s.memoryExcerpts) {
            lines.push(`> ${excerpt.replace(/\n/g, '\n> ')}`);
            lines.push('');
          }
        }
      }
    }
  }

  if (failedPasses.length > 0) {
    lines.push('## Passes That Did Not Finish');
    lines.push('');
    lines.push('These parts of the character were not reviewed. Run the refinement again to have them considered.');
    lines.push('');
    for (const { label, error } of failedPasses) {
      lines.push(`- **${label}:** ${error.replace(/\s+/g, ' ').trim()}`);
    }
    lines.push('');
  }

  lines.push('---');
  lines.push('');
  lines.push(
    '_Generated by Quilltap\'s Character Optimizer in suggestions-file mode. Discuss at leisure; apply only what rings true._',
  );
  lines.push('');

  return lines.join('\n');
}

interface SuggestionGroup {
  heading: string;
  items: OptimizerSuggestion[];
}

function groupSuggestionsForReport(suggestions: OptimizerSuggestion[]): SuggestionGroup[] {
  const general: OptimizerSuggestion[] = [];
  const scenarioUpdates: OptimizerSuggestion[] = [];
  const promptUpdates: OptimizerSuggestion[] = [];
  const promptNew: OptimizerSuggestion[] = [];
  const physical: OptimizerSuggestion[] = [];
  const wardrobe: OptimizerSuggestion[] = [];
  const aliases: OptimizerSuggestion[] = [];
  const other: OptimizerSuggestion[] = [];

  for (const s of suggestions) {
    if (s.field === 'scenarios') {
      // New scenarios are no longer proposed; every scenario suggestion is a refinement.
      scenarioUpdates.push(s);
    } else if (s.field === 'systemPrompt') {
      (s.subId ? promptUpdates : promptNew).push(s);
    } else if (s.field === 'physicalDescription') {
      physical.push(s);
    } else if (s.field === 'wardrobeItems') {
      wardrobe.push(s);
    } else if (s.field === 'aliases') {
      aliases.push(s);
    } else if (
      s.field === 'identity' ||
      s.field === 'description' ||
      s.field === 'manifesto' ||
      s.field === 'personality' ||
      s.field === 'exampleDialogues' ||
      s.field === 'talkativeness'
    ) {
      general.push(s);
    } else {
      other.push(s);
    }
  }

  const groups: SuggestionGroup[] = [];
  if (general.length > 0) groups.push({ heading: 'General Fields', items: general });
  if (scenarioUpdates.length > 0) groups.push({ heading: 'Scenario Refinements', items: scenarioUpdates });
  if (physical.length > 0) groups.push({ heading: 'Physical Description', items: physical });
  if (wardrobe.length > 0) groups.push({ heading: 'Wardrobe', items: wardrobe });
  if (aliases.length > 0) groups.push({ heading: 'Aliases', items: aliases });
  if (promptUpdates.length > 0) groups.push({ heading: 'System Prompt Refinements', items: promptUpdates });
  if (promptNew.length > 0) groups.push({ heading: 'Proposed New System Prompts', items: promptNew });
  if (other.length > 0) groups.push({ heading: 'Other', items: other });
  return groups;
}

function describeSuggestion(s: OptimizerSuggestion): string {
  if (s.field === 'scenarios') {
    return `Scenario: ${s.subName ?? s.title ?? s.subId ?? ''}`.trimEnd();
  }
  if (s.field === 'systemPrompt') {
    if (s.subId) return `System prompt: ${s.subName ?? s.subId}`;
    return `New system prompt${s.name ? `: ${s.name}` : ''}`;
  }
  if (s.field === 'physicalDescription') {
    return `Physical description${s.subName ? `: ${s.subName}` : ''}`;
  }
  if (s.field === 'wardrobeItems') {
    if (s.subId) return `Wardrobe item: ${s.subName ?? s.subId}`;
    return `New wardrobe item${s.name ? `: ${s.name}` : ''}`;
  }
  if (s.field === 'aliases') {
    return `New alias${s.proposedValue ? `: ${s.proposedValue}` : ''}`;
  }
  switch (s.field) {
    case 'identity':
      return 'Identity';
    case 'description':
      return 'Description';
    case 'manifesto':
      return 'Manifesto';
    case 'personality':
      return 'Personality';
    case 'exampleDialogues':
      return 'Example dialogues';
    case 'talkativeness':
      return 'Talkativeness';
    default:
      return s.field;
  }
}

function fenceOrEmpty(value: string): string {
  if (!value || value.trim() === '') return '_(empty)_';
  return ['```', value, '```'].join('\n');
}

function yamlString(value: string): string {
  // Quote-safe single-line YAML string. Any multi-line input is collapsed
  // (the rendered body contains the full text anyway; this is just the
  // frontmatter summary).
  const single = value.replace(/[\r\n]+/g, ' ').trim();
  return `"${single.replace(/"/g, '\\"')}"`;
}
