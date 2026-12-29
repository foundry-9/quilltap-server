/**
 * Seeding the connection-profile columns an *older* archive cannot carry.
 *
 * Backup/restore and `.qtap` import are both schema-driven: an entity is
 * re-inserted by spreading whatever the archive held, so a column added to the
 * Zod schema rides along for free. That is only true for a column the archive
 * actually *has*. A key absent from the archive is absent from the INSERT, and
 * SQLite then applies the table DEFAULT — which is the right answer for a
 * brand-new row and the wrong one for a profile whose owner made a choice
 * before the column existed.
 *
 * Two columns on `connection_profiles` are in that position, both of them
 * decided by a migration on the upgrade path and by nothing at all on the
 * restore/import path:
 *
 * - **`supportsImageUpload`** (4.3+) — `DEFAULT 0`. Restoring a pre-4.3 archive
 *   stripped image upload from every profile that had it. Seeded here from the
 *   historic per-provider capability map, which is what
 *   `add-profile-supports-image-upload-field-v1` did to the same rows in place.
 * - **`multiCharacterPrefill`** (4.9+) — `DEFAULT 1`. Restoring a pre-4.9
 *   archive turned the `[Name]` assistant prefill ON, including for Anthropic
 *   profiles, where 4.6+ rejects an assistant tail outright and every
 *   multi-character turn then fails. Seeded here as an explicit `null` — the
 *   documented "never chosen" state — so `profileUsesNamePrefill()` resolves
 *   the default (off since 4.16) instead of a table default nobody picked.
 *   A *stored* `true` from before 4.16 is that version's default and is cleared
 *   before this is asked, by the version of the file (`lib/backup/row-repairs.ts`).
 *
 * The 4.10 fallback-chain columns — **`fallbackProfileId`** and
 * **`allowTierFallback`** — are named here too, but for a different reason.
 * Their table DEFAULTs (NULL and 0) *are* the neutral answer: a profile from
 * an archive that predates them simply has no understudy, which is exactly
 * how it behaved before the columns existed. What they need instead is a
 * sanity check, because `fallbackProfileId` is the module's first column
 * holding a *reference*: a hand-edited bundle can name the profile itself,
 * and a self-referential chain is the one shape config validation forbids.
 *
 * The 5.0 **`modelClassSource`** is judged from the archive's own limits (see
 * below), and **`capability`** is seeded as an explicit `null`, not stated.
 *
 * The 4.14.2 usage ledgers replace an older combined usage total; an archive
 * carrying the old keys has them mapped to the chat ledger (see below).
 *
 * Both restore and import call this, so the two paths cannot drift: a `.qtap`
 * bundle and a backup ZIP carrying the same profile land the same row.
 *
 * @module lib/llm/connection-profile-legacy-fields
 */

import type { ConnectionProfile } from '@/lib/schemas/types';
import { DEFAULT_MAX_IMAGES_PER_REQUEST, DEFAULT_TOOL_RESULT_VERBATIM_TURNS } from '@/lib/schemas/profile.types';
import { judgeUnsourcedModelClass } from '@/lib/llm/model-classes';

/**
 * The providers whose models could accept an image before the flag became
 * per-profile. Frozen historic data, not a live capability map — a provider
 * that gains vision today gets it from the profile editor, never from here.
 *
 * Matched case-insensitively. `ProviderEnum` is `z.string().min(1)` — a
 * plugin-supplied id, not a closed enum — so nothing guarantees the stored
 * casing, least of all in an archive old enough to be missing the column.
 * `refusesAssistantPrefill()` normalises for the same reason.
 */
const LEGACY_IMAGE_CAPABLE_PROVIDERS = new Set(['OPENAI', 'ANTHROPIC', 'GOOGLE', 'GROK']);

/**
 * Fill in the columns an archive older than them could not have carried.
 *
 * Returns a copy: a key the archive *did* carry is never touched, including a
 * stored `false` and a stored `null`.
 */
