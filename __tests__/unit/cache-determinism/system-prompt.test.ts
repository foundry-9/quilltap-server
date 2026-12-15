/**
 * Phase 3d: System-prompt determinism CI test.
 *
 * The provider prompt-cache architecture (Anthropic ephemeral, OpenAI
 * `prompt_cache_key`, Grok per-server cache, Gemini auto-cache) hinges on
 * the system block being byte-identical across turns within a chat. Any
 * non-determinism in `buildSystemPrompt` — Map iteration order, Date.now()
 * leaking through templates, etc. — defeats the cache.
 *
 * These tests assert two invariants for a fixed fixture:
 *
 * 1. `buildSystemPrompt(ctx)` is byte-identical when called twice in a row
 *    (no internal randomness).
 * 2. The hash of `buildSystemPrompt(ctx)` for the fixture matches a
 *    checked-in golden hash. Any drift fails CI; updating the golden is
 *    the explicit signal that an intentional structural change shipped.
 */

import { createHash } from 'node:crypto'
import {
  buildSystemPrompt,
  buildIdentityStack,
  IDENTITY_STACK_BUILDER_VERSION,
  type BuildSystemPromptOptions,
  type BuildIdentityStackOptions,
} from '@/lib/chat/context/system-prompt-builder'
import type { Character } from '@/lib/schemas/types'

const FIXTURE_CHARACTER: Character = {
  id: '11111111-1111-1111-1111-111111111111',
  name: 'Iris Volney',
  description: 'A junior cartographer with a keen eye for geometric anomalies.',
  personality: 'Methodical, sceptical, and easily charmed by elegant proofs.',
  aliases: ['Vee', 'The Mapmaker'],
  pronouns: { subject: 'she', object: 'her', possessive: 'hers' },
  systemPrompts: [
    {
      id: '22222222-2222-2222-2222-222222222222',
      name: 'default',
      content: 'You are a careful cartographer; you reason from triangulation, not flourish.',
      isDefault: true,
      createdAt: '2025-01-01T00:00:00.000Z',
      updatedAt: '2025-01-01T00:00:00.000Z',
    },
  ],
  scenarios: [],
  exampleDialogues: '"Two readings off — never one." Iris tapped the brass dial of her sextant.',
  physicalDescription: {
    id: '33333333-3333-3333-3333-333333333333',
    shortPrompt: 'auburn hair, ink-stained fingers, brass goggles around her neck',
    mediumPrompt: '',
    longPrompt: '',
    completePrompt: '',
    fullDescription: '',
  } as NonNullable<Character['physicalDescription']>,
  defaultImageProfileId: null,
  imageProfileId: null,
  defaultConnectionProfileId: null,
  selectedSystemPromptId: '22222222-2222-2222-2222-222222222222',
  createdAt: '2025-01-01T00:00:00.000Z',
  updatedAt: '2025-01-01T00:00:00.000Z',
} as unknown as Character

const FIXTURE_OPTIONS: BuildSystemPromptOptions = {
  character: FIXTURE_CHARACTER,
  userCharacter: { name: 'Wren', description: 'a passing scholar' },
  roleplayTemplate: { systemPrompt: 'Respond in measured prose. Do not break role.' },
  toolInstructions: 'When invoking tools, do so via tool_use blocks; never narrate the call.',
  selectedSystemPromptId: '22222222-2222-2222-2222-222222222222',
  scenarioText: 'A draughty observatory two hours past midnight.',
  precompiledIdentityStack: null,
}

/**
 * The same fixture with a Taboo list. The base fixture deliberately carries no
 * `tabooPhrases` — an instance that never touches the feature must keep the
 * golden above unchanged — so the rendered section needs a golden of its own.
 */
const FIXTURE_OPTIONS_WITH_TABOO: BuildSystemPromptOptions = {
  ...FIXTURE_OPTIONS,
  tabooPhrases: ["that's not nothing", 'weight-bearing'],
}

/** The identity-stack slice of the fixture, for the builder-version golden. */
const FIXTURE_STACK_ARGS: BuildIdentityStackOptions = {
  character: FIXTURE_CHARACTER,
  userCharacter: FIXTURE_OPTIONS.userCharacter,
  selectedSystemPromptId: FIXTURE_OPTIONS.selectedSystemPromptId,
  scenarioText: FIXTURE_OPTIONS.scenarioText,
}

function hash(s: string): string {
  return createHash('sha256').update(s, 'utf8').digest('hex').slice(0, 16)
}

