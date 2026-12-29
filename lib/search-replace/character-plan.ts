/**
 * What a search and replace does to one character's own text.
 *
 * The list of fields a rewrite covers, and the door each is written through,
 * lives here once: a character's Rename / Replace and the Library's global
 * Search & Replace both plan with {@link planCharacterRewrite} and write with
 * {@link applyCharacterRewrite}.
 *
 * `name` lands on the row; everything else is vault-managed and is routed
 * there by `CharactersRepository.update`. Prompts and scenarios are written
 * one item at a time, never as a whole array through `update()`.
 *
 * @module search-replace/character-plan
 */

import type { RequestContext } from '@/lib/api/middleware';
import type { CharacterUpdate } from '@/lib/database/repositories/characters.repository';
import type {
  Character,
  CharacterScenario,
  CharacterSystemPrompt,
  PhysicalDescription,
} from '@/lib/schemas/character.types';
import type { TextMatcher } from './text-matcher';

type Repos = RequestContext['repos'];

/** One field a matcher changed. */
export interface TextRewriteHit {
  /** `name`, `alias`, `scenario.title`, `systemPrompt.content`, `physicalDescription.shortPrompt`, … */
  field: string;
  /** Where the field is, for a person: "Character: Bob", "Scenario: The Docks". */
  location: string;
  /** The matcher that hit. */
  matcher: TextMatcher;
  /** The text as it stood when this matcher ran. */
  before: string;
  occurrences: number;
}

/**
 * Run each matcher over one string in turn (a rename runs the new name first,
 * then its aliases), recording a hit per matcher that changed it.
 */
export function rewriteText(
  value: string | null | undefined,
  matchers: readonly TextMatcher[],
  field: string,
  location: string,
  hits: TextRewriteHit[],
): { value: string | null | undefined; occurrences: number } {
  if (typeof value !== 'string') return { value, occurrences: 0 };

  let current = value;
  let total = 0;
  for (const matcher of matchers) {
    const replaced = matcher.replace(current);
    if (replaced.count === 0) continue;
    hits.push({ field, location, matcher, before: current, occurrences: replaced.count });
    current = replaced.text;
    total += replaced.count;
  }
  return { value: current, occurrences: total };
}

export interface CharacterRewritePlan {
  /** Scalar fields, aliases and the physical description, for `characters.update`. */
  update: CharacterUpdate;
  /** The scenarios that changed, whole. */
  scenarios: CharacterScenario[];
  /** The system prompts that changed, whole. */
  systemPrompts: CharacterSystemPrompt[];
  hits: TextRewriteHit[];
  /** Occurrences in the character's fields, aliases, prompts and scenarios. */
  fieldOccurrences: number;
  /** Occurrences in the physical description and its prompt variants. */
  physicalOccurrences: number;
}

const SCALAR_FIELDS = [
  'name', 'title', 'identity', 'description', 'manifesto',
  'personality', 'firstMessage', 'exampleDialogues',
] as const satisfies readonly (keyof Character)[];

const SCENARIO_FIELDS = ['title', 'content', 'description'] as const satisfies readonly (keyof CharacterScenario)[];

const SYSTEM_PROMPT_FIELDS = ['name', 'content'] as const satisfies readonly (keyof CharacterSystemPrompt)[];

const PHYSICAL_FIELDS = [
  'headAndShouldersPrompt', 'shortPrompt',
  'mediumPrompt', 'longPrompt', 'completePrompt', 'fullDescription',
] as const satisfies readonly (keyof PhysicalDescription)[];

/** True when the plan would write nothing. */
export function characterRewriteIsEmpty(plan: CharacterRewritePlan): boolean {
  return plan.fieldOccurrences + plan.physicalOccurrences === 0;
}

/**
 * Plan the rewrite of one character (hydrated: vault fields read back).
 * Pure; nothing is written.
 */
