# L20 — Scenarios and the Scenario Builder: what the census still lists, and why

Each line is one the census prints for L20 (`npx tsx scripts/port-census.ts L20`), with its reason (spec 2 §5.9). All are the same case: the string is assembled differently but reads the same on screen. React writes a quotation mark or apostrophe as a JSX entity, and the census compares the source text. The specs are in `web/src/app/surfaces/scenarios/`.

- `string: &rsquo;s scenarios` — `scenario-builder-dialog.spec.ts`, "beside a chat, offers what that chat could use, and files it in General", reads the option `Alice’s scenarios`.
- `string: A character&rsquo;s own scenarios keep a title and a body only.` — `scenario-builder-dialog.spec.ts`, "files it among a character’s own, with a title and a body only", reads the sentence.
- `string: Starting scenes you&apos;d like Quilltap to remember for every conversation, no matter the project or company kept. They live in the &ldquo;Quilltap General&rdquo; document store and are offered alongside any project-specific and character-specific scenarios when a new chat begins. When a project sets its own default, that one takes precedence; otherwise the general default you mark below will be pre-selected.` — `scenarios-view.spec.ts`, "shows the general shelf, and reads it again when the tab is come back to", reads its first two sentences.
- `string: Stored in the file&apos;s frontmatter; if absent, the filename stands in.` — `scenario-editor-modal.spec.ts`, "opens on the scenario, without its filename", reads the sentence.
- `string: The text that&apos;s woven into the system prompt.` — the same test.
- `string: Used as the file&apos;s name on disk (without `.md`). Allowed characters only; spaces are kept.` — `scenario-editor-modal.spec.ts`, "asks for a body, a name and a filename, in that order", reads the sentence.

## Parts drawn by other lanes

Not census lines: places where L20 leaves room for a component another lane ports.

- **The Markdown field's toolbar, its "edit source" toggle and its `:` and `\` typeaheads** (`components/markdown-editor/MarkdownLexicalEditor.tsx`, L8). A scenario's body, the builder's "Further details" and the Host's scene mount L15's `qt-atlas-markdown-field`, which is `qt-rich-editor` alone in the same frame; when L8's field lands, all of them give way to it.
- **The help button beside the page heading** (L31): `qt-page-title` draws it once `HelpTopics` is provided.

## Slots other lanes fill with these components

Not census lines. Everything is in `web/src/app/surfaces/scenarios/`; each component's comment has an example.

- **New Chat** (L2, `new-chat/new-chat-form.ts`): the scenario select is `qt-scenario-select`, "Browse all scenarios…" opens `qt-scenario-browser-dialog`, "Ask the Host to set the scene" opens `qt-scenario-builder-dialog`, and the text of a pick from another shelf is read with `injectScenarioRefBody`. `web/e2e/l20/new-chat.spec.ts` proves the flow on React and is declared `notPortedYet` on Angular until the slots are filled.
- **The Salon's scenario control** (`components/chat/ChatScenarioControl.tsx`): the same three, with `chatId` given to the builder.
- **The Scenarios card of a group** (L10, `aurora/groups/group-detail.ts`) **and of a project** (L17): `qt-scenarios-manager` in a `qt-collapsible-card`, fed by `injectScenarioMutator`. The mutator is made by the card, whose title counts its `scenarios()`.
