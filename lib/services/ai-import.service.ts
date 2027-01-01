/**
 * AI Character Import Service
 *
 * Multi-call LLM orchestration service that analyzes source material (wiki pages,
 * story documents, character sheets, freeform notes) and generates a complete
 * character in .qtap export format for import via the existing import system.
 *
 * Each LLM call extracts/generates one aspect of the character. The service
 * assembles the final .qtap structure programmatically (UUIDs, timestamps, manifest).
 */

import { findStoredFilesByLinkIds, storedFileNameOf } from '@/lib/files/stored-file-records';
import { sourceNoteFor, type SourceNote } from '@/lib/files/source-note';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { truncateText } from '@/lib/utils/truncate-text'
import { createLLMProvider } from '@/lib/llm';
import { withReasoningHeadroom } from '@/lib/llm/reasoning-headroom';
import { profileParams } from '@/lib/llm/cheap-llm';
import { parseLLMJson } from '@/lib/llm/llm-json';
import { isTruncatedFinishReason } from '@/lib/llm/extract-finish-reason';
import { fitPhysicalPrompt } from '@/lib/characters/physical-description-limits';
import { DEFAULT_CHARACTER_KIND } from '@/lib/characters/kind';
import { describeGeneratedProperties, parseGeneratedProperties } from '@/lib/characters/generated-properties';

import { initializePlugins, isPluginSystemInitialized } from '@/lib/startup';
import { providerRegistry } from '@/lib/plugins/provider-registry';
import { extractFileContent } from '@/lib/services/file-content-extractor';
import { sendLoggedLLMMessage } from '@/lib/llm/logged-send';
import { readOr } from '@/lib/database/repositories/read-or';
import { getCharacterGenerationSettings } from '@/lib/instance-settings';
import { CharacterGenerationSettingsSchema } from '@/lib/schemas/settings.types';
import { mapLimited } from '@/lib/utils/map-limited';
import { validateQtapExport } from '@/lib/validation/qtap-schema-validator';
import {
  FULL_FIELD_SEMANTICS,
  PROMPT_SEMANTICS,
  PROPERTIES_SEMANTICS,
  PHYSICAL_DESCRIPTION_SEMANTICS,
  CONVERSATIONAL_VOICE_DIRECTION,
  TRUST_SAFEGUARDS_DIRECTION,
  GATED_COMPANION_TRUST_DISPOSITION,
  generatorDirectionFor,
  EXAMPLE_DIALOGUE_COVERAGE,
} from '@/lib/services/character-field-semantics';
import {
  WARDROBE_ITEMS_GENERATION_PROMPT,
  sanitizeGeneratedWardrobeItems,
  orderGeneratedItemsLeafFirst,
  type GeneratedWardrobeItem,
} from '@/lib/wardrobe/generated-items';
import { logger } from '@/lib/logger';
import { calculateReinforcedImportance } from '@/lib/memory/scoring/reinforced-importance';
import packageJson from '@/package.json';
import type { ConnectionProfile } from '@/lib/schemas/types';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { QuilltapExport } from '@/lib/export/types';
import { isCharacterAuthoredMessage } from '@/lib/chat/chat-activity';
import type { ChatEvent } from '@/lib/schemas/types';
import { getErrorMessage } from '@/lib/error-utils';

// ============================================================================
// Types
// ============================================================================

export interface AIImportRequest {
  profileId: string;
  sourceFileIds: string[];
  sourceText: string;
  includeMemories: boolean;
  includeChats: boolean;
  existingResult?: Partial<AIImportStepResults>;
  regenerateSteps?: AIImportStepName[];
}

export type AIImportStepName =
  | 'analyzing'
  | 'character_basics'
  | 'first_message'
  | 'system_prompts'
  | 'physical_descriptions'
  | 'wardrobe_items'
  | 'pronouns'
  | 'memories'
  | 'chats'
  | 'assembly'
  | 'validation'
  | 'repair';

export type AIImportProgressEventType =
  | 'start'
  | 'source_note'
  | 'step_start'
  | 'step_complete'
  | 'step_error'
  | 'done';

export interface AIImportProgressEvent {
  type: AIImportProgressEventType;
  note?: SourceNote;
  step?: AIImportStepName;
  snippet?: string;
  result?: QuilltapExport;
  stepResults?: AIImportStepResults;
  errors?: Record<string, string>;
  error?: string;
}

export type AIImportProgressCallback = (event: AIImportProgressEvent) => void;

/** Results from individual LLM steps, keyed by step name */
export interface AIImportStepResults {
  analyzing?: string;
  character_basics?: {
    name: string;
    title?: string;
    identity?: string;
    description?: string;
    manifesto?: string;
    personality?: string;
    scenario?: string;
  };
  first_message?: {
    firstMessage?: string;
    exampleDialogues?: string;
  };
  system_prompts?: Array<{
    name: string;
    content: string;
    isDefault: boolean;
  }>;
  physical_descriptions?: {
    headAndShouldersPrompt: string;
    shortPrompt: string;
    mediumPrompt: string;
    longPrompt: string;
    completePrompt: string;
    fullDescription: string;
  };
  wardrobe_items?: GeneratedWardrobeItem[];
  pronouns?: {
    subject: string;
    object: string;
    possessive: string;
  };
  /** Nicknames / alternate names extracted alongside pronouns in the properties step. */
  aliases?: string[];
  memories?: Array<{
    content: string;
    summary: string;
    keywords: string[];
    importance: number;
  }>;
  chats?: {
    title: string;
    messages: Array<{
      role: 'USER' | 'ASSISTANT';
      content: string;
    }>;
  };
}

// ============================================================================
// Constants
// ============================================================================

const SYSTEM_MESSAGE = `You are a character extraction assistant for Quilltap, a creative writing and roleplay platform. Your job is to analyze source material about a character and extract or generate structured character data. Always respond with ONLY valid JSON — no markdown code fences, no explanations, no extra text.`;

const SOURCE_ANALYSIS_THRESHOLD = 30000;
const MAX_REPAIR_ATTEMPTS = 2;

// ============================================================================
// Prompt Templates
// ============================================================================

function getAnalyzingPrompt(sourceLength: number): string {
  return `The following source material is ${sourceLength} characters long. Analyze it and provide a structured summary to guide character extraction.

Respond with JSON:
{
  "characterName": "the character's name if found",
  "setting": "the world/setting description",
  "keyTraits": ["trait1", "trait2"],
  "relationships": ["relationship1"],
  "physicalDetails": "any physical appearance details found",
  "backgroundSummary": "brief background summary",
  "speechPatterns": "any speech patterns or dialect noted",
  "sourceCoverage": "what the source material covers well vs what needs generation"
}`;
}