export function planCharacterRewrite(
  character: Character,
  matchers: readonly TextMatcher[],
): CharacterRewritePlan {
  const plan: CharacterRewritePlan = {
    update: {},
    scenarios: [],
    systemPrompts: [],
    hits: [],
    fieldOccurrences: 0,
    physicalOccurrences: 0,
  };
  const location = `Character: ${character.name}`;
  const now = () => new Date().toISOString();

  // 1. Scalar fields. `name` lands on the DB row; the rest are vault-managed.
  for (const field of SCALAR_FIELDS) {
    const { value, occurrences } = rewriteText(
      character[field] as string | null | undefined,
      matchers,
      field,
      location,
      plan.hits,
    );
    if (occurrences > 0) {
      (plan.update as Record<string, unknown>)[field] = value;
      plan.fieldOccurrences += occurrences;
    }
  }

  // 2. Aliases (an array of name-like strings).
  if (character.aliases && character.aliases.length > 0) {
    let changed = false;
    const aliases = character.aliases.map((alias) => {
      const { value, occurrences } = rewriteText(alias, matchers, 'alias', location, plan.hits);
      if (occurrences > 0) {
        changed = true;
        plan.fieldOccurrences += occurrences;
      }
      return typeof value === 'string' ? value : alias;
    });
    if (changed) plan.update.aliases = aliases;
  }

  // 3. Scenarios (title / content / description).
  for (const scenario of character.scenarios ?? []) {
    const next = { ...scenario };
    const scenarioLocation = `Scenario: ${scenario.title}`;
    let touched = false;
    for (const field of SCENARIO_FIELDS) {
      const { value, occurrences } = rewriteText(
        scenario[field] as string | null | undefined,
        matchers,
        `scenario.${field}`,
        scenarioLocation,
        plan.hits,
      );
      if (occurrences > 0) {
        (next as Record<string, unknown>)[field] = value;
        plan.fieldOccurrences += occurrences;
        touched = true;
      }
    }
    if (touched) {
      next.updatedAt = now();
      plan.scenarios.push(next);
    }
  }

  // 4. System prompts (name / content).
  for (const prompt of character.systemPrompts ?? []) {
    const next = { ...prompt };
    const promptLocation = `System Prompt: ${prompt.name}`;
    let touched = false;
    for (const field of SYSTEM_PROMPT_FIELDS) {
      const { value, occurrences } = rewriteText(
        prompt[field] as string | null | undefined,
        matchers,
        `systemPrompt.${field}`,
        promptLocation,
        plan.hits,
      );
      if (occurrences > 0) {
        (next as Record<string, unknown>)[field] = value;
        plan.fieldOccurrences += occurrences;
        touched = true;
      }
    }
    if (touched) {
      next.updatedAt = now();
      plan.systemPrompts.push(next);
    }
  }

  // 5. Physical description (one object and its prompt variants).
  const physical = character.physicalDescription;
  if (physical) {
    const next: PhysicalDescription = { ...physical };
    let touched = false;
    for (const field of PHYSICAL_FIELDS) {
      const { value, occurrences } = rewriteText(
        physical[field] as string | null | undefined,
        matchers,
        `physicalDescription.${field}`,
        'Physical description',
        plan.hits,
      );
      if (occurrences > 0) {
        (next as Record<string, unknown>)[field] = value;
        plan.physicalOccurrences += occurrences;
        touched = true;
      }
    }
    if (touched) {
      next.updatedAt = now();
      plan.update.physicalDescription = next;
    }
  }

  return plan;
}

/**
 * Write a plan through the character's own doors. The vault files touched are
 * re-chunked and queued for embedding by their writes; a rename also renames
 * the character's vault (`reconcileStoreNames`, the repository's hook).
 * False when nothing was written, because the character has gone, or the only
 * scenario or prompt there was to rewrite. One that went beside others that
 * were written is left out. An empty plan writes nothing either, so a caller
 * asks {@link characterRewriteIsEmpty} first.
 */
export async function applyCharacterRewrite(
  repos: Pick<Repos, 'characters'>,
  characterId: string,
  plan: CharacterRewritePlan,
): Promise<boolean> {
  let written = 0;
  if (Object.keys(plan.update).length > 0) {
    if ((await repos.characters.update(characterId, plan.update)) === null) return false;
    written++;
  }
  for (const scenario of plan.scenarios) {
    const updated = await repos.characters.updateScenario(characterId, scenario.id, {
      title: scenario.title,
      content: scenario.content,
      ...(scenario.description !== undefined && { description: scenario.description }),
    });
    if (updated !== null) written++;
  }
  // A prompt rewrite never moves the default: the flag is carried as it is.
  for (const prompt of plan.systemPrompts) {
    const updated = await repos.characters.updateSystemPrompt(characterId, prompt.id, {
      name: prompt.name,
      content: prompt.content,
    });
    if (updated !== null) written++;
  }
  return written > 0;
}