/**
 * Append-only. A new entry is the record that a structural change to
 * `buildIdentityStack`'s output shipped, alongside a bump of
 * `IDENTITY_STACK_BUILDER_VERSION` — the stamp that invalidates every chat's
 * cached `compiledIdentityStacks` so old chats pick up the new wording.
 * Both directions are forced: change the wording without bumping and the hash
 * mismatches; bump without registering a golden here and the lookup fails.
 */
const IDENTITY_STACK_GOLDENS: Record<number, string> = {
  // 1 (2026-08-22): stamp introduced, output-neutral — the hash is the wording
  //   as it stood before the person-consistency change.
  1: '8b4320bf790721ee',
  // 2 (2026-08-22): person-consistency wording — aliases/pronouns/appearance
  //   moved to second person, referent-fixing wrappers added to manifesto/
  //   personality/example dialogues. See
  //   docs/developer/features/complete/prompt-person-consistency.md §3.1–3.2.
  2: '1408705ab29bb3ba',
  // 3 (2026-11-06): the physical description's name and usage context were
  //   retired — the appearance line is now "This is how you look: …" with no
  //   quoted label (it was always "default" for a vault character) and no
  //   "(best used: …)" note.
  3: '5ba4cb7896b87c9d',
  // 4 (2026-12-14): a seat with no usable selected prompt takes the
  //   character's default through `resolveDefaultSystemPrompt` (column, then
  //   flag, then first) instead of the first flagged prompt (#676). Output-
  //   neutral for this fixture, which selects its prompt; the bump rebuilds
  //   stacks cached from a flag that disagreed with the column.
  4: '5ba4cb7896b87c9d',
}