export const CHARACTER_BASICS_PROMPT = `${FULL_FIELD_SEMANTICS}

Extract or generate the character's basic information from the source material. Use the vantage-point rule above to decide what belongs in IDENTITY vs DESCRIPTION vs PERSONALITY. Do NOT put the same content under two different fields, and do NOT put physical appearance into DESCRIPTION — physical appearance is generated separately and lives in physicalDescription. Likewise, system prompts, pronouns/aliases, physical descriptions, and wardrobe are each extracted in their own later step — leave that content out of these fields.

Respond with JSON:
{
  "name": "Character's full name",
  "title": "A short epithet or title (2-5 words, like 'The Wandering Scholar')",
  "identity": "1-2 paragraphs of public-knowledge / outside-view facts only — name, station, occupation, public reputation, signifying outward facts a stranger could plausibly know without having spoken to the character. Never internal motivation, never private mannerisms, never physical appearance. Written about the character from outside, because only others ever read it: 'Ariadne is a research librarian at the Athenaeum.'",
  "description": "1-2 paragraphs of what someone who has interacted with the character would notice — behaviour, mannerisms, frequent verbal patterns, conversational tics. NOT physical appearance (that lives in physicalDescription). NOT the character's private inner monologue. NOT the public-facing reputation that already lives in identity. Write in third person, present tense: 'She finishes other people's sentences and apologises afterwards.'",
  "manifesto": "The basic tenets — the most important facts of the character's existence. The axiomatic core that every other field should remain consistent with. Not a vantage-point field; nobody 'sees' the manifesto, it is the load-bearing truth the character is built on. Short, declarative, foundational. If a fact would be devastating to contradict, it belongs here. Addressed to the character themselves, who is the only one who ever reads it: 'You do not lie to Charlie, not even kindly.'",
  "personality": "1-2 paragraphs of the character's own self-knowledge — inner drivers of speech and behaviour, motivations, beliefs, emotional tendencies, things only the character knows about themselves unless they choose to share them. Never put outward behaviour someone else would observe here, and never put public-facing identity facts. Addressed to the character themselves, whose self-knowledge it is: 'You keep your worry behind your teeth.'",
  "scenario": "1-2 paragraphs setting the default scene for interactions. Present tense, describing environment and relationship context. The scenario is the stage, not the actor — do not restate personality or appearance here, and address no one; the referent is the world: 'The reading room is empty at this hour, rain against the high windows.'"
}

If the source material clearly provides information for a field, extract and adapt it. If not, generate appropriate content that fits the character.`;

const FIRST_MESSAGE_PROMPT = `Generate a first message and example dialogues for this character based on the source material.

Respond with JSON:
{
  "firstMessage": "An engaging opening message from the character (1-3 paragraphs). Include *actions* and dialogue. This is how the character introduces themselves or sets the scene when first meeting someone.",
  "exampleDialogues": "2-3 example dialogue exchanges showing the character's voice.\\nFormat:\\n{{char}}: [dialogue and *actions*]\\n{{user}}: [response]\\n{{char}}: [follow-up]\\n\\nSeparate exchanges with a blank line."
}

For exampleDialogues: ${EXAMPLE_DIALOGUE_COVERAGE}`;

/**
 * Summon From Lore creates a new character, and a new character is a roleplay
 * character (`DEFAULT_CHARACTER_KIND`); the operator can switch it to Assistant
 * afterwards. The kind is never guessed from the source material.
 */
export const SYSTEM_PROMPTS_PROMPT = `${PROMPT_SEMANTICS}

Create system prompts that instruct an AI how to roleplay as this character.

Respond with JSON array:
[
  {
    "name": "Main",
    "content": "A comprehensive system prompt (300-600 words) covering identity, speech patterns, behaviors, boundaries, and relationship dynamics. Write in second person ('You are...', 'You always...').",
    "isDefault": true
  }
]

The main prompt should capture the character's essence from the source material. Include specific details about speech patterns, mannerisms, and reactions that make the character unique. If the source material implies distinct interaction modes or model-specific needs, you may add 1-2 additional named prompts (isDefault false) tailored to them.

${CONVERSATIONAL_VOICE_DIRECTION}

${TRUST_SAFEGUARDS_DIRECTION}

${generatorDirectionFor(DEFAULT_CHARACTER_KIND)}

${GATED_COMPANION_TRUST_DISPOSITION}
Use the relationships array in the Prior Analysis, where one is given, as evidence for that decision.`;

const PHYSICAL_DESCRIPTIONS_PROMPT = `${PHYSICAL_DESCRIPTION_SEMANTICS}

Generate physical descriptions of this character at varying detail levels for image generation.
Do NOT include clothing, outfits, or accessories — those are handled separately by the wardrobe system. Describe the person as if nothing removable were part of the description; focus only on the character's physical traits. Include the character's natural hair (colour, length, texture) here, but not a styled hairdo — hairstyles are wardrobe items.
Each "max N chars" is a hard limit counted in characters, spaces included; aim for about four-fifths of it. Anything past the limit is cut off.
Always include "fullDescription" — it is the most important field.

Respond with JSON:
{
  "headAndShouldersPrompt": "Head-and-shoulders portrait description, max 500 chars. ONLY face shape, skin tone, eyes, hair, expression, neckline and visible upper attire. NEVER describe breasts, chest, torso, waist, hips, legs, or anything below the shoulders. No full outfits — only the topmost neckline/collar.",
  "shortPrompt": "Extremely concise visual description, max 350 chars. Comma-separated descriptors: hair, eyes, skin, body type, one distinctive feature. No clothing.",
  "mediumPrompt": "Concise visual description, max 500 chars. Include hair, eyes, skin, body type, facial features. No clothing. Continuous description.",
  "longPrompt": "Detailed visual description, max 750 chars. Complete hair, eye details, skin, facial structure, body type, posture, marks/features. No clothing.",
  "completePrompt": "Comprehensive visual description, max 1000 chars. All physical details optimized for AI image generation. No clothing.",
  "fullDescription": "Complete physical description in markdown format with sections: ## Overview, ## Face & Head, ## Body, ## Distinctive Features. No clothing section."
}`;

// Wardrobe generation shares its prompt, item shape, and sanitizer with the
// AI Wizard via lib/wardrobe/generated-items.
const WARDROBE_ITEMS_PROMPT = `${WARDROBE_ITEMS_GENERATION_PROMPT}

Ground every item in the source material where it describes the character's clothing and style; generate plausible items only where the source is silent.`;

const PROPERTIES_EXTRACTION_PROMPT = `${PROPERTIES_SEMANTICS}

Determine the character's pronouns and aliases from the source material.

Respond with JSON:
{
  "pronouns": { "subject": "he/she/they/etc", "object": "him/her/them/etc", "possessive": "his/her/their/etc" },
  "aliases": ["Nickname", "Alternate name"]
}

Rules:
- If the source material does NOT clearly indicate pronouns, set "pronouns" to JSON null (literally: null). Do not invent placeholders like "unknown", "n/a", or empty strings — return null instead.
- "aliases" lists only nicknames or alternate names the source material actually supports — names other people call the character. Do NOT include the character's primary name, and do NOT include their title/epithet. Use an empty array when there are none.`;

const MEMORIES_PROMPT = `Generate memories that this character would have based on the source material. These are key facts, experiences, and knowledge the character should remember.

Respond with JSON array (5-15 memories):
[
  {
    "content": "Detailed memory content (1-3 sentences describing what happened or what the character knows)",
    "summary": "One-sentence distilled version for quick context injection",
    "keywords": ["keyword1", "keyword2", "keyword3"],
    "importance": 0.7
  }
]

Importance scale: 0.0 (trivial) to 1.0 (core identity). Focus on memories that define the character's history, key relationships, formative events, and critical knowledge.`;

