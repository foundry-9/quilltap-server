/**
 * The character-kind chokepoint fence.
 *
 * A character's kind (roleplay / assistant) is read and compared only in
 * `lib/characters/kind.ts`. Everywhere else asks `resolveCharacterKind` or
 * `isAssistantCharacter`. A hand comparison against a kind literal is how a
 * default drifts: one site treats an absent value as roleplay, another as
 * assistant, and a third kind is missed in half the places that branch.
 *
 * The door needs no allowance: it compares a local `value` and the answer of
 * `resolveCharacterKind`, which the pattern does not match.
 */

import { defineFence } from '../../../helpers/fence'

defineFence({
  name: 'character kind comparisons',
  door: 'resolveCharacterKind or isAssistantCharacter (lib/characters/kind.ts)',
  roots: ['lib', 'server', 'web/src'],
  sees: ['lib/characters/kind.ts', 'server/main.ts', 'web/src/app/app.ts'],
  find: /\bkind\s*[!=]==?\s*['"](?:roleplay|assistant)['"]|['"](?:roleplay|assistant)['"]\s*[!=]==?\s*[\w.?]*\bkind\b/,
  catches: ["if (character.kind === 'assistant') {}", "c.kind !== 'roleplay'", "'assistant' === character?.kind"],
  passes: ["descriptor.kind === 'markdown'", "message.role === 'assistant'"],
})