describe('cache-determinism: system prompt', () => {
  it('buildSystemPrompt is byte-identical across consecutive calls', () => {
    const a = buildSystemPrompt(FIXTURE_OPTIONS)
    const b = buildSystemPrompt(FIXTURE_OPTIONS)
    expect(b).toBe(a)
  })

  it('buildIdentityStack is byte-identical across consecutive calls', () => {
    const a = buildIdentityStack(FIXTURE_STACK_ARGS)
    const b = buildIdentityStack(FIXTURE_STACK_ARGS)
    expect(b).toBe(a)
  })

  it('the identity-stack golden is registered for the current builder version', () => {
    const expected = IDENTITY_STACK_GOLDENS[IDENTITY_STACK_BUILDER_VERSION]
    // Bumped IDENTITY_STACK_BUILDER_VERSION without registering a golden → fails here.
    expect(expected).toBeDefined()
    const actual = hash(buildIdentityStack(FIXTURE_STACK_ARGS))
    if (actual !== expected) {
      console.error(
        '[cache-determinism] identity-stack hash drift\n' +
        `  expected: ${expected}\n` +
        `  actual:   ${actual}\n` +
        '  buildIdentityStack\'s output changed. If intentional, bump\n' +
        '  IDENTITY_STACK_BUILDER_VERSION (lib/chat/context/system-prompt-builder.ts)\n' +
        '  and register the new hash in IDENTITY_STACK_GOLDENS — the bump is what\n' +
        '  invalidates every chat\'s cached compiledIdentityStacks so existing\n' +
        '  chats pick up the change.',
      )
    }
    // Changed the wording without bumping the version → fails here.
    expect(actual).toBe(expected)
  })

  // Golden history — each entry is an intentional wording/structure change.
  //   bd27b1ca407d9901 → 7517f7d9b496d20b  (2026-08-22) tool reinforcement moved
  //     to second person: "When you use workspace tools, you CALL them — you do
  //     not merely describe calling them." Previously third person via a pronoun
  //     lookup whose `|| 'they'` default rendered the ungrammatical "they CALLS
  //     them". Verified as the sole delta: the diff touches only comments and
  //     that one template literal, and the prompt is otherwise byte-identical.
  //     See docs/developer/features/complete/prompt-person-consistency.md §3.1a.
  //   7517f7d9b496d20b → 937ea8197a65d022  (2026-08-22) person-consistency
  //     wording in the identity stack (builder version 2): aliases, pronouns,
  //     and physical-appearance blocks moved to second person; referent-fixing
  //     wrappers added to manifesto/personality/example dialogues. Verified as
  //     the sole delta: the diff touches only those six template literals (plus
  //     comments). See prompt-person-consistency.md §3.1–3.2.
  //   937ea8197a65d022 → e38cd30373a0b89c  (2026-11-06) the physical
  //     description's name and usage context retired (builder version 3):
  //     the appearance line drops its quoted label and "(best used: …)" note.
  //   e38cd30373a0b89c → ffbcbb1ad0cd36a4  (2026-11-18) the story-character
  //     section ("## Playing your part") added for roleplay characters, after
  //     the Taboo section and before the standing instructions. NOT an
  //     identity-stack change: the stack golden above is untouched and the
  //     builder version stays at 3. An assistant-kind character's prompt is
  //     unchanged (story-character-section.test.ts holds that).
  //     See docs/developer/features/complete/roleplay-character-latitude.md §5.1.
  it('buildSystemPrompt fixture hash matches checked-in golden', () => {
    const golden = process.env.UPDATE_GOLDEN_PROMPT_HASH === '1'
      ? hash(buildSystemPrompt(FIXTURE_OPTIONS))
      : 'ffbcbb1ad0cd36a4'
    const actual = hash(buildSystemPrompt(FIXTURE_OPTIONS))
    if (actual !== golden) {
      // Surface the new hash so the engineer can update the golden
      // intentionally if the change was meant.
      console.error(
        '[cache-determinism] system-prompt hash drift\n' +
        `  expected: ${golden}\n` +
        `  actual:   ${actual}\n` +
        '  Update the golden (after confirming the change is intentional) by\n' +
        '  re-running the test with UPDATE_GOLDEN_PROMPT_HASH=1 and copying\n' +
        '  the printed hash into the test source.',
      )
    }
    expect(actual).toBe(golden)
  })

  it('buildSystemPrompt with a Taboo list is byte-identical across consecutive calls', () => {
    const a = buildSystemPrompt(FIXTURE_OPTIONS_WITH_TABOO)
    const b = buildSystemPrompt(FIXTURE_OPTIONS_WITH_TABOO)
    expect(b).toBe(a)
  })

  // Golden history: 911204033cd41164 → 74c9b488b4a1517c (2026-08-22), the same
  // second-person tool-reinforcement change as the base golden above.
  // 74c9b488b4a1517c → bc37032e92411263 (2026-08-22), the same identity-stack
  // person-consistency wording (builder version 2) as the base golden above.
  // bc37032e92411263 → 9eb848b166a7f17f (2026-11-06), the retired appearance
  // label and usage context (builder version 3).
  // 9eb848b166a7f17f → a96c7ca8f76e6254 (2026-11-18), the same story-character
  // section as the base golden above.
  it('buildSystemPrompt with a Taboo list matches its own checked-in golden', () => {
    const golden = process.env.UPDATE_GOLDEN_PROMPT_HASH === '1'
      ? hash(buildSystemPrompt(FIXTURE_OPTIONS_WITH_TABOO))
      : 'a96c7ca8f76e6254'
    const actual = hash(buildSystemPrompt(FIXTURE_OPTIONS_WITH_TABOO))
    if (actual !== golden) {
      console.error(
        '[cache-determinism] system-prompt (with Taboo) hash drift\n' +
        `  expected: ${golden}\n` +
        `  actual:   ${actual}\n` +
        '  Update the golden (after confirming the change is intentional) by\n' +
        '  re-running the test with UPDATE_GOLDEN_PROMPT_HASH=1 and copying\n' +
        '  the printed hash into the test source.',
      )
    }
    expect(actual).toBe(golden)
  })

  it('the identity-stack blocks address the character in second person', () => {
    // Pinned separately from the hash so a regression to third person fails
    // with a readable message instead of an opaque digest. These are the §3.1
    // blocks 5–7 and §3.2 wrappers of prompt-person-consistency.md; the old
    // wording spoke ABOUT the character ("This character also goes by…",
    // "Always use these pronouns when referring to this character") inside a
    // prompt whose preamble binds "You are {{char}}".
    const stack = buildIdentityStack(FIXTURE_STACK_ARGS)
    expect(stack).toContain('You also go by: Vee, The Mapmaker. Others may address you by any of these names.')
    expect(stack).toContain('Your pronouns are she/her/hers. Use them whenever you refer to yourself in narration, and expect others to use them for you.')
    expect(stack).toContain('This is how you look: auburn hair')
    expect(stack).not.toContain('best used')
    expect(stack).toContain('## Character Personality\nThe following is what you know about yourself. Others do not see it unless you show them.')
    expect(stack).toContain('## Example Dialogue Style\nThis is how you speak.')
    expect(stack).not.toContain('This character')
  })

  it('the manifesto wrapper fixes the referent as the character themselves', () => {
    // The base fixture carries no manifesto, so the wrapper is pinned here on a
    // variant. The wrapper — not the author's own person — is what makes a
    // body like "Friday is warm" still read as self-knowledge.
    const stack = buildIdentityStack({
      ...FIXTURE_STACK_ARGS,
      character: { ...FIXTURE_CHARACTER, manifesto: 'Two readings, never one.' } as Character,
    })
    expect(stack).toContain('## Character Manifesto\nThe following you hold as true about yourself, without question.\nTwo readings, never one.')
  })

  it('the tool reinforcement addresses the character directly, with no pronoun lookup', () => {
    // Pinned separately from the hash so a regression to third person fails with
    // a readable message instead of an opaque digest. The fixture carries
    // she/her/hers, so any reintroduced pronoun lookup would surface here as
    // "she CALLS them"; the old no-pronoun default produced "they CALLS them",
    // which did not agree with its own verb.
    const prompt = buildSystemPrompt(FIXTURE_OPTIONS)
    expect(prompt).toContain('When you use workspace tools, you CALL them')
    expect(prompt).not.toContain('CALLS them')
    expect(prompt).not.toContain(FIXTURE_CHARACTER.name + ' uses workspace tools')
  })

  it('subprompts render under the base prompt as titled second-person blocks', () => {
    // Subprompts are per-chat input, so they are pinned on a variant rather
    // than the golden fixture: a seat with none selected must hash exactly
    // as before the feature (no builder-version bump needed), and a seat with
    // some selected gets them directly after the system prompt, template-
    // processed, each under its own title.
    const stack = buildIdentityStack({
      ...FIXTURE_STACK_ARGS,
      subprompts: [
        { title: 'Be terse', content: 'You keep every reply under three sentences, {{char}}.' },
        { title: 'No spoilers', content: 'You never reveal the ending.' },
      ],
    })
    const base = buildIdentityStack(FIXTURE_STACK_ARGS)
    expect(stack).toContain(
      '## Additional Instructions\nThe following also apply to you in this conversation.\n' +
      '### Be terse\nYou keep every reply under three sentences, Iris Volney.\n\n' +
      '### No spoilers\nYou never reveal the ending.',
    )
    // Placement: after the base prompt, before the (first) author-carried block.
    const promptIdx = stack.indexOf('You are a careful cartographer')
    const subIdx = stack.indexOf('## Additional Instructions')
    const personalityIdx = stack.indexOf('## Character Personality')
    expect(promptIdx).toBeLessThan(subIdx)
    expect(subIdx).toBeLessThan(personalityIdx)
    // Everything outside the inserted block is untouched.
    expect(stack.replace(/\n\n\n## Additional Instructions[\s\S]*?(?=\n\n\n## Character Personality)/, '')).toBe(base)
  })

  it('an empty subprompt list leaves the identity stack byte-identical to no option at all', () => {
    expect(buildIdentityStack({ ...FIXTURE_STACK_ARGS, subprompts: [] })).toBe(buildIdentityStack(FIXTURE_STACK_ARGS))
    expect(buildSystemPrompt({ ...FIXTURE_OPTIONS, subprompts: [] })).toBe(buildSystemPrompt(FIXTURE_OPTIONS))
  })

  /**
   * Character progressions are a per-turn clock. If one ever reached block 1
   * the cache would be bisected on every single turn, this suite's golden
   * would drift on the wall clock, and the 30-turn stability eval would go
   * red. The feature is built as a TRAILING per-turn section for exactly that
   * reason, and neither `IDENTITY_STACK_BUILDER_VERSION` nor
   * `PROMPT_CACHE_STRUCTURE_VERSION` is bumped by it.
   *
   * This is the negative guarantee, asserted rather than assumed: a character
   * carrying progressions hashes exactly as one carrying none.
   */
  it('a character carrying progressions leaves block 1 byte-identical', () => {
    const carrying: Character = {
      ...FIXTURE_CHARACTER,
      metadata: {
        faction: 'Ordo Aurum',
        progressions: {
          cannon: {
            name: 'Cannon recharge',
            startTime: '2026-09-08T14:00:00Z',
            endTime: '2026-09-08T14:10:00Z',
            timeIncrement: 'minute',
          },
        },
      },
    }
    expect(buildSystemPrompt({ ...FIXTURE_OPTIONS, character: carrying })).toBe(
      buildSystemPrompt(FIXTURE_OPTIONS),
    )
    expect(buildIdentityStack({ ...FIXTURE_STACK_ARGS, character: carrying })).toBe(
      buildIdentityStack(FIXTURE_STACK_ARGS),
    )
  })

  it('an empty Taboo list leaves the prompt byte-identical to no Taboo option at all', () => {
    // This is what keeps the golden above stable for every instance that never
    // touches the feature: empty ⇒ the section is omitted entirely, header and
    // all, rather than rendered as an empty block.
    const empty = buildSystemPrompt({ ...FIXTURE_OPTIONS, tabooPhrases: [] })
    expect(empty).toBe(buildSystemPrompt(FIXTURE_OPTIONS))
  })
})