const CHATS_PROMPT = `Generate an example chat conversation featuring this character to demonstrate their personality and conversational style.

Respond with JSON:
{
  "title": "A descriptive title for this conversation",
  "messages": [
    { "role": "ASSISTANT", "content": "Character's opening message with *actions* and dialogue" },
    { "role": "USER", "content": "User's response" },
    { "role": "ASSISTANT", "content": "Character's reply showing personality" },
    { "role": "USER", "content": "Another user message" },
    { "role": "ASSISTANT", "content": "Character's response demonstrating range" }
  ]
}

Create 5-8 messages showing natural conversation flow with the character's unique voice and mannerisms.`;

// ============================================================================
// Helper Functions
// ============================================================================

type LLMProvider = Awaited<ReturnType<typeof createLLMProvider>>;

/**
 * Make an LLM call with structured JSON response expected.
 *
 * `answerTokens` is the room the answer itself needs; reasoning headroom is
 * added on top, because models that think by default count their thinking
 * against `max_tokens`. A reply cut off at the ceiling is a failure, never a
 * result: `parseLLMJson` would otherwise close the brackets on half an answer
 * and the step would "succeed" with its tail missing — a memory without a
 * summary, a physical description without `fullDescription`, a system prompt
 * ending mid-sentence.
 */
async function callLLM(
  provider: LLMProvider,
  apiKey: string,
  modelName: string,
  sourceContext: string,
  instruction: string,
  options: {
    temperature: number;
    answerTokens: number;
    what: string;
    userId?: string;
    profileProvider?: string;
    /** The connection profile serving the call, for usage accounting. */
    profileId?: string;
    profileParameters?: Record<string, unknown>;
  }
): Promise<string> {
  const messages = [
    { role: 'system' as const, content: SYSTEM_MESSAGE },
    { role: 'user' as const, content: `${sourceContext}\n\n---\n\n${instruction}` },
  ];

  const maxTokens = withReasoningHeadroom(options.answerTokens);

  // Recorded (only with a user to bill) before the checks below, so a
  // truncated or empty answer is still logged and its tokens counted.
  const { response, durationMs } = await sendLoggedLLMMessage(
    provider,
    {
      model: modelName,
      messages,
      maxTokens,
      temperature: options.temperature,
      profileParameters: options.profileParameters,
    },
    apiKey,
    options.userId && options.profileProvider
      ? {
          userId: options.userId,
          type: 'AI_IMPORT',
          connectionProfileId: options.profileId ?? null,
          provider: options.profileProvider,
          messages: [
            { role: 'system', content: SYSTEM_MESSAGE },
            { role: 'user', content: `[source context + instruction - ${instruction.substring(0, 80)}...]` },
          ],
          responseContentLimit: 500,
          label: `AI import ${options.what}`,
        }
      : null
  );

  const finishReason = response?.finishReason ?? null;

  logger.debug('[AIImport] Step call returned', {
    what: options.what,
    modelName,
    maxTokens,
    finishReason,
    completionTokens: response?.usage?.completionTokens,
    contentLength: response?.content?.length ?? 0,
    durationMs,
  });

  if (isTruncatedFinishReason(finishReason)) {
    throw new Error(
      `The model ran out of room before finishing the ${options.what} (finish reason: ${finishReason})`
    );
  }

  if (!response?.content) {
    throw new Error(finishReason ? `No response from model (finish reason: ${finishReason})` : 'No response from model');
  }

  return response.content.trim();
}

/**
 * Build source context from uploaded files and freeform text
 */
async function buildSourceContext(
  sourceFileIds: string[],
  sourceText: string,
  repos: RepositoryContainer,
  analysis?: string
): Promise<{ text: string; notes: SourceNote[] }> {
  const parts: string[] = [];
  const notes: SourceNote[] = [];

  // Extract content from uploaded files
  for (const fileId of sourceFileIds) {
    let filename: string | undefined;
    try {
      // A stored file's link id (refactor 4.17 Phase 5; the route refuses
      // anything else): read from the link and its meta, whether or not a
      // `files` row describes it (refactor 4.17 Phase 8 part 2).
      const file = (await withStrictRepositoryFailures(() => findStoredFilesByLinkIds([fileId], repos)))[0];
      if (!file) {
        logger.warn('[AIImport] Source file not found or unauthorized', { fileId });
        notes.push({
          filename: 'An uploaded file',
          kind: 'skipped',
          detail: 'No such file could be found in the stacks.',
        });
        continue;
      }
      filename = storedFileNameOf(file.link);
      logger.debug('[AIImport] Extracting source file from its link', { fileId, filename, hasMeta: !!file.meta });

      const result = await extractFileContent(file);
      const note = sourceNoteFor(filename, result);
      if (note) {
        notes.push(note);
      }
      if (note?.kind === 'skipped') {
        logger.warn('[AIImport] Failed to extract file content', {
          fileId,
          filename,
          error: result.error ?? note.detail,
        });
      } else {
        if (note?.kind === 'cut') {
          logger.debug('[AIImport] Source file was truncated', { fileId, filename });
        }
        parts.push(`=== Source File: ${filename} ===\n${result.content}`);
      }
    } catch (error) {
      logger.warn('[AIImport] Failed to read source file', {
        fileId,
        filename,
        error: getErrorMessage(error),
      });
      notes.push({
        filename: filename ?? 'An uploaded file',
        kind: 'skipped',
        detail: 'The file could not be fetched from the stacks — do try again.',
      });
    }
  }

  // Add freeform text
  if (sourceText.trim()) {
    parts.push(`=== Source Text ===\n${sourceText.trim()}`);
  }

  // Add analysis summary if available
  if (analysis) {
    parts.push(`=== Prior Analysis ===\n${analysis}`);
  }

  return { text: parts.join('\n\n'), notes };
}

/**
 * Get a short snippet for progress display
 */
function getSnippet(content: unknown, maxLength: number = 100): string {
  if (typeof content === 'string') {
    return truncateText(content, maxLength, { ellipsis: '...' });
  }
  if (typeof content === 'object' && content !== null) {
    const obj = content as Record<string, unknown>;
    if ('name' in obj && typeof obj.name === 'string') {
      return obj.name;
    }
  }
  return '';
}

// ============================================================================
// Memories
// ============================================================================

type GeneratedMemory = NonNullable<AIImportStepResults['memories']>[number];

/** First sentence of `text`, capped, for a memory that came back without a summary. */
function summaryFromContent(content: string): string {
  const firstSentence = content.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? content;
  return truncateText(firstSentence, 200, { ellipsis: '...', trimEnd: true });
}

/**
 * Bring the memories step's output to the shape assembly needs, without
 * another model call. Models wrap the array (`{ "memories": [...] }`), omit a
 * summary, send keywords as a string or importance as text; each is fixed here
 * deterministically. Only an entry with no content at all is dropped. Before
 * this, one memory missing its summary failed validation and handed the whole
 * array to the LLM repair, which returned three of thirteen.
 */
