/**
 * One door for "which prompt does this character start with":
 * `resolveDefaultSystemPrompt` (`lib/schemas/default-system-prompt.ts`).
 * A server reader that picks `systemPrompts.find(p => p.isDefault)` by hand
 * skips the column and disagrees with every other reader whenever a
 * hand-edited Prompts/ folder flags a different file (#676).
 *
 * The client is out of scope on purpose: hydration settles the flag to the
 * resolver's answer before a character leaves the server, and the Aurora
 * grep-test (`character-page-save-model.test.ts`) forbids the client from
 * re-deriving the order.
 */

import { defineFence } from '../../../helpers/fence'

defineFence({
  name: 'default system prompt by its flag',
  door: 'resolveDefaultSystemPrompt (lib/schemas/default-system-prompt.ts)',
  roots: ['lib', 'server/routes'],
  sees: ['lib/schemas/default-system-prompt.ts', 'server/routes/v1/characters/[id]/prompts/[promptId]/route.ts'],
  find: /systemPrompts\s*\??\.\s*find\(\s*\(?\s*\w+(\s*:[^)]*)?\)?\s*=>\s*\w+\.isDefault\s*\)/,
  catches: [
    'character.systemPrompts.find(p => p.isDefault)',
    'character.systemPrompts?.find((p: { isDefault: boolean }) => p.isDefault)',
  ],
  passes: ['character.systemPrompts?.find((p) => p.id === promptId)', 'resolveDefaultSystemPrompt(character)'],
})
