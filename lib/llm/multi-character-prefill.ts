/**
 * Multi-character turn anchoring — the `[Name]` assistant prefill switch.
 *
 * In a multi-character chat every reply is anchored to the character whose
 * turn it is, by one of two routes:
 *
 *   - **prefill** — the request ends with an assistant message containing
 *     `[Character Name]`, so the model structurally continues only that
 *     character's line;
 *   - **prose** — an instruction is appended to the system message instead,
 *     leaving the conversation ending on a user message.
 *
 * Which route suits a profile is a property of the model on the other end,
 * not of the provider, so it lives on the connection profile as
 * `multiCharacterPrefill`. Reasons to turn it off:
 *
 *   - Anthropic 4.6+ **rejects** a request that ends with an assistant message
 *     ("This model does not support assistant message prefill"), which is why
 *     Anthropic profiles default to off — and so does any profile whose model
 *     is Claude served through another provider (OpenRouter, NanoGPT, an
 *     OpenAI-compatible proxy): the refusal travels with the model. It holds
 *     whether or not thinking is on.
 *   - A model that will run a **thinking** turn. Two providers are on record
 *     breaking on a prefill only while thinking — Ollama never opens the
 *     reasoning block behind a prefilled turn, so `message.thinking` comes
 *     back empty (bug 68), and DeepSeek 400s demanding the
 *     `reasoning_content` that produced an assistant turn a synthetic prefill
 *     never had (bug 85). They are also the population that needs the anchor
 *     least: a model spending tokens working out whose turn it is does not
 *     need `[Name]` put in its mouth. The question is asked per profile
 *     through `lib/llm/thinking-turn`, not per provider, so a thinking-off
 *     Ollama or DeepSeek profile keeps the stronger anchor.
 *   - Some models visibly spend their reply working out whether `[Name]` was
 *     an instruction to them or a previous speaker's slip.
 *
 * The prefill is off by default (since 4.16) and opt-in per profile; see
 * {@link DEFAULT_MULTI_CHARACTER_PREFILL}. The reasons above are why the
 * profile editor still warns when it is ticked on a model that refuses or
 * thinks.
 *
 * This module is the single source of truth for both the default and the
 * resolution. Never read `profile.multiCharacterPrefill` directly — a null
 * there means "never chosen" (a row older than
 * `add-profile-multi-character-prefill-field-v1`, or a profile imported from a
 * pre-4.9 bundle), and only `profileUsesNamePrefill` knows what that means.
 *
 * @module lib/llm/multi-character-prefill
 */

/**
 * Providers whose models cannot take an assistant prefill at all, thinking or
 * not. Anthropic is the only genuine member: 4.6+ hard-rejects an assistant
 * tail. Resist adding a provider here because one of its *models* misbehaves —
 * that is what `runsThinkingTurn` is for (bug 85).
 */
const PREFILL_HOSTILE_PROVIDERS = new Set(['ANTHROPIC'])

/**
 * A Claude model, by name, whoever serves it: `anthropic/claude-sonnet-5`
 * (OpenRouter), `claude-sonnet-4-6` (NanoGPT, an OpenAI-compatible proxy),
 * `us.anthropic.claude-…` (Bedrock-style ids). Anthropic's refusal of an
 * assistant tail travels with the model through every gateway, so a gateway
 * profile pointed at Claude fails exactly as an Anthropic one would — every
 * multi-character turn, the opening greeting included.
 */
const CLAUDE_MODEL_PATTERN = /(^|[^a-z0-9])claude([^a-z0-9]|$)/i

/** Whether a model name names an Anthropic Claude model, on any provider. */
export function isClaudeModelName(modelName: string | null | undefined): boolean {
  return !!modelName && CLAUDE_MODEL_PATTERN.test(modelName)
}

/**
 * Whether the model on the other end refuses a request that ends with an
 * assistant message: an Anthropic profile, or a Claude model served through
 * any other provider. Holds whether or not thinking is on.
 */
export function refusesAssistantPrefill(
  provider: string | null | undefined,
  modelName?: string | null
): boolean {
  if (provider && PREFILL_HOSTILE_PROVIDERS.has(provider.toUpperCase())) return true
  return isClaudeModelName(modelName)
}

/**
 * The value a profile starts with, and what a profile that never chose (null)
 * resolves to: **off**. Since 4.16 the prose anchor is the default for every
 * provider and model. Current models — the small and low-context ones
 * included — take the prose instruction well, while a trailing assistant
 * `[Name]` message is refused outright by Claude (4.6+), breaks thinking
 * turns (bugs 68 and 85), and leaks raw chat-template tokens out of some
 * gateway-hosted open-weight models (DeepSeek-V3.1 through NanoGPT answered
 * a fresh instance's opening greeting with `<｜begin▁of▁sentence｜>` and
 * scraped-web junk). The prefill remains an opt-in per profile, for a weak
 * model that keeps writing other characters' lines.
 */
export const DEFAULT_MULTI_CHARACTER_PREFILL = false

/**
 * Whether this profile anchors a multi-character turn with the `[Name]`
 * prefill. An explicit stored choice always wins — the tri-state exists so
 * the user may opt in — and a null/absent one falls back to
 * {@link DEFAULT_MULTI_CHARACTER_PREFILL}.
 */
export function profileUsesNamePrefill(profile: {
  multiCharacterPrefill?: boolean | null
}): boolean {
  if (typeof profile.multiCharacterPrefill === 'boolean') {
    return profile.multiCharacterPrefill
  }
  return DEFAULT_MULTI_CHARACTER_PREFILL
}