export function normalizeGeneratedMemories(raw: unknown): GeneratedMemory[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { memories?: unknown }).memories)
      ? (raw as { memories: unknown[] }).memories
      : [];

  const memories: GeneratedMemory[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as Record<string, unknown>;
    const content = typeof e.content === 'string' ? e.content.trim() : '';
    const summary = typeof e.summary === 'string' ? e.summary.trim() : '';
    if (!content && !summary) continue;

    const keywords = Array.isArray(e.keywords)
      ? e.keywords.filter((k): k is string => typeof k === 'string' && k.trim().length > 0).map((k) => k.trim())
      : typeof e.keywords === 'string'
        ? e.keywords.split(',').map((k) => k.trim()).filter(Boolean)
        : [];

    const importanceRaw = typeof e.importance === 'number' ? e.importance : Number(e.importance);
    const importance = Number.isFinite(importanceRaw) ? Math.max(0, Math.min(1, importanceRaw)) : 0.5;

    memories.push({
      content: content || summary,
      summary: summary || summaryFromContent(content),
      keywords,
      importance,
    });
  }

  if (memories.length !== list.length) {
    logger.debug('[AIImport] Dropped memories with no content', {
      received: list.length,
      kept: memories.length,
    });
  }
  return memories;
}

/** The example chat as assembly takes it: at least one line, each spoken by one side or the other. */
export type GeneratedChat = NonNullable<AIImportStepResults['chats']>;

/**
 * Bring the example-chat step's output to the shape assembly needs. A line is
 * kept when its role is USER or ASSISTANT (in any letter case) and it says
 * something; a missing title is made from the character's name. Null when no
 * line is left, so a chat with nothing in it is never made, shown or counted.
 */
export function normalizeGeneratedChat(raw: unknown, characterName: string): GeneratedChat | null {
  // Models return the bare list of lines, or wrap the chat in a list, as well as the object asked for.
  const wrapped = Array.isArray(raw)
    ? raw.find((entry) => Array.isArray((entry as { messages?: unknown } | null)?.messages)) ?? { messages: raw }
    : raw;
  const { title, messages: listed } = (wrapped ?? {}) as { title?: unknown; messages?: unknown };
  const list = Array.isArray(listed) ? listed : [];

  const messages: GeneratedChat['messages'] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const { role: rawRole, content } = entry as Record<string, unknown>;
    const role = typeof rawRole === 'string' ? rawRole.trim().toUpperCase() : '';
    if ((role !== 'USER' && role !== 'ASSISTANT') || typeof content !== 'string' || !content.trim()) continue;
    messages.push({ role, content });
  }
  if (messages.length !== list.length) {
    logger.debug('[AIImport] Dropped example-chat lines with no speaker or no words', {
      received: list.length,
      kept: messages.length,
    });
  }
  if (messages.length === 0) return null;
  return {
    title: typeof title === 'string' && title.trim() ? title.trim() : `Example chat with ${characterName}`,
    messages,
  };
}

// ============================================================================
// Assembly
// ============================================================================

/**
 * Turn sanitized generated wardrobe items into export-shaped rows. Composites
 * reference components by title in the generated shape; ids are minted here
 * (leaf-first) so each composite's `componentItemIds` resolves to the ids of
 * its components in the same batch.
 */
export function assembleWardrobeItems(
  generatedItems: GeneratedWardrobeItem[] | undefined,
  characterId: string,
  now: string
): Record<string, unknown>[] {
  if (!generatedItems || generatedItems.length === 0) return [];

  const ordered = orderGeneratedItemsLeafFirst(generatedItems);
  const idByTitle = new Map<string, string>();
  for (const item of ordered) {
    idByTitle.set(item.title.toLowerCase(), crypto.randomUUID());
  }

  return ordered.map((item) => ({
    id: idByTitle.get(item.title.toLowerCase()),
    characterId,
    title: item.title,
    description: item.description || null,
    imagePrompt: item.imagePrompt || null,
    types: item.types,
    componentItemIds: (item.components || [])
      .map((title) => idByTitle.get(title.trim().toLowerCase()))
      .filter((id): id is string => Boolean(id)),
    appropriateness: item.appropriateness || null,
    isDefault: item.isDefault === true,
    replace: item.replace === true,
    migratedFromClothingRecordId: null,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
  }));
}

/**
 * Assemble a QuilltapExport from the generated step results
 */
