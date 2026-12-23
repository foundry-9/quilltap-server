# L17 — Prospero: what the census still lists, and why

Each line is one the census prints for L17 (`npx tsx scripts/port-census.ts L17`), with its reason (spec 2 §5.9).

## Said the same way, written or kept elsewhere

- `string: &bull;` — the string is assembled differently but reads the same on screen: both sides write the entity, and the census reads the Angular template with it already turned into `•`. `web/src/app/surfaces/prospero/prospero-view.spec.ts`, "shows each project with its counts, its description and its two actions", sees `1 chat • 2 files`.
- `string: &larr; Projects` — the same difference of the entity. The same file, "opens a project in place and comes back, with one picture reported at a time (bug 80)", presses the button named `← Projects`.
- `string: Image generation profile for new chats in this project. Overrides both the global default and character defaults, and paints the story backgrounds of any chat here that has no profile of its own, ahead of the Story Backgrounds card&apos;s choice.` — the same words with a plain apostrophe where React writes `&apos;`. `web/src/app/surfaces/prospero/project-detail.spec.ts`, "says what each setting does, in React's words", reads it.
- `string: Vet looked-up answers in this project&apos;s chats against what the character actually knew this turn. On enables it for every chat here; individual chats may still overrule.` — the same, and the same test.
- `string: in this project&apos;s chats. Leave on inherit to use the engine named under Settings &rarr; Games &amp; Tools &rarr; Brahma Console.` — the same, and the same test.
- `string: tool sends its queries through in this project&apos;s chats. A chat may name its own; leave on inherit to use the one named under Settings &rarr; Games &amp; Tools &rarr; Web Search Provider. Should it lack a key or fail, the next in line is tried. A profile&apos;s native web search ignores this.` — the same, and the same test.

The Scriptorium card is `qt-group-linked-stores-card` (`web/src/app/surfaces/aurora/groups/group-linked-stores-card.ts`, L10): React's two cards draw the same markup and words, so the project's page uses that one, and the census does not read a file outside this lane's folder. `project-detail.spec.ts`, "links a store", works through it, and `web/e2e/l17/projects.spec.ts`, "a project is made, and given a character and a store", does on both UIs. That is these lines:

- `hook: qt-select` — assembled in that shared card.
- `string: (disabled)` — assembled in that shared card.
- `string: All document stores are already linked` — assembled in that shared card.
- `string: Document store to link` — assembled in that shared card.
- `string: Link` — assembled in that shared card.
- `string: Link Document Store` — assembled in that shared card.
- `string: Link a document store to enable AI-powered file editing and search.` — assembled in that shared card.
- `string: Linking...` — assembled in that shared card.
- `string: No document stores linked.` — assembled in that shared card.
- `string: Select a document store...` — assembled in that shared card.
- `string: The Scriptorium` — assembled in that shared card.
- `string: Unlink document store` — assembled in that shared card.

## Dead code in React

`CharactersTab.tsx`, `ChatsTab.tsx` and `FilesTab.tsx` (`app/prospero/[id]/components/`) are "legacy tab components (kept for backwards compatibility)" that `index.ts` exports and nothing imports: `grep -rn "CharactersTab\|ChatsTab\|FilesTab" app components` finds only the three files and the index. Their lines:

- `string: Any character can participate in chats for this project.` — the React line is dead code: `CharactersTab.tsx`.
- `string: Character` — the React line is dead code: `CharactersTab.tsx`.
- `string: Characters are added automatically when chats are associated with this project.` — the React line is dead code: `CharactersTab.tsx`. It is also no longer true.
- `string: Only characters in the roster can participate in project chats.` — the React line is dead code: `CharactersTab.tsx`.
- `string: in project` — the React line is dead code: `CharactersTab.tsx`.
- `string: Create a new chat` — the React line is dead code: `ChatsTab.tsx`.
- `string: Remove from project` — the React line is dead code: `ChatsTab.tsx`. (The chat card's own button of that name is L2's.)
- `string: Untitled Chat` — the React line is dead code: `ChatsTab.tsx`.
- `string: message` — the React line is dead code: `ChatsTab.tsx`.
- `string: or add existing chats from chat settings.` — the React line is dead code: `ChatsTab.tsx`.
- `string: Drag and drop files here to add them.` — the React line is dead code: `FilesTab.tsx`.
- `string: No files in this project yet.` — the React line is dead code: `FilesTab.tsx`.

