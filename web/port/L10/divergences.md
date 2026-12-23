# L10 — Aurora, the list and groups: what the census still lists, and why

Each line is one the census prints for L10 (`npx tsx scripts/port-census.ts L10`), with its reason (spec 2 §5.9).

- `string: &bull;` — the string is assembled differently but reads the same on screen: both sides write the same entity, and the census reads the Angular template with it already turned into `•`. `web/src/app/surfaces/aurora/groups/group-detail.spec.ts`, "links a store and unlinks it", sees `1 file • 2.0 KB`.
- `string: &quot;` — the string is assembled differently but reads the same on screen: React writes the quotation mark as an entity (`components/tags/tag-editor.tsx`), the Angular template as itself. `web/src/app/surfaces/aurora/tags/tag-editor.spec.ts`, "offers to make a tag nobody has", presses the button named `Create "nocturnal"`.
- `string: Create &quot;` — the string is assembled differently but reads the same on screen: the start of that same line, and the same test.
- `string: Remove` — the string is assembled differently but reads the same on screen: the tag badge's `Remove <name> tag` is in `web/src/app/ui/tag-badge.ts`, a shared file outside this lane's folder (the same bytes as lane L21's, which built it). `tag-editor.spec.ts`, "reads and writes a character’s tags", presses `Remove quick tag`.
- `string: tag` — the string is assembled differently but reads the same on screen: the end of that same name, and the same test.
- `string: Failed to fetch groups` — the React line is dead code: `useGroups` returns it as `error`, and `AuroraView`, its one caller, takes only `groups`, `deleteGroup` and `createGroup`.

## Waiting for another lane

Spec 3 §4.4: this lane owns the slot, the lane named owns what goes in it, and whichever merges second wires the two. These are open, not one of the three accepted reasons; each stays here until then.

- `api: /api/v1/groups/[id]/scenarios` — open on L20: the Scenarios card on a group's page is not drawn. It is `ScenariosManager`, `useScenarioMutator` and `ScenariosIcon` (`components/scenarios`) in a collapsible card, and its title is a count only the mutator knows. The slot is in `groups/group-detail.ts`, after the linked stores card.
- `string: Scenarios (` — open on L20: that same card's title.
- `string: Loading wizard...` — open on L12: shown while the Summon From Lore wizard (`components/settings/ai-import/AIImportWizard.tsx`) loads. `summon-from-lore-dialog.ts` draws the dialog, its title and its Close button, and says the wizard is not ported.
- `string: Loading character…` — open on L11: shown while the character page (`app/aurora/[id]/CharacterPage.tsx`) loads in place of the list. React draws that page inside the Characters tab; here a card opens the character's own tab, as the coordinator's brief for this lane says. When L11 lands, either the page is drawn in place (`aurora-view.ts`, beside the group page, with the card's links marked `data-workspace-in-place`) or the owner approves the difference and this line takes the date. `web/e2e/l10/shelf.spec.ts`, "a card opens its character", holds what Angular does now.

Missing pieces the census does not count, since their words are in the other lane's files:

- The label, helper and example above a group's instructions: `PromptFieldLabel` with `PROMPT_FIELD_HINTS.groupInstructions` (`components/prompt-fields`, L11). The editor is named "Group instructions" meanwhile.
- The instructions editor's formatting toolbar, its "edit source" toggle and its `:` and `\` typeaheads: `MarkdownLexicalEditor` (`components/markdown-editor`, L8). `group-detail.ts` mounts `qt-rich-editor` alone in the same frame.
- The History card on a group's page: `HistoryCard` (`components/history`, L7).
- The Group State dialog: `StateEditorModal` (`components/state`, L6). The button says it is not ported.
- The Disguises library: `components/providers/disguises-dialog-provider.tsx` (L16). The button says it is not ported.
- Quick-hide on the shelf: `useQuickHide().shouldHideByIds` (`components/providers/quick-hide-provider.tsx`, L7). The shelf asks `HIDES_BY_TAGS` (`web/src/app/ui/quick-hide-rule.ts`), which hides nothing until L7 provides it.