export function assembleQtapExport(
  stepResults: AIImportStepResults,
  includeMemories: boolean,
  includeChats: boolean,
  appVersion: string
): QuilltapExport {
  const assembledAt = Date.now();
  const now = new Date(assembledAt).toISOString();
  const characterId = crypto.randomUUID();
  const userId = crypto.randomUUID(); // Placeholder — remapped during import

  const basics = stepResults.character_basics;
  if (!basics?.name) {
    throw new Error('Character basics with name are required for assembly');
  }

  // Build character object
  const character: Record<string, unknown> = {
    id: characterId,
    userId,
    name: basics.name,
    scenarios: basics.scenario ? [{
      id: crypto.randomUUID(),
      title: 'Default',
      content: basics.scenario,
      createdAt: now,
      updatedAt: now,
    }] : [],
    systemPrompts: (stepResults.system_prompts || []).map((sp) => ({
      id: crypto.randomUUID(),
      name: sp.name,
      content: sp.content,
      isDefault: sp.isDefault,
      createdAt: now,
      updatedAt: now,
    })),
    avatarUrl: null,
    defaultImageId: null,
    defaultConnectionProfileId: null,
    defaultPartnerId: null,
    defaultImageProfileId: null,
    sillyTavernData: null,
    isFavorite: false,
    npc: false,
    talkativeness: 0.5,
    controlledBy: 'llm',
    defaultAgentModeEnabled: null,
    partnerLinks: [],
    aliases: stepResults.aliases || [],
    pronouns: stepResults.pronouns || null,
    tags: [],
    avatarOverrides: [],
    physicalDescription: stepResults.physical_descriptions
      ? {
          id: crypto.randomUUID(),
          headAndShouldersPrompt: fitPhysicalPrompt('headAndShouldersPrompt', stepResults.physical_descriptions.headAndShouldersPrompt),
          shortPrompt: fitPhysicalPrompt('shortPrompt', stepResults.physical_descriptions.shortPrompt),
          mediumPrompt: fitPhysicalPrompt('mediumPrompt', stepResults.physical_descriptions.mediumPrompt),
          longPrompt: fitPhysicalPrompt('longPrompt', stepResults.physical_descriptions.longPrompt),
          completePrompt: fitPhysicalPrompt('completePrompt', stepResults.physical_descriptions.completePrompt),
          fullDescription: stepResults.physical_descriptions.fullDescription?.trim() || null,
          createdAt: now,
          updatedAt: now,
        }
      : null,
    wardrobeItems: assembleWardrobeItems(stepResults.wardrobe_items, characterId, now),
    createdAt: now,
    updatedAt: now,
  };

  // Optional text fields are typed as `string` (not nullable) in the qtap export
  // schema, so emitting an explicit null for a field a step omitted (or failed to
  // produce — e.g. a first_message step that returned malformed JSON) fails
  // validation and needlessly trips the LLM repair loop. Include each only when
  // there is a usable string; the DB character schema treats these as
  // `.nullable().optional()`, so omission is equivalent to null at import time.
  const optionalTextFields: Record<string, unknown> = {
    title: basics.title,
    identity: basics.identity,
    description: basics.description,
    manifesto: basics.manifesto,
    personality: basics.personality,
    firstMessage: stepResults.first_message?.firstMessage,
    exampleDialogues: stepResults.first_message?.exampleDialogues,
  };
  for (const [key, value] of Object.entries(optionalTextFields)) {
    if (typeof value === 'string' && value.trim()) {
      character[key] = value;
    }
  }

  // Build memories array
  const memories: Record<string, unknown>[] = [];
  if (includeMemories && stepResults.memories) {
    for (const mem of stepResults.memories) {
      memories.push({
        id: crypto.randomUUID(),
        characterId,
        content: mem.content,
        summary: mem.summary,
        keywords: mem.keywords,
        tags: [],
        importance: Math.max(0, Math.min(1, mem.importance)),
        source: 'MANUAL',
        reinforcementCount: 1,
        relatedMemoryIds: [],
        reinforcedImportance: calculateReinforcedImportance(Math.max(0, Math.min(1, mem.importance)), 1),
        createdAt: now,
        updatedAt: now,
      });
    }
  }

  // Build chats array
  const chats: Record<string, unknown>[] = [];
  // Normalized here too: a result carried over from an earlier run may predate the step's own pass.
  const exampleChat = includeChats && stepResults.chats
    ? normalizeGeneratedChat(stepResults.chats, basics.name)
    : null;
  if (includeChats && stepResults.chats && !exampleChat) {
    logger.warn('[AIImport] The example chat has no usable lines; leaving it out', { characterName: basics.name });
  }
  if (exampleChat) {
    // The character's seat in the chat: its own id, never the character's.
    const seatId = crypto.randomUUID();
    const lineCount = exampleChat.messages.length;
    // The character was there from the first line. A seat dated later could not
    // read the lines before its date (`historyCutFor`).
    const startedAt = new Date(assembledAt - (lineCount - 1) * 1000).toISOString();
    const chatMessages = exampleChat.messages.map((msg, idx) => ({
      type: 'message',
      id: crypto.randomUUID(),
      role: msg.role,
      content: msg.content,
      attachments: [],
      // A second apart, the last one now, so none is dated in the future.
      createdAt: new Date(assembledAt - (lineCount - 1 - idx) * 1000).toISOString(),
      // The other side of the talk is nobody's: the character's is the only seat.
      ...(msg.role === 'ASSISTANT' && { participantId: seatId }),
    }));

    chats.push({
      id: crypto.randomUUID(),
      title: exampleChat.title,
      participants: [{
        id: seatId,
        // The export schema names a seat's id this way too; the import drops it.
        participantId: seatId,
        type: 'CHARACTER',
        characterId,
        controlledBy: 'llm',
        connectionProfileId: null,
        imageProfileId: null,
        displayOrder: 0,
        isActive: true,
        status: 'active',
        hasHistoryAccess: false,
        joinScenario: null,
        createdAt: startedAt,
        updatedAt: now,
      }],
      messages: chatMessages,
      contextSummary: null,
      sillyTavernMetadata: null,
      tags: [],
      roleplayTemplateId: null,
      timestampConfig: null,
      lastTurnParticipantId: null,
      messageCount: chatMessages.length,
      // Only character-authored content dates the chat. An import is normally
      // all USER/ASSISTANT, but route it through the one predicate rather than
      // trusting "the last row" — see `lib/chat/chat-activity.ts`. Null when
      // nothing qualifies, where readers fall back to `createdAt`.
      lastMessageAt:
        chatMessages.filter((m) => isCharacterAuthoredMessage(m as unknown as ChatEvent)).pop()
          ?.createdAt ?? null,
      lastRenameCheckInterchange: 0,
      isPaused: false,
      isManuallyRenamed: false,
      impersonatingParticipantIds: [],
      activeTypingParticipantId: null,
      createdAt: startedAt,
      updatedAt: now,
      _participantInfo: [
        {
          participantId: seatId,
          characterName: basics.name,
          type: 'CHARACTER',
        },
      ],
    });
  }

  // Determine export type based on what we have
  // Characters export is the primary type since we always generate a character
  const counts: Record<string, number> = {
    characters: 1,
  };

  const data: Record<string, unknown> = {
    characters: [character],
  };

  if (memories.length > 0) {
    data.memories = memories;
    counts.memories = memories.length;
  }

  // The importer brings in `data.chats` whatever the export type is, and points
  // each seat at the character it created.
  if (chats.length > 0) {
    data.chats = chats;
    counts.chats = chats.length;
    counts.messages = exampleChat?.messages.length ?? 0;
  }
  logger.debug('[AIImport] Assembled the export', { ...counts });

  const exportData: QuilltapExport = {
    manifest: {
      format: 'quilltap-export',
      version: '1.0',
      exportType: 'characters',
      createdAt: now,
      appVersion: appVersion,
      settings: {
        includeMemories,
        scope: 'selected',
        selectedIds: [characterId],
      },
      counts,
    },
    data: data as unknown as QuilltapExport['data'],
  };

  return exportData;
}

// ============================================================================
// Structural normalization
// ============================================================================

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isValidUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

function isNonEmptyTimestamp(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Re-apply the structural scaffolding — ids and createdAt/updatedAt — that the
 * assembler owns on the character's nested collections (systemPrompts,
 * scenarios, physicalDescription, wardrobeItems), on memories, and on the
 * example chat with its seat and lines.
 *
 * The LLM repair step rewrites whole `data` sections wholesale, and models
 * routinely drop these nested fields. The qtap export schema does not enforce
 * them (so repair revalidation passes), but the character/memory DB schemas
 * require them — meaning a "valid" but repaired export would still be rejected
 * by `repos.characters.create` at import time. Top-level character id/timestamps
 * are intentionally left alone: the qtap schema *does* require those, so repair
 * validation already guards them, and regenerating a character id here would
 * orphan its memories' `characterId` references.
 *
 * Idempotent: when the export came straight from the assembler (no repair),
 * every field is already present and this is a no-op. Returns the number of
 * fields it had to fix, for logging.
 */