## Waiting for another lane

Spec 3 §4.4: this lane owns the slot, the lane named owns what goes in it, and whichever merges second wires the two. These are open, not one of the three accepted reasons; each stays here until then. Each slot is a comment in the template named, and `web/e2e/l17/project-slots.spec.ts` has a `notPortedYet` flow for each, to be deleted with the wiring.

- `api: /api/v1/projects/[id]/scenarios` — open on L20: the Scenarios card is not drawn. It is `ScenariosManager` and `ScenariosIcon` (`components/scenarios`) over `useScenarioMutator`. The slot is in `project-detail.ts`, after the Scriptorium card, open while `open.scenarios`.
- `key: read scenarios.project` — open on L20: the same card's list.
- `string: Scenarios (` — open on L20: the same card's title.
- `string: Wardrobe (` — open on L13: the Wardrobe card is not drawn (`WardrobeBrowser`, `WardrobeInstructionsSection`, `WardrobeItemOverlays`). The slot follows the Scenarios card's.
- `string: The Atlas (` — open on L15: the Atlas card is not drawn (`qt-atlas-panel` with `{ scope: 'project', id }`; its title counts the entries). The slot follows the Inventory card.
- `string: Disguises (` — open on L16: the Disguises card is not drawn (`DisguisesPanel`). The slot follows the Atlas card's.
- `api: /api/v1/projects/[id]?action=aesthetic` — open on L23: the two aesthetic editors of the Image Generation card (`AestheticEditorField`). The card says they are not ported. The slot is in `cards/image-generation-card.ts`.

Missing pieces the census does not count, since their words are in the other lane's files:

- The chat card (`ChatCard`, L2): `cards/chats-section.ts`. The section counts the project's chats, pages through them and says the card is not ported. `injectProjectChats().removeChat` is ready for the card's button.
- The History card (`HistoryCard`, L7): `project-detail.ts`, after the Disguises card's slot.
- The inline Brahma engine's select (`InlineBrahmaProfileSelect`, L23) and the web search provider's (`WebSearchProviderSelect`, L22): `cards/model-behavior-card.ts`. Each says it is not ported.
- The tool settings dialog behind Configure (`ProjectToolSettingsModal`, L6) and the state editor behind View/Edit (`StateEditorModal`, L6): `cards/model-behavior-card.ts` and `cards/settings-card.ts`. The buttons say they are not ported.
- The dynamic background (`useDynamicBackground('project', id)`, L1): `project-detail.ts`, first in `background`.
- Quick-hide: the roster and the chats ask `HIDES_BY_TAGS` (`web/src/app/ui/quick-hide-rule.ts`), which hides nothing until L7 provides it; a chat hidden for its Concierge state ("Dangerous Chats") needs `shouldHideChat` there too.
- The instructions editor's formatting toolbar, its "edit source" toggle and its `:` and `\` typeaheads: `MarkdownLexicalEditor` (`components/markdown-editor`, L8). `cards/settings-card.ts` mounts `qt-rich-editor` alone in the same frame.

## For Home (L1)

New Project is `inject(NewProjectDialog).open()` (`web/src/app/surfaces/prospero/new-project-dialog.ts`). The dialog draws itself over the pane it was opened from, makes the project and says how it went.

## Found in React

- On a first visit to a project every card is meant to be open. React opens them only sometimes: in one run of `web/e2e/l17`, ten of fourteen first visits came up shut. The likely cause, read from the code and not traced: `useProjectCardState` writes "visited" while it reads it, inside a state initialiser React may run twice before the page is drawn, and the second run finds the project visited. Angular reads and writes once, so its cards are always open the first time (`project-detail.spec.ts`, "opens every card on a first visit and none after, and remembers it as React does"). The browser specs open a card whichever way it stands.
- The audit's known finding is the `KNOWN` table of `web/e2e/l17/prospero.a11y.ts`.