export function seedLegacyConnectionProfileFields<T extends Partial<ConnectionProfile>>(
  profile: T
): T {
  const seeded = { ...profile };

  if (seeded.supportsImageUpload === undefined) {
    // Total over junk: an archive is data, not a contract, and a hand-edited
    // bundle can hold a number or an object here. `??` would guard only
    // null/undefined and let everything else reach `.toUpperCase` — a throw
    // from a *seeding* helper is the wrong shape of failure for one bad record
    // (bug 105).
    const provider = typeof seeded.provider === 'string' ? seeded.provider : '';
    seeded.supportsImageUpload = LEGACY_IMAGE_CAPABLE_PROVIDERS.has(provider.toUpperCase());
  }

  // Absent is NOT the same as unset here: the column is a tri-state, and only
  // an explicit null reads back as "never chosen".
  if (seeded.multiCharacterPrefill === undefined) {
    seeded.multiCharacterPrefill = null;
  }

  // Fallback chain (4.10). Absent means "no understudy named", which is both
  // the table DEFAULT and the pre-column behaviour — stated explicitly so a
  // later change to either DEFAULT can't quietly rewrite a restored profile.
  if (seeded.fallbackProfileId === undefined) {
    seeded.fallbackProfileId = null;
  }
  if (seeded.allowTierFallback === undefined) {
    seeded.allowTierFallback = false;
  }

  // Vision cap (4.12). The table DEFAULT is the documented default, so this
  // only states it — a pre-4.12 profile gets the same cap a new one does.
  if (seeded.maxImagesPerRequest === undefined) {
    seeded.maxImagesPerRequest = DEFAULT_MAX_IMAGES_PER_REQUEST;
  }

  // Tool-result elision window (4.13). As above, the table DEFAULT is the
  // documented default — an older profile elides after the same 3 turns it
  // always did.
  if (seeded.toolResultVerbatimTurns === undefined) {
    seeded.toolResultVerbatimTurns = DEFAULT_TOOL_RESULT_VERBATIM_TURNS;
  }

  // Capability and the class's source (5.0). An older archive states no
  // capability, which is the neutral answer (fallback then compares classes,
  // as it did). Its class has no record of where it came from, so it is
  // judged from the limits beside it exactly as
  // `add-profile-capability-fields-v1` judged the same rows in place: a class
  // the limits derive is re-derived under the current table; any other was
  // picked by hand and is kept.
  if (seeded.capability === undefined) {
    seeded.capability = null;
  }
  if (seeded.modelClassSource === undefined) {
    const parameters = seeded.parameters as Record<string, unknown> | null | undefined;
    const parameterLimit = parameters && typeof parameters === 'object' ? parameters.max_tokens : undefined;
    const verdict = judgeUnsourcedModelClass({
      modelClass: typeof seeded.modelClass === 'string' ? seeded.modelClass : null,
      maxContext: typeof seeded.maxContext === 'number' ? seeded.maxContext : null,
      maxTokens:
        typeof seeded.maxTokens === 'number'
          ? seeded.maxTokens
          : typeof parameterLimit === 'number'
            ? parameterLimit
            : null,
    });
    seeded.modelClassSource = verdict.modelClassSource;
    if (verdict.modelClassSource === 'derived') {
      seeded.modelClass = verdict.modelClass;
    }
  }

  // Usage ledgers (4.14.2). An older archive carries one combined total —
  // `messageCount` / `totalPromptTokens` / `totalCompletionTokens` — that only
  // ever counted chat turns. It becomes the chat ledger (what
  // `split-profile-usage-counters-v1` did to the same rows in place); the old
  // keys are then dropped so the strict row schema never sees them.
  const legacy = seeded as Record<string, unknown>;
  const legacyCount = (key: string): number => {
    const value = legacy[key];
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
  };
  if (seeded.chatCallCount === undefined && legacy.messageCount !== undefined) {
    seeded.chatCallCount = legacyCount('messageCount');
  }
  if (seeded.chatPromptTokens === undefined && legacy.totalPromptTokens !== undefined) {
    seeded.chatPromptTokens = legacyCount('totalPromptTokens');
  }
  if (seeded.chatCompletionTokens === undefined && legacy.totalCompletionTokens !== undefined) {
    seeded.chatCompletionTokens = legacyCount('totalCompletionTokens');
  }
  for (const key of ['totalTokens', 'totalPromptTokens', 'totalCompletionTokens', 'messageCount']) {
    delete legacy[key];
  }

  // A profile can't understudy itself: the chain would be one attempt wearing
  // two names. Config validation refuses it on the way in; an archive is data,
  // not a contract, so it gets refused on the way back too.
  if (seeded.fallbackProfileId && seeded.fallbackProfileId === seeded.id) {
    seeded.fallbackProfileId = null;
  }

  return seeded;
}