export function restampStructuralFields(data: QuilltapExport['data'], now: string): number {
  let fixes = 0;

  const ensureEntryScaffolding = (entry: Record<string, unknown>) => {
    if (!isValidUuid(entry.id)) {
      entry.id = crypto.randomUUID();
      fixes++;
    }
    if (!isNonEmptyTimestamp(entry.createdAt)) {
      entry.createdAt = now;
      fixes++;
    }
    if (!isNonEmptyTimestamp(entry.updatedAt)) {
      entry.updatedAt = now;
      fixes++;
    }
  };

  const dataObj = data as unknown as Record<string, unknown>;

  const characters = dataObj.characters;
  if (Array.isArray(characters)) {
    for (const rawCharacter of characters) {
      if (!rawCharacter || typeof rawCharacter !== 'object') continue;
      const character = rawCharacter as Record<string, unknown>;

      for (const key of ['systemPrompts', 'scenarios'] as const) {
        const collection = character[key];
        if (!Array.isArray(collection)) continue;
        for (const entry of collection) {
          if (entry && typeof entry === 'object') {
            ensureEntryScaffolding(entry as Record<string, unknown>);
          }
        }
      }

      const physicalDescription = character.physicalDescription;
      if (physicalDescription && typeof physicalDescription === 'object') {
        const pd = physicalDescription as Record<string, unknown>;
        ensureEntryScaffolding(pd);
      }

      const wardrobeItems = character.wardrobeItems;
      if (Array.isArray(wardrobeItems)) {
        for (const rawItem of wardrobeItems) {
          if (!rawItem || typeof rawItem !== 'object') continue;
          const item = rawItem as Record<string, unknown>;
          ensureEntryScaffolding(item);
          if (!isValidUuid(item.characterId) && isValidUuid(character.id)) {
            item.characterId = character.id;
            fixes++;
          }
          // Repair can rewrite componentItemIds wholesale; keep only entries
          // that are real uuids so composites never carry dangling references.
          if (item.componentItemIds !== undefined) {
            const original = item.componentItemIds;
            const filtered = Array.isArray(original) ? original.filter(isValidUuid) : [];
            if (!Array.isArray(original) || filtered.length !== original.length) {
              item.componentItemIds = filtered;
              fixes++;
            }
          }
        }
      }
    }
  }

  const memories = dataObj.memories;
  if (Array.isArray(memories)) {
    for (const rawMemory of memories) {
      if (rawMemory && typeof rawMemory === 'object') {
        ensureEntryScaffolding(rawMemory as Record<string, unknown>);
      }
    }
  }

  const chats = dataObj.chats;
  if (Array.isArray(chats)) {
    const firstCharacter = Array.isArray(characters) ? (characters[0] as { id?: unknown } | undefined) : undefined;
    for (const rawChat of chats) {
      if (!rawChat || typeof rawChat !== 'object') continue;
      const chat = rawChat as Record<string, unknown>;
      ensureEntryScaffolding(chat);

      const seats = (Array.isArray(chat.participants) ? chat.participants : [])
        .filter((seat): seat is Record<string, unknown> => !!seat && typeof seat === 'object');
      for (const seat of seats) {
        // The lines name the seat by the id the schema guards, so that one leads.
        if (!isValidUuid(seat.id) && isValidUuid(seat.participantId)) {
          seat.id = seat.participantId;
          fixes++;
        }
        ensureEntryScaffolding(seat);
        if (!isValidUuid(seat.characterId) && isValidUuid(firstCharacter?.id)) {
          seat.characterId = firstCharacter.id;
          fixes++;
        }
      }

      const seatIds = new Set(seats.map((seat) => seat.id));
      const lines = (Array.isArray(chat.messages) ? chat.messages : [])
        .filter((line): line is Record<string, unknown> => !!line && typeof line === 'object');
      for (const line of lines) {
        if (!isValidUuid(line.id)) {
          line.id = crypto.randomUUID();
          fixes++;
        }
        if (!isNonEmptyTimestamp(line.createdAt)) {
          line.createdAt = now;
          fixes++;
        }
        if (line.role === 'ASSISTANT' && seats.length > 0 && !seatIds.has(line.participantId)) {
          line.participantId = seats[0].id;
          fixes++;
        }
      }

      // Every seat of an example chat was there from its first line.
      const firstLineAt = lines.reduce<string | null>((first, line) => {
        const said = line.createdAt as string;
        return first === null || Date.parse(said) < Date.parse(first) ? said : first;
      }, null);
      for (const seat of seats) {
        if (firstLineAt !== null && Date.parse(seat.createdAt as string) > Date.parse(firstLineAt)) {
          seat.createdAt = firstLineAt;
          fixes++;
        }
      }
    }
  }

  return fixes;
}

// ============================================================================
// Main Service Function
// ============================================================================

/**
 * Run the AI character import with streaming progress updates.
 * Extracts character data from source material using multiple focused LLM calls,
 * then assembles a .qtap export file.
 */
export async function runAIImportStreaming(
  request: AIImportRequest,
  userId: string,
  repos: RepositoryContainer,
  onProgress: AIImportProgressCallback
): Promise<void> {
  logger.info('[AIImport] Starting AI character import', {
    userId,
    profileId: request.profileId,
    sourceFileCount: request.sourceFileIds.length,
    hasSourceText: !!request.sourceText.trim(),
    includeMemories: request.includeMemories,
    includeChats: request.includeChats,
    hasExistingResult: !!request.existingResult,
    regenerateSteps: request.regenerateSteps,
  });

  onProgress({ type: 'start' });

  const stepResults: AIImportStepResults = { ...(request.existingResult || {}) };
  const errors: Record<string, string> = {};

  try {
    // Get connection profile
    const profile = await repos.connections.findById(request.profileId);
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
    const llmOpts = {
      userId,
      profileProvider: profile.provider,
      profileId: profile.id,
      profileParameters: profileParams(profile),
    };

    /**
     * Determine if a step should run:
     * - Not in existingResult, OR
     * - Explicitly in regenerateSteps
     */
    function shouldRunStep(step: AIImportStepName): boolean {
      if (request.regenerateSteps?.includes(step)) return true;
      if (request.existingResult && step in request.existingResult) return false;
      return true;
    }

    // Step 0: Analyzing (only for large source material)
    const { text: sourceContext, notes: sourceNotes } = await buildSourceContext(
      request.sourceFileIds,
      request.sourceText,
      repos,
      stepResults.analyzing
    );

    for (const note of sourceNotes) {
      onProgress({ type: 'source_note', note });
    }

    if (!sourceContext.trim()) {
      throw new Error('No source material provided. Upload files or enter text to import from.');
    }

    if (sourceContext.length > SOURCE_ANALYSIS_THRESHOLD && shouldRunStep('analyzing')) {
      onProgress({ type: 'step_start', step: 'analyzing' });
      try {
        const raw = await callLLM(
          provider, apiKey, profile.modelName,
          sourceContext,
          getAnalyzingPrompt(sourceContext.length),
          { temperature: 0.3, answerTokens: 2000, what: 'source analysis', ...llmOpts }
        );
        const analysis = parseLLMJson<Record<string, unknown>>(raw);
        stepResults.analyzing = JSON.stringify(analysis, null, 2);
        onProgress({
          type: 'step_complete',
          step: 'analyzing',
          snippet: (analysis.characterName as string) || 'Analysis complete',
        });
      } catch (error) {
        const msg = getErrorMessage(error, 'Analysis failed');
        errors.analyzing = msg;
        onProgress({ type: 'step_error', step: 'analyzing', error: msg });
        logger.warn('[AIImport] Analysis step failed (non-fatal)', { error: msg });
      }
    }

    // Rebuild context with analysis if available
    const enrichedContext = stepResults.analyzing
      ? `${sourceContext}\n\n=== Prior Analysis ===\n${stepResults.analyzing}`
      : sourceContext;

    // Step 1: Character Basics (REQUIRED)
    if (shouldRunStep('character_basics')) {
      onProgress({ type: 'step_start', step: 'character_basics' });
      try {
        const raw = await callLLM(
          provider, apiKey, profile.modelName,
          enrichedContext,
          CHARACTER_BASICS_PROMPT,
          { temperature: 0.7, answerTokens: 3000, what: 'character basics', ...llmOpts }
        );
        stepResults.character_basics = parseLLMJson(raw);
        onProgress({
          type: 'step_complete',
          step: 'character_basics',
          snippet: stepResults.character_basics?.name || 'Basics generated',
        });
      } catch (error) {
        const msg = getErrorMessage(error, 'Character basics failed');
        errors.character_basics = msg;
        onProgress({ type: 'step_error', step: 'character_basics', error: msg });
        logger.error('[AIImport] Character basics step failed', { error: msg });
      }
    }

    if (!stepResults.character_basics?.name) {
      throw new Error('Failed to generate character basics — cannot proceed without a character name');
    }

    const charName = stepResults.character_basics.name;
    const charContext = `${enrichedContext}\n\nCharacter name: ${charName}`;

    // Steps 2 to 7 each read the source and the character's name and nothing
    // of one another, and each writes its own slot of `stepResults`, so they
    // are gathered here and run side by side below. Every one catches its own
    // failure (non-fatal), so one step's error never stops the others.
    const contentSteps: Array<() => Promise<void>> = [];

    // Step 2: First Message & Example Dialogues
    if (shouldRunStep('first_message')) contentSteps.push(async () => {
      onProgress({ type: 'step_start', step: 'first_message' });
      try {
        const raw = await callLLM(
          provider, apiKey, profile.modelName,
          charContext,
          FIRST_MESSAGE_PROMPT,
          { temperature: 0.8, answerTokens: 2500, what: 'first message', ...llmOpts }
        );
        stepResults.first_message = parseLLMJson(raw);
        onProgress({
          type: 'step_complete',
          step: 'first_message',
          snippet: getSnippet(stepResults.first_message?.firstMessage || ''),
        });
      } catch (error) {
        const msg = getErrorMessage(error, 'First message failed');
        errors.first_message = msg;
        onProgress({ type: 'step_error', step: 'first_message', error: msg });
        logger.warn('[AIImport] First message step failed (non-fatal)', { error: msg });
      }
    });

    // Step 3: System Prompts
    if (shouldRunStep('system_prompts')) contentSteps.push(async () => {
      onProgress({ type: 'step_start', step: 'system_prompts' });
      try {
        const raw = await callLLM(
          provider, apiKey, profile.modelName,
          charContext,
          SYSTEM_PROMPTS_PROMPT,
          { temperature: 0.7, answerTokens: 4000, what: 'system prompts', ...llmOpts }
        );
        stepResults.system_prompts = parseLLMJson(raw);
        onProgress({
          type: 'step_complete',
          step: 'system_prompts',
          snippet: `${stepResults.system_prompts?.length || 0} prompt(s) generated`,
        });
      } catch (error) {
        const msg = getErrorMessage(error, 'System prompts failed');
        errors.system_prompts = msg;
        onProgress({ type: 'step_error', step: 'system_prompts', error: msg });
        logger.warn('[AIImport] System prompts step failed (non-fatal)', { error: msg });
      }
    });

    // Step 4: Physical Descriptions
    if (shouldRunStep('physical_descriptions')) contentSteps.push(async () => {
      onProgress({ type: 'step_start', step: 'physical_descriptions' });
      try {
        const raw = await callLLM(
          provider, apiKey, profile.modelName,
          charContext,
          PHYSICAL_DESCRIPTIONS_PROMPT,
          { temperature: 0.7, answerTokens: 3500, what: 'physical descriptions', ...llmOpts }
        );
        stepResults.physical_descriptions = parseLLMJson(raw);
        if (!stepResults.physical_descriptions?.fullDescription?.trim()) {
          logger.warn('[AIImport] Physical descriptions step returned no fullDescription', {
            keys: Object.keys(stepResults.physical_descriptions ?? {}),
          });
        }
        onProgress({
          type: 'step_complete',
          step: 'physical_descriptions',
          snippet: getSnippet(stepResults.physical_descriptions?.shortPrompt || ''),
        });
      } catch (error) {
        const msg = getErrorMessage(error, 'Physical descriptions failed');
        errors.physical_descriptions = msg;
        onProgress({ type: 'step_error', step: 'physical_descriptions', error: msg });
        logger.warn('[AIImport] Physical descriptions step failed (non-fatal)', { error: msg });
      }
    });

    // Step 4b: Wardrobe Items
    if (shouldRunStep('wardrobe_items')) contentSteps.push(async () => {
      onProgress({ type: 'step_start', step: 'wardrobe_items' });
      try {
        const raw = await callLLM(
          provider, apiKey, profile.modelName,
          charContext,
          WARDROBE_ITEMS_PROMPT,
          { temperature: 0.7, answerTokens: 4000, what: 'wardrobe items', ...llmOpts }
        );
        const items = parseLLMJson<GeneratedWardrobeItem[]>(raw);
        stepResults.wardrobe_items = sanitizeGeneratedWardrobeItems(items);
        onProgress({
          type: 'step_complete',
          step: 'wardrobe_items',
          snippet: `${stepResults.wardrobe_items.length} wardrobe item(s) generated`,
        });
      } catch (error) {
        const msg = getErrorMessage(error, 'Wardrobe items failed');
        errors.wardrobe_items = msg;
        onProgress({ type: 'step_error', step: 'wardrobe_items', error: msg });
        logger.warn('[AIImport] Wardrobe items step failed (non-fatal)', { error: msg });
      }
    });

    // Step 5: Properties (pronouns + aliases; step keeps its historical name)
    if (shouldRunStep('pronouns')) contentSteps.push(async () => {
      onProgress({ type: 'step_start', step: 'pronouns' });
      try {
        const raw = await callLLM(
          provider, apiKey, profile.modelName,
          charContext,
          PROPERTIES_EXTRACTION_PROMPT,
          { temperature: 0.3, answerTokens: 300, what: 'pronouns and aliases', ...llmOpts }
        );
        const props = parseGeneratedProperties(raw);
        stepResults.pronouns = props.pronouns ?? undefined;
        stepResults.aliases = props.aliases;
        if (!props.pronouns) {
          logger.info('[AIImport] Pronouns not derivable from source — leaving null');
        }
        onProgress({
          type: 'step_complete',
          step: 'pronouns',
          snippet: describeGeneratedProperties(props, 'pronouns not derivable — left blank'),
        });
      } catch (error) {
        const msg = getErrorMessage(error, 'Properties extraction failed');
        errors.pronouns = msg;
        onProgress({ type: 'step_error', step: 'pronouns', error: msg });
        logger.warn('[AIImport] Properties step failed (non-fatal)', { error: msg });
      }
    });

    // Step 6: Memories (if requested)
    if (request.includeMemories && shouldRunStep('memories')) contentSteps.push(async () => {
      onProgress({ type: 'step_start', step: 'memories' });
      try {
        const raw = await callLLM(
          provider, apiKey, profile.modelName,
          charContext,
          MEMORIES_PROMPT,
          { temperature: 0.7, answerTokens: 5000, what: 'memories', ...llmOpts }
        );
        stepResults.memories = normalizeGeneratedMemories(parseLLMJson<unknown>(raw));
        onProgress({
          type: 'step_complete',
          step: 'memories',
          snippet: `${stepResults.memories?.length || 0} memories generated`,
        });
      } catch (error) {
        const msg = getErrorMessage(error, 'Memories failed');
        errors.memories = msg;
        onProgress({ type: 'step_error', step: 'memories', error: msg });
        logger.warn('[AIImport] Memories step failed (non-fatal)', { error: msg });
      }
    });

    // Step 7: Example Chats (if requested)
    if (request.includeChats && shouldRunStep('chats')) contentSteps.push(async () => {
      onProgress({ type: 'step_start', step: 'chats' });
      try {
        const raw = await callLLM(
          provider, apiKey, profile.modelName,
          charContext,
          CHATS_PROMPT,
          { temperature: 0.8, answerTokens: 5000, what: 'example chat', ...llmOpts }
        );
        const chat = normalizeGeneratedChat(parseLLMJson<unknown>(raw), charName);
        if (!chat) throw new Error('The model wrote no usable lines for the example chat');
        stepResults.chats = chat;
        onProgress({
          type: 'step_complete',
          step: 'chats',
          snippet: chat.title,
        });
      } catch (error) {
        const msg = getErrorMessage(error, 'Chat generation failed');
        errors.chats = msg;
        onProgress({ type: 'step_error', step: 'chats', error: msg });
        logger.warn('[AIImport] Chats step failed (non-fatal)', { error: msg });
      }
    });

    const { maxParallelCalls } = await readOr(
      CharacterGenerationSettingsSchema.parse({}),
      getCharacterGenerationSettings,
      'the run goes on at the default number of calls at once',
    );
    logger.debug('[AIImport] Running content steps', {
      stepCount: contentSteps.length,
      maxParallelCalls,
    });
    await mapLimited(contentSteps, maxParallelCalls, (step) => step());

    // Step 8: Assembly (no LLM call)
    onProgress({ type: 'step_start', step: 'assembly' });
    let exportData: QuilltapExport;
    try {
      // Get app version from package.json
      const appVersion = packageJson.version || '3.0.0';

      exportData = assembleQtapExport(stepResults, request.includeMemories, request.includeChats, appVersion);
      onProgress({
        type: 'step_complete',
        step: 'assembly',
        snippet: `${charName} assembled`,
      });
    } catch (error) {
      const msg = getErrorMessage(error, 'Assembly failed');
      errors.assembly = msg;
      onProgress({ type: 'step_error', step: 'assembly', error: msg });
      logger.error('[AIImport] Assembly step failed', { error: msg });

      // Assembly failure is fatal
      onProgress({
        type: 'done',
        error: msg,
        stepResults,
        errors,
      });
      return;
    }

    // Step 9: Validation (no LLM call)
    onProgress({ type: 'step_start', step: 'validation' });
    const validationResult = validateQtapExport(exportData);

    if (validationResult.valid) {
      onProgress({ type: 'step_complete', step: 'validation', snippet: 'Validation passed' });
    } else {
      logger.warn('[AIImport] Validation failed, attempting repair', {
        errorCount: validationResult.errors.length,
        errors: validationResult.errors.slice(0, 5),
      });
      onProgress({
        type: 'step_error',
        step: 'validation',
        error: `${validationResult.errors.length} validation error(s)`,
      });

      // Step 10: Repair (LLM call to fix validation errors, up to MAX_REPAIR_ATTEMPTS)
      // Determine which data sections have errors based on error paths
      const dataObj = exportData.data as unknown as Record<string, unknown>;
      const errorSections = new Set<string>();
      for (const err of validationResult.errors) {
        // Error paths look like "/data/memories/0/chatId: must be string"
        const match = err.match(/^\/data\/(\w+)\//);
        if (match) errorSections.add(match[1]);
      }

      let repaired = false;
      for (let attempt = 0; attempt < MAX_REPAIR_ATTEMPTS && !repaired; attempt++) {
        onProgress({ type: 'step_start', step: 'repair' });
        try {
          // Only repair sections that actually have errors
          const sectionsToRepair: Record<string, unknown> = {};
          for (const section of errorSections) {
            if (dataObj[section]) {
              sectionsToRepair[section] = dataObj[section];
            }
          }

          if (Object.keys(sectionsToRepair).length === 0) {
            // No identifiable sections to repair — skip LLM repair
            logger.warn('[AIImport] No repairable sections identified from error paths', {
              errors: validationResult.errors.slice(0, 5),
            });
            break;
          }

          const repairPrompt = `The following .qtap export data has validation errors. Fix the issues and return the corrected data as JSON.

Validation errors:
${validationResult.errors.join('\n')}

Current data (sections with errors only):
${JSON.stringify(sectionsToRepair, null, 2)}

Return ONLY a JSON object with the same section keys (${Object.keys(sectionsToRepair).join(', ')}), containing the corrected arrays. Do not change the structure, only fix the values that cause validation errors. If a field should be absent rather than null, remove it entirely.`;

          // The repair echoes every section it fixes, so its budget scales with
          // what it was sent (~3 characters a token, plus room to spare).
          const sectionsJsonLength = JSON.stringify(sectionsToRepair).length;
          const raw = await callLLM(
            provider, apiKey, profile.modelName,
            '',
            repairPrompt,
            {
              temperature: 0.5,
              answerTokens: Math.max(2000, Math.ceil(sectionsJsonLength / 3) + 1000),
              what: 'validation repair',
              ...llmOpts,
            }
          );

          const repairedSections = parseLLMJson<Record<string, unknown>>(raw);
          // Only apply repaired sections, don't touch other sections — and never
          // one that came back with fewer entries than it went in with: a repair
          // fixes values, it does not get to drop memories or wardrobe items.
          for (const section of Object.keys(sectionsToRepair)) {
            const before = sectionsToRepair[section];
            const after = repairedSections[section];
            if (!after) continue;
            if (Array.isArray(before) && (!Array.isArray(after) || after.length < before.length)) {
              logger.warn('[AIImport] Rejected a repair that shrank a section', {
                section,
                before: before.length,
                after: Array.isArray(after) ? after.length : typeof after,
              });
              continue;
            }
            dataObj[section] = after;
          }

          const revalidation = validateQtapExport(exportData);
          if (revalidation.valid) {
            repaired = true;
            onProgress({ type: 'step_complete', step: 'repair', snippet: 'Repair successful' });
            logger.info('[AIImport] Repair successful on attempt', { attempt: attempt + 1 });
          } else {
            onProgress({
              type: 'step_error',
              step: 'repair',
              error: `Repair attempt ${attempt + 1} still has errors`,
            });
            logger.warn('[AIImport] Repair attempt failed', {
              attempt: attempt + 1,
              remainingErrors: revalidation.errors.length,
            });
          }
        } catch (error) {
          const msg = getErrorMessage(error, 'Repair failed');
          onProgress({ type: 'step_error', step: 'repair', error: msg });
          logger.warn('[AIImport] Repair attempt error', { attempt: attempt + 1, error: msg });
        }
      }

      if (!repaired) {
        // Validation failed but we still return the data — let the user decide
        errors.validation = `Validation has ${validationResult.errors.length} error(s) that could not be auto-repaired`;
        logger.warn('[AIImport] Could not fully repair validation errors', {
          errorCount: validationResult.errors.length,
        });
      }
    }

    // Guarantee the structural scaffolding the import path requires survived
    // assembly and any LLM repair. Repair rewrites whole sections and models
    // strip nested ids/timestamps that the qtap schema doesn't enforce but the
    // DB schemas do; without this re-stamp those exports fail at create time.
    restampStructuralFields(exportData.data, new Date().toISOString());

    // Done
    logger.info('[AIImport] AI character import complete', {
      characterName: charName,
      stepsCompleted: Object.keys(stepResults).length,
      stepsWithErrors: Object.keys(errors).length,
    });

    onProgress({
      type: 'done',
      result: exportData,
      stepResults,
      errors: Object.keys(errors).length > 0 ? errors : undefined,
    });
  } catch (error) {
    const errorMessage = getErrorMessage(error, 'AI import failed');
    logger.error('[AIImport] Streaming generation failed', { error: errorMessage });
    onProgress({
      type: 'done',
      error: errorMessage,
      stepResults,
      errors: { ...errors, _fatal: errorMessage },
    });
  }
}
