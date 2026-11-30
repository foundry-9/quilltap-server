# Quilltap Changelog

## Recent Changes

### 4.15-dev

#### Document references in the composer (`#`)

Type `#` and part of a file name in the Salon composer or the Document Mode rich editor, and a menu lists the matching Scriptorium documents. A pick inserts a chip and a space. Sent in a chat message, the chip tells the answering character which document was meant.

- **The chip.** `DocumentReferenceNode` is the editors' first decorator node: inline, removed whole by Backspace, selected by the arrow keys. It serializes to Markdown as `#[path](qtap://Store/path)` and reads back from it (`doc-reference-transformer.ts`, listed before `LINK`), so it survives the rich/source toggle and a saved draft. The form is written down once, in `lib/chat/parse-doc-references.ts`. A chip asks the existing `qtap://` link service whether its document resolves: one that does opens on a click, one that does not is marked "Missing document".
- **The trigger.** `#` must start a word and be followed directly by a file-name character (`lib/doc-references/trigger.ts`), so `# Heading`, a bare `#`, `##` and `C#` type as before. A space ends the query.
- **The search.** New `GET /api/v1/mount-points?action=search-files&q=&limit=&mountPointIds=`: a case-insensitive substring match on file name and relative path, ordered exact file name, file-name prefix, file-name substring, path substring, with the limit (default 20, maximum 50) applied after the ordering. Enabled stores only; archived characters' vaults are left out. Each result carries its published `qtap://` address.
- **On send.** For each character answering the message, once (the lines since that character last spoke): a character holding `doc_read_file` gets a trailing context section naming each address, and nothing is inlined; a character without the tool gets the document through the file-attachment path, its text placed ahead of the message that pointed at it. A document marked `character_read: false` is not attached. A reference that no longer resolves is logged at `warn` and skipped; the path stays in the message text.
- **The setting.** `composerDocReferences` (default on), on a new **Document References** card in Composer & Display. It gates only the typed trigger. Migration `add-composer-doc-references-field-v1` adds the `chat_settings` column.
- **The menu.** One more consumer of the shared typeahead shell, which gains an optional `menuClassName`. `qt-typeahead-menu-documents` makes this menu wider and truncates the store name before the path. Doc tools are offered only where the chat's project has linked stores, so in a chat with no project a reference is always attached.
- **Open questions settled.** A character is told on its first turn after the referencing message, and every character in the cycle is told. The menu lists every store the operator can see; reach is enforced by `doc_read_file`, not by the menu. A reference resolves by its address, so renaming the store breaks it.
- Document Mode's editor now registers the shared `COMPOSER_NODES` list instead of its own copy.
- New: `components/chat/lexical/nodes/DocumentReferenceNode.tsx`, `components/chat/lexical/plugins/DocReferenceTypeaheadPlugin.tsx`, `components/chat/lexical/transformers/doc-reference-transformer.ts`, `lib/chat/parse-doc-references.ts`, `lib/chat/context/doc-references-section.ts`, `lib/doc-references/trigger.ts`, `lib/mount-index/document-file-search.ts`, `components/settings/chat-settings/ComposerDocReferencesSettings.tsx`, `migrations/scripts/add-composer-doc-references-field.ts`.
- Changed: `components/chat/lexical/nodes.ts`, `components/chat/lexical/plugins/MarkdownBridgePlugin.tsx`, `components/chat/lexical/LexicalComposerWrapper.tsx`, `app/salon/[id]/components/DocumentPane.tsx`, `app/salon/[id]/components/markdown-source-lines.ts`, `app/api/v1/mount-points/route.ts`, `lib/database/repositories/doc-mount-file-links.repository.ts`, `lib/chat/context/turn-trailing.ts`, `lib/chat/context-manager.ts`, `lib/services/chat-message/context-builder.service.ts`, `lib/services/chat-message/orchestrator.service.ts`, `lib/schemas/settings.types.ts`, `lib/settings/registry.ts`, `lib/query/keys.ts`, `components/chat/lexical/typeahead/MenuPortal.tsx`, `components/chat/lexical/typeahead/useTypeaheadShell.tsx`, `app/styles/qt-components/_chat.css`, `app/styles/qt-components/_surfaces.css`, `help/chat-settings-composer.md`, `docs/developer/API.md`, `docs/developer/DDL.md`, `docs/developer/rules/salon-turn.md`.
- Tests: `parse-doc-references.test.ts`, `lib/doc-references/__tests__/trigger.test.ts`, `doc-references-section.test.ts`, `document-file-search.test.ts`, `doc-mount-search-files-ranked.integration.test.ts`, `doc-reference-transformer.test.ts`, `DocReferenceTypeaheadPlugin.test.tsx`, and additions to `markdown-roundtrip-idempotency.test.ts`, `turn-trailing.test.ts` and `context-builder.service.test.ts`.

#### Chat image uploads respect the chat's Concierge state

When an image was uploaded to a chat, the automatic description ran without the chat id, so the Concierge policy was resolved as if the chat were Moderated. With an uncensored vision profile set on the desk, a refused description could be retried on that profile even in a Locked chat, or a help or Console chat the Concierge does not cover, sending the image to a provider the user had excluded for that chat.

`uploadChatFile` now passes the chat id down to `autoDescribeChatImageAttachment`, so a Locked or exempt chat has an empty desk and no uncensored fallback is tried. Moderated and Unmoderated chats behave as before. Fixes #381. Changed: `lib/chat-files-v2.ts`. Test: `chat-files-v2-stored-sha256.test.ts`.

#### Uncensored Desk vision picker says "None", not "Auto-detect"

The Vision profile picker's empty choice was labeled "Auto-detect (first uncensored-compatible vision profile)", but the vision fallback never picks a profile by itself: it runs only when one is named, by design, since it sends the image to another provider. The empty choice now reads "None (a refused description stays refused)" and the help line says a profile must be named. The text and image pickers do auto-detect and are unchanged. No behavior change. Fixes #380. Changed: `components/settings/concierge-settings/UncensoredDeskCard.tsx`, `help/the-concierge.md`, `help/chat-settings-ai-services.md`.

#### Removed the LLM Logging "Verbose Mode" checkbox

The checkbox said that full message content is stored only when it is on. It was never read: logs always hold the full request and response text, which the log viewer and the debugging tools need. The checkbox, `llmLoggingSettings.verboseMode` and the Almanack's "Verbose mode" line are removed. Logging behavior is unchanged. The value is one key in a JSON column, so there is no migration; a stored or backed-up key is ignored. Fixes #379. Changed: `components/settings/chat-settings/LLMLoggingSettings.tsx`, `lib/schemas/settings.types.ts`, `lib/services/llm-logging.service.ts`, `lib/tools/almanack/`, `help/chat-settings-ai-services.md`, `help/system-llm-logs.md`.

#### The instance default time zone can be set

`ChatSettings.timezone` is read for chat timestamps, the memory calendar, the context builder and Markdown transcript exports, but nothing could set it: the settings route refused the key and no screen offered it.

- `PUT /api/v1/settings/chat` now accepts `timezone`: an IANA name the runtime accepts, or `null` to clear. An unknown zone is a 400.
- New migration `add-chat-settings-timezone-v1` adds `chat_settings.timezone`. The field was in the settings schema but the table never had the column, so the first save failed with "no such column: timezone" (found by running the card in a live instance).
- New settings card "Time Zone" (`time-zone`, Composer & Display group): a field with the zone list, Detect (the browser's zone) and Clear. It uses the `handleTimezoneChange` handler that already existed unused.
- Empty stays the default and keeps the old fallback: `QUILLTAP_TIMEZONE`, then the server's zone. The memory calendar caches the zone, so a change reaches it when that cache next refreshes.
- Not changed: autonomous room schedules and the daily budget rollover still follow the server process's zone.
- Fixes #378. Changed: `app/api/v1/settings/chat/route.ts`, `components/settings/chat-settings/TimeZoneSettings.tsx`, `components/settings/cards/composer-display-cards.tsx`, `components/settings/cards.tsx`, `lib/settings/registry.ts`, `help/chat-settings.md`, `docs/developer/API.md`.

#### Theme preview hides Export for the built-in Default theme

The preview window showed an Export button for the Default theme, which has no bundle, so pressing it always returned an error. The button is now passed only for bundle themes, as Uninstall already was. Fixes #377. Changed: `components/settings/appearance/ThemeSelector.tsx`, `help/themes.md`.

#### Global search tag results open a real page and show a real count

A tag result linked to `/gallery?tag=<name>`, a page that does not exist, and always read "Used 0 times". It now links to the Tags card (`/settings?section=tags`), and the count is the number of characters and listed chats that carry the tag. Fixes #376. Changed: `app/api/v1/ui/search/route.ts`, `help/search.md`. Test: `__tests__/unit/app/api/v1/ui/search/route.test.ts`.

#### On-screen text corrected in ten places

Text that described behavior Quilltap no longer has. Only the Delete Document Store dialog changes behavior (it now knows the store type); the rest is wording.

- Aurora Abilities, System Transparency off: the character keeps the non-core part of their own vault (Scenarios, Knowledge, Tools, their own folders). Only other characters' vaults and their own root files and managed folders are closed. The text said no vault could be reached.
- Add Character dialog, "How did they join?": the note is posted only for a character added without history access.
- Connection Profiles empty state and the embedding profile form: keys are added on the Providers card in the Connections group, not an "API Keys" tab.
- Project Model Behavior card: the Brahma Console card is under Settings, Games & Tools, not "Chat".
- Image Description settings: the profile describes every image attached to a chat, whatever the chat's model supports, and the description is kept with the file.
- Project Characters card, Allow Any Character: the roster also gates the project's Inventory shelf.
- Story Backgrounds settings: the order is the chat's image profile, this setting, the project default, then the user default. A character's image profile is never consulted.
- Delete Document Store dialog: for a database-backed store it now says the deletion destroys the only copy. Filesystem and Obsidian stores keep the old line about files on disk.
- Delete All Data card: it deletes saved backup files. The physical database backups in `data/backups/` are kept, and the card says so. The summary row is labeled "Backup Files".
- Help welcome card: "Getting Started with Quilltap" opens the `startup-wizard` page, which has that title, not `homepage`.
- Fixes #375.

#### Autonomous room spend cap is enforced

A room's "Spend cap (USD)" was saved and shown but the run loop never checked it, so a room with only a spend cap ran without limit.

- After each turn, a room that has a spend cap prices its run: the run's logged model calls (`llm_logs` rows tagged with the run id, the same calls the token budget counts), grouped by model, with cache reads and writes at their own rates (`getUsageByModelForRun`, `estimateRunSpendUSD`). The total is stored in the new `chats.runSpendUSD`.
- `checkBudget` ends the run as `budgetExhausted` with reason `spend` once `runSpendUSD` reaches the cap. `computeBudgetProgress` counts the cap as a binding limit, so the Host's halfway and near-end nudges and the grace turn apply to it. Its new sixth argument is optional, so existing five-argument callers are unchanged.
- `runSpendUSD` is reset to 0 at each run start with the turn and token counters, and survives pause and resume.
- Limits: the figure is an estimate from price data and trails by about a turn. A model with no price data (a local model) counts as $0, so the cap cannot bind on it; a warning is logged. Background helpers outside the run scope are not counted.
- The management list shows estimated spend against the cap. The toolbar badge readout is unchanged and shows nothing for a room whose only limit is a spend cap.
- New migration `add-autonomous-run-spend-v1` (`chats.runSpendUSD REAL`). The field is in `DDL.md` and `qtap-export.schema.json`, and both autonomous-room API responses return it.
- Fixes #374. Changed: `lib/background-jobs/handlers/autonomous-room-turn.ts`, `lib/database/repositories/llm-logs.repository.ts`, `lib/services/cost-estimation.service.ts`, `lib/schemas/chat.types.ts`, `components/tools/autonomous-rooms-card.tsx`, `help/autonomous-rooms.md`.

#### Backup restore summary says "Connection Profiles"

The restore summary had a card labeled "API Keys" that showed the number of connection profiles restored. API keys are not in backups. The card is now labeled "Connection Profiles". Fixes #373. Changed: `components/tools/restore/RestoreProgress.tsx`, `help/system-backup-restore.md`.

#### `start-quilltap.ps1` no longer passes `HOST_REDIRECT_PORTS`

Nothing in the container reads `HOST_REDIRECT_PORTS`; host services are reached by the app's automatic localhost rewriting. The PowerShell start script still had the `-RedirectPorts` parameter, the `HOST_REDIRECT_PORTS` environment override, an Ollama port probe (and `-NoAutoDetect` to skip it), the `-e HOST_REDIRECT_PORTS=...` argument and a "Forwarding:" line. All are removed. On Linux the script now always adds `--add-host=host.docker.internal:host-gateway`, as `start-quilltap.sh` does; before, it was added only when a port was listed or detected. The README no longer says the scripts find Ollama and forward its port. Fixes #372. Changed: `scripts/start-quilltap.ps1`, `README.md`, `docs/developer/docker-test-plan.md`.

#### The Profile page can clear the name and email

Emptying the Display Name or Email Address field and saving failed with a validation error, because the page sent `null` and `PUT /api/v1/user/profile` accepted neither `null` nor an empty string. The route now accepts `null` for `name` and `email` and stores it (the user schema already allowed both to be null). The "email already in use" check is skipped for `null`. The email hint no longer says the address may be used for account recovery; Quilltap has no login and sends no mail. Fixes #371. Changed: `app/api/v1/user/profile/route.ts`, `components/profile/ProfileEditSection.tsx`, `help/profile-settings.md`.

#### Default System Prompts plugin reports its real version

The plugin's runtime metadata hardcoded version 1.1.25 while `package.json` and `manifest.json` said 1.1.39. The metadata version is now read from the plugin's `package.json` at load, so it cannot drift. Plugin version 1.1.40. Fixes #370. Changed: `plugins/dist/qtap-plugin-default-system-prompts/`.

#### The plugin on/off switch is saved

The switch in Settings > Plugins only changed the in-memory plugin registry. After a restart every plugin went back to its manifest default.

- The toggle route now saves the choice in `plugin_configs.enabled`, and plugin load overlays saved choices onto the manifest defaults. Both go through `lib/plugins/enablement.ts` (`persistPluginEnablement`, `applyStoredPluginEnablement`).
- No schema change: the column already existed and was already carried by backup, restore and `.qtap` export and import, but nothing wrote or read it.
- If the saved choices cannot be read at load, plugins use their manifest defaults and a warning is logged.
- Not changed: the background-job child keeps the state it loaded at its own start, so a toggle reaches it when the child next starts.
- Fixes #369. Changed: `app/api/v1/plugins/[name]/route.ts`, `lib/startup/plugin-initialization.ts`, `help/plugins.md`, `docs/developer/DDL.md`. Test: `__tests__/unit/lib/plugins/enablement.test.ts`.

#### A chat set to "No Template" keeps no template

Every reply path treated a chat with no roleplay template as "not set yet", applied the project default or the global default, and saved it onto the chat. Choosing "No Template" in the sidebar or on the New Chat form was undone by the next reply.

- `getRoleplayTemplate` now reads only the chat's own `roleplayTemplateId`. Null means no template. It no longer writes to the chat.
- Defaults are applied once, at creation (`lib/chat/opening/defaults.ts`, unchanged). SillyTavern chat import now stamps the global default at import, since the reply path no longer does it.
- Existing chats whose template is null stay without one until a template is picked in the sidebar. There is no migration.
- Fixes #368. Changed: `lib/services/chat-message/participant-resolver.service.ts`, its three callers, `lib/import/sillytavern-import-service.ts`, `help/roleplay-templates.md`.

#### Help chats no longer accept an unused `fileIds`

`POST /api/v1/help-chats/[id]/messages` accepted `fileIds`, and the Help streaming hook could send them, but the help-chat service never read them and the Help dialog has no way to attach a file. The field is removed from the route schema, `HelpChatSendOptions` and `useHelpChatStreaming`. The Help dialog stays text-only, as `help/help-chat.md` says. The Brahma Console and Calliope composers keep their attachments. Fixes #367. Changed: `app/api/v1/help-chats/[id]/messages/route.ts`, `lib/services/help-chat/types.ts`, `components/help-chat/hooks/useHelpChatStreaming.ts`, `components/help-chat/HelpChatDialog.tsx`, `docs/developer/API.md`.

#### Chat Export fallback file name is `chat_export.jsonl`

The chat Export action passed `chat_export.qtap` as the fallback download name, used when the server's `Content-Disposition` name is not (the Electron shell, the anchor fallback). The file is a SillyTavern JSONL transcript, so the fallback is now `chat_export.jsonl`. The server-supplied name is unchanged. Fixes #366. Changed: `components/chat/ChatSidebar.tsx`.

#### Removed the Cheap LLM "Embedding Provider" radio

The Cheap LLM settings card had an "Embedding Provider" choice (Same Provider, OpenAI, Local) that saved but was never read. Embeddings always come from the default embedding profile. The radio is removed, along with `cheapLLMSettings.embeddingProvider` and `EmbeddingProviderEnum` in the settings schema. The value is one key in a JSON column, so there is no migration; a stored or backed-up key is ignored. Fixes #365. Changed: `components/settings/chat-settings/CheapLLMSettings.tsx`, `lib/schemas/settings.types.ts`, `help/chat-settings-ai-services.md`, `docs/developer/API.md`, `docs/developer/DDL.md`.

#### Removed two settings nothing used

- `sidebarWidth` (chat settings): no screen set it and nothing read it to size a sidebar. Removed from the settings schema, the Help assistant's appearance report and the API docs. New migration `drop-chat-settings-sidebar-width-v1` drops the `chat_settings.sidebarWidth` column. An older backup that still carries the key restores normally; the key is ignored.
- `sortByCharacter` on `GET /api/v1/connection-profiles`: no screen sent it. Removed from the route and the API docs. The same parameter on `GET /api/v1/image-profiles` is used by the image profile picker and stays.
- Fixes #364. Changed: `lib/schemas/settings.types.ts`, `lib/tools/handlers/help-settings-handler.ts`, `app/api/v1/connection-profiles/route.ts`, `migrations/scripts/`, `lib/startup/prettify.ts`, `docs/developer/API.md`, `docs/developer/DDL.md`.

#### Autonomous room daily token budget counts autonomous rooms only

The daily budget summed every logged model call since local midnight, so ordinary chats, the Console and memory extraction could use it up and pause the rooms. The sum now covers only `llm_logs` rows tagged with an `autonomousRunId`. Calls a room causes outside its turn scope (queued background jobs) are not tagged and do not count. The repository method is renamed `getAutonomousTokenUsageSince`. Fixes #363. Changed: `lib/database/repositories/llm-logs.repository.ts`, `lib/background-jobs/handlers/autonomous-room-turn.ts`, `help/autonomous-rooms.md`.

#### `quilltap migrations` works in an npm-installed CLI

The command read the migration list from the repository's `migrations/scripts/` folder, which the npm package does not ship. An installed CLI reported 0 migrations in source, listed every applied migration as retired, and said nothing was pending.

- The CLI now ships a generated list, `packages/quilltap/lib/migrations.generated.js`, and reads it when there is no source folder. A source checkout still reads the scripts live.
- `npm run build:cli-migrations` (`scripts/build-cli-migrations.mjs`) writes the file. `npm run lint` runs it with `--check` and fails while the file is stale, so adding a migration means re-running it.
- The parser moved from `migrations-commands.js` to `packages/quilltap/lib/migrations-source.js`.
- Fixes #362. Docs: `docs/developer/CLI.md`, `rules/data-and-jobs.md`, the `commit` command, `help/cli-migrations.md`. Test: `migrations-source-ids.test.js`.

#### `quilltap logs --tail 0` prints the whole file

The flag was parsed with `|| 100`, so the documented `0` (whole file) became 100 lines. `0` is now kept. A value that is not a non-negative integer still falls back to 100. Fixes #361. Changed: `packages/quilltap/lib/logs-commands.js`, `help/cli-logs.md`. Test: `logs-tail-flag.test.js`.

#### `quilltap instances remove` clears the default when it removes the default instance

Removing the default instance left `defaultInstance` pointing at the removed name. `instances default` kept printing it, and flagless commands fell through to the platform default without a warning. `removeInstance` now clears the default, and the command prints a line saying so. Fixes #360. Changed: `packages/quilltap/lib/instances.js`, `packages/quilltap/lib/instances-commands.js`, `help/cli-instances.md`. Test: `instances-default-json.test.js`.

#### `quilltap file-verify` detects evicted files on macOS only

The command applied the macOS allocated-blocks test on every platform. On Linux a sparse or compressed file could be reported as evicted and read to "download" it. Detection now returns false off macOS, as the server's startup check does, and the command prints a note saying so. `--all` still reads every top-level file. The JSON summary gains `detectionSupported`. Fixes #359. Changed: `packages/quilltap/lib/file-verify-commands.js`, `help/cli-file-verify.md`. Test: `file-verify-platform.test.js`.

#### CLI docs state the real data-dir precedence

With no `--instance` or `--data-dir`, the CLI uses `QUILLTAP_DATA_DIR` before the registered default instance. That order is intended (an Ariel terminal sets the variable). The code comment in `db-helpers.js`, the `quilltap instances` help text and the CLI README said the default came first; they now give the real order: `--data-dir` > `--instance` > `QUILLTAP_DATA_DIR` > registered default > platform default. No behavior change. Fixes #358. Changed: `packages/quilltap/lib/db-helpers.js`, `packages/quilltap/lib/instances-commands.js`, `packages/quilltap/README.md`, `help/cli-instances.md`.

#### Avatar mode "Group Chats Only" works

"Group Chats Only" hid avatars in every chat, the same as "Never Show Avatars". The Salon now shows avatars under that mode when the chat has two or more AI-controlled characters present, and hides them otherwise. New helper `isGroupChat` in `lib/chat/turn-manager/utils.ts`. Fixes #357. Changed: `app/salon/[id]/SalonView.tsx`, `app/salon/[id]/hooks/useParticipants.ts`, `components/settings/chat-settings/types.ts`, `help/chat-settings.md`, `help/appearance-settings.md`.

#### Autonomous room list: a room that is out of budget shows "Start", not "Resume"

In the Scheduled Autonomous Rooms card, a `budgetExhausted` room's first button was labeled "Resume" but sent `start`, which begins a new run with counters reset. The label now reads "Start". "Resume" is shown only for a paused room. The list filter is unchanged: rooms with no schedule still drop off the list once stopped, errored or out of budget. Fixes #356. Changed: `components/tools/autonomous-rooms-card.tsx`, `help/autonomous-rooms.md`.

#### Image prompts are written most-important-first, in positive and concrete terms

The two models that write image prompts (for `generate_image` pictures and for story backgrounds) follow a new shared set of rules.

- Order: a `generate_image` prompt leads with the people and what they are doing, then the medium, then light and setting, then secondary details. Before, the setting was written as a frame around the people and usually came first. A story background still leads with the place. A style trigger phrase still comes first.
- No negatives in the prompt text ("no blur", "no clutter"). The prompt states what is there instead. The separate `negativePrompt` parameter is unchanged.
- Each figure or important object gets its own sentence, frame position and colors.
- Empty quality words ("photorealistic", "hyperdetailed", "masterpiece", "8k") are banned. Light is given a source, direction and hardness, and important surfaces a finish.
- Rendering language follows the medium in the aesthetic or the original prompt: brushwork, line and palette for painted or drawn media; lens, depth of field and grain for photographic ones. With no medium given, none is added.
- The rules are one constant, `IMAGE_PROMPT_CRAFT_RULES`, used by both `craftImagePrompt` and `craftStoryBackgroundPrompt`. The worked examples in both system prompts were rewritten to follow them.
- Not changed: the template-built prompts for avatars and for wardrobe, Inventory and Atlas pictures. The avatar prompt is also the avatar cache key, so rewording it would discard every cached avatar.
- Not adopted: JSON-structured prompts. They help only on specific models and are not sent by default.
- Changed: `lib/memory/cheap-llm-tasks/image-scene-tasks.ts`. Tests: `image-scene-aesthetics.test.ts`. Docs: `IMAGE_GENERATION.md`, `help/image-aesthetics.md`.

#### The built-in help is rewritten in plain English

Every page in `help/` (144 pages: the Help dialog's Guide, and what the help characters search) was rewritten. The pages no longer use the house voice.

- Plain modern American English. Feature names are kept as the screen shows them and explained in plain words on first use.
- Written for someone new to AI chat: technical terms are explained where they first appear, steps are numbered, settings give their default and when to change them, and pages have a troubleshooting or common-questions section where problems can be anticipated.
- Each page was checked against the code. Statements that were no longer true were removed or corrected.
- Links between help pages no longer carry `#section` anchors, and pages no longer link to their own headings. The Guide reader could not follow either and opened them as external links.
- File names are unchanged. Ten pages whose `url` frontmatter pointed at the wrong screen now point at the right one, with their "Open this page" link and `help_navigate` call to match: `scriptorium` (`/scriptorium`), `document-editing-tools`, `tools`, `tools-settings`, `lantern`, `scene-state-tracker` and `keep-image-tools` (`/salon/:id`), `data-directory` (`/profile`), `quick-hide` (`*`), `tags-customization` (`/settings?section=tags`). `character-creation`'s "Open this page" link now goes to `/aurora/new`.
- Defects found while checking the pages against the code are filed as issues #356 to #381.
- The house voice still applies to the UI, prompts and loading-screen labels. Help pages now join `docs/CHANGELOG.md` as the plain-English exceptions. New rules file: `docs/developer/rules/help-docs.md` (voice, writing for newcomers, accuracy, page format). `CLAUDE.md`, `rules/workflow.md`, `rules/README.md` and the `update-documentation` command point to it.

#### A refused story background is re-crafted candidly for the uncensored image profile

When a Moderated chat's story background is refused and the Concierge reroutes it to an uncensored image profile, the prompt is now crafted again without the concealment guidance. Before, the understudy was sent the same concealed prompt (draped sheets, occlusion, cleaned appearances) that was written to get past the first provider.

- The re-craft uses the candid prompt guidance (`uncensoredImageTarget: true`), the character appearances as they were before the Concierge's sanitizer ran, and the understudy's provider. It is written by the desk's image-prompt crafter, or by the cheap LLM when none is set.
- It runs only when the first prompt was concealed. An Unmoderated chat, a chat whose own image profile is uncensored, and "Try uncensored" already craft candidly and are resent unchanged.
- If that crafter returns nothing or fails, the re-craft is tried once more on the uncensored text understudy (`resolveUncensoredTextUnderstudy`: the desk's text profile, else any uncensored-compatible connection profile). Only an empty or failed response counts; a refusal written out as prose is not detected and would be sent as the prompt.
- If no crafter produces a prompt, the concealed prompt is sent to the understudy as before.
- The file's stored prompt and the Lantern's announcement record the prompt the answering provider was sent.
- The chat's Concierge state does not change. Locked chats and an off-duty Concierge still do not reroute.
- This reverses the rule from bug 133 and the phase 1 failover spec that a reroute never re-crafts the prompt.
- Changed: `lib/background-jobs/handlers/story-background.ts`. Tests: `story-background-uncensored-target.test.ts`. Docs: `rules/concierge-and-images.md`, `help/the-concierge.md`, `help/story-backgrounds.md`.
- Not checked in a running instance.

#### Characters get field guidance on their own core files; others' core files are read-only

A character who reads or changes one of her own managed files through the doc tools is now told what belongs in that file. Before, a character with system transparency could rewrite `manifesto.md` in third person, or put inner motive in `identity.md`, and every later turn read it back that way.

- The note is appended to the tool result of `doc_read_file`, `doc_read_heading`, `doc_read_frontmatter`, `doc_write_file`, `doc_str_replace`, `doc_insert_text`, `doc_update_frontmatter` and `doc_update_heading`. It covers the character's own root-level core files, `Prompts/*.md` and `Scenarios/*.md`. It is never written into the file, it does not block the write, and the operator does not see it.
- The text is the same one-line summaries `self_inventory` lists under `vault.coreFiles` (`CORE_VAULT_FILE_SUMMARIES`), `PROMPT_SEMANTICS` for a prompt, and a new `SCENARIO_FILE_SUMMARY` for a scenario. `managedFieldGuidance` in `character-field-semantics.ts` is the one lookup.
- A character can no longer write another character's core files. Create, edit, move, delete, folder operations and blob writes are refused on another character's root-level files, core folders (`Prompts`, `Wardrobe`, `Outfits`, `Inventory`, `Atlas`, `Mail`, `images`) and `Scenarios/`. Reads are unchanged. With Shared Vaults on, a peer's vault was already read-only; this also covers a vault that is linked to the project or to a group.
- A character can no longer write a project's or group's `instructions.md`, `description.md`, `properties.json` or `state.json` (the files in its official store that the record is read from). Before, any character on the project's roster could rewrite the standing instructions that go into every character's prompt. Reads are unchanged. The operator's own editors and Document Mode are not affected.
- A character may still rewrite, move or delete her own scenarios and, with system transparency, her own core files. Moves and deletes were already announced in the chat by the Librarian.
- New: `classifyVaultManagedFile`, `isPeerVaultClosedToWrites` (`lib/characters/vault/core-guard.ts`); `managedFieldNoteFor`, `assertPeerVaultCoreClosedToWrites`, `assertNotOwnerOverlayFile` (`lib/tools/handlers/doc-edit/shared.ts`). The two gates run inside `assertCharacterMayWrite`.
- New tests: `doc-edit-managed-field-gates.test.ts`.
- Docs: `rules/characters.md` (new "Managed files and the doc tools"), `help/files-with-ai.md`, `help/chat-participants.md`, the spec's status and §7, `ROADMAP.md`. The spec moved to `features/complete/`.
- Not checked in a running instance. The spec's live check on V4test is still open.

#### Background jobs run in priority lanes

Background jobs now run in four priority lanes. Titles, scene state, summaries, danger checks and images run before memory work; rebuilds and maintenance run last. Before, a chat's title and story background waited behind every queued memory job.

- The lanes, in claim order: `foreground` (titles, scene state, context summaries, danger checks, story backgrounds, avatars, wardrobe pictures and announcements, the autonomous-room schedule tick), `indexing` (conversation rendering, chunk / mount / help-doc embeddings, refit, reapply-profile), `conversation` (autonomous-room turns, live memory extraction, Carina and established-fact memories), `backfill` (memory regenerates and maintenance, backfill and fold-catch-up extraction, memory embeddings, the reindex fan-out, summary regeneration, head-and-shoulders backfill, log cleanup). Within a lane, the oldest job runs first.
- One table ranks every job type: `lib/background-jobs/job-lanes.ts`. A new job type without a lane is a type error. `newJobRow` in `queue-service.ts` is the only code that writes `background_jobs.priority`.
- `EnqueueJobOptions.priority` is replaced by `lane`. A caller passes it only to demote work queued by a scan, start-up task or rebuild, or to give follow-on work the lane of the job that queued it. The scheduled danger scan, the start-up render reconcile, the re-render after a character rename, a character's "refresh archive", cold-chunk re-embedding and imported memory embeddings queue in `backfill`. A danger classification chained from a summary takes the summary job's lane; a render job's chunk embeddings take the render job's lane.
- There is no reserved slot and no ageing. A running job is never pre-empted, so a title can still wait for a slot to free. A lower lane runs only when no higher lane has claimable work, so backfill can wait indefinitely on an instance that is always busy.
- The autonomous-room schedule tick moved from near the bottom of the queue to `foreground`, so a memory backlog cannot make a scheduled room miss its slot.
- When the job dispatcher starts, queued jobs left by an older build are re-ranked into their type's lane before anything is claimed. No migration.
- The Tasks Queue card shows each task's lane by name (Front of House, The Card Catalogue, The Parlour, The Cellar) in place of the `P<n>` badge, and lists tasks in the order they will run. The detail view shows the lane in place of the priority number.
- `GET /api/v1/system/tools?action=tasks-queue` returns `lane` on each job and sorts jobs in claim order. `POST /api/v1/system/jobs` takes `lane` in place of `priority`.
- The `Background job enqueued` and `Claimed job` log lines include the lane.
- New tests: the lane table, per-helper priority stamping, claim order and start-up re-ranking against real SQLite, and a guard that fails on a numeric job priority outside the two files above.
- Docs: `BACKGROUND_JOBS_CHILD.md` (Concurrency), `rules/data-and-jobs.md`, `DDL.md`, `API.md`, `help/system-tasks-queue.md` (new "The Order of Service"). The spec moved to `features/complete/`.
- The Tasks Queue card's caption under the Simultaneous Labours slider no longer says one task type can monopolise the queue.
- Checked in a running instance (V4test); results are in the spec's status note.

#### Refactor 4.12 and 4.13 closed: the last four specs

The four refactor specs still open are done and moved to `docs/developer/features/complete/`: the 4.13 mount-index delete path, the 4.13 index, the 4.12 Salon stream frames (Phase 3) and the 4.12 browser family (Phases 4–5). `ROADMAP.md`, the 4.12 index and the documentation command's list are updated.

**Files page and attachment picker (browser family, Phase 5)**

- `/files` is now the Scriptorium's folder browser on the Quilltap Uploads store (`UploadsStoreBrowser`). It shows the store's real folders (`chat/`, `images/`, `photos/`, `diagnostics/`, `restored/`, `imported/`, …) with the same list and Pictures views, search, viewer, upload, and Move / Copy / Hard link menus as every other store.
- The attachment picker's General source browses the same store and attaches with `attach-mount-file`, so a general attachment now gets a Librarian announcement like any store file. The Uploads store is listed once, as General.
- "Move to project" is replaced by the browser's Move to… / Copy to… into the project's store.
- The Sync button and thumbnail pre-generation are gone. The `files/` watcher has had a polling fallback since 4.12, and store images render from the byte route.
- Orphan cleanup is replaced by stray files. A file found loose in the instance's `files/` directory shows a notice on the Files page with two choices: file the strays into the Uploads store under `recovered/`, or discard them. Copies of tracked files are removed either way; a file a character's avatar or a message still uses is never removed. Rules: `lib/files/stray-files.ts`. New `GET /api/v1/mount-points?action=stray-files` and `POST /api/v1/mount-points?action=settle-stray-files`.
- `GET /api/v1/mount-points` marks the Uploads store with `isUploadsStore`.
- Legacy hand-made folders with no project are no longer shown. The old browser had no way to put a file in one, so they held nothing; the `folders` table is unchanged.
- Removed: `FileBrowser`, `FileBrowserGrid`, `FileBrowserList`, `MoveToProjectModal`, `OrphanCleanupModal`, `CreateFolderModal`, `FolderPicker`; `/api/v1/files/folders`; `POST /api/v1/files?action=cleanup-orphans`, `?action=sync`, `?action=generate-thumbnails`; `POST /api/v1/files/[id]?action=move` and `?action=promote`; `POST /api/v1/chats/[id]/files?action=link`; four `FoldersRepository` methods and three folder-path helpers that only those routes used.
- Help rewritten for the store view: `files.md`, `file-organization.md`, `file-uploads.md`, `file-search-preview.md`; `files-with-ai.md` and `project-files.md` corrected.

**Wardrobe character view merged on the server (browser family, Phase 4)**

- A character's wardrobe view is one request, `GET /api/v1/characters/[id]/wardrobe?shared=true` (with `projectId` or `chatId`, and `includeArchived`), answered by `loadWearablePool`. The browser shows exactly what the character can wear.
- A project with several linked stores now shows garments from every store in the character view, official store first. Before, only the official store was shown.
- The client-side tier merge is removed, with `lib/wardrobe/wearable-pool.ts` and the hook's chat-to-project lookup.
- Removed `GET /api/v1/characters/[id]/wardrobe?scope=group`; use `?shared=true`.
- Aurora's Appearance card counts garments from the merged pool, so a shadowed garment is counted once.

**Stream frames everywhere (Salon stream frames, Phase 3)**

- The help chat, the Brahma console, Calliope's assistant, the Scenario Builder, Atlas lore and the wardrobe designer now stream tagged `StreamFrame`s. `legacyFrameEncoder` and `toLegacyBag` are removed.
- New `agentResult` frame ends a one-shot agent run (`result` holds the surface's payload, plus `provider`, `modelName`, `usage`, `toolsExecuted`). It replaces the hand-built `{ done: true, … }` objects.
- `streamAgentRun`'s last-resort failure is an `error` frame.
- Agent clients read through `readFrameStream` and `applyToolCallFrame` (replacing `readAgentSse` / `applyAgentStreamEvent`).
- Fixed: the help chat did not record which character was streaming at the start of a multi-character turn.
- The stream-frame grep-test covers the agent services and forbids the legacy encoder.

**One delete path in the mount-index repositories (4.13 spec 3; #189, #191)**

- Every way a file leaves a document store goes through `removeLinkTx` / `removeLinksTx` / `removeMountLinksTx` (`doc-mount-file-links.repository.ts`): the link's chunks are deleted explicitly, a hard-link group left with one member is dissolved, and the content row is collected only when no link is left.
- `doc_delete_blob` and `DELETE /api/v1/mount-points/[id]/blobs/<path>` delete through the document core's `deleteDocument`. A deleted blob no longer leaves chunks that semantic search can find, the mount's chunk cache is invalidated, and the path match ignores case.
- `doc_delete_blob` refuses a path that holds a document and names the document tools. From a background job it no longer reports "Blob not found" for a delete that then commits.
- A `.qtap` overwrite import and database-to-filesystem conversion empty a store through `emptyStore` (`lib/mount-index/delete-store-cascade.ts`).
- `sweepOrphanedFiles` now deletes an orphaned file row's document and blob payload with it.
- The joined link + file row is one projection (`LINK_FILE_COLUMNS`, `mapLinkFileRow`); every path comparison uses `pathEquals` (`COLLATE NOCASE`), which the unique path index can serve.
- Removed `docMountBlobs.deleteByMountPointAndPath`, `delete` and `deleteByFileId`, the four `deleteByMountPointId` methods, and `clearMountLinks`.
- `quilltap maintenance run`: the orphaned mount-index file sweep now deletes each orphan's document and blob rows with it, in one transaction. Before, it deleted only the `doc_mount_files` row, which left the content behind on databases without foreign keys. (The CLI version is bumped by the next commit on `main`.)
- New grep-test: `DELETE FROM doc_mount_*` is allowed only in the links repository, the store cascade and the orphan reaper.
- `DDL.md` describes the mount-index tables as fresh installs create them (no foreign key on `doc_mount_chunks`) and notes that no request path reads the legacy `folders` table.

#### Docs: spec for background-job priority lanes

- Added `docs/developer/features/jobs-4-15-priority-lanes.md`, a spec for ranking every background job type into four lanes (foreground, indexing, conversation, backfill) from one table, so titles, scene state and images run before memory work and rebuilds run last. Not implemented. Added to `ROADMAP.md`.

#### OpenRouter plugin 1.0.80: dead SDK build patch removed

- Removed `applyOpenRouterSdkPatch` from the plugin's `esbuild.config.mjs`. It rewrote the SDK's streaming tool-call schema (`ChatStreamingMessageToolCall`) to accept a null `id`, but no request has gone through the SDK's streaming code since plugin 1.0.71. The schema is no longer in the bundle, so every build only logged "pattern not found". No behavior change.

#### Docs: finished specs moved to `features/complete/`

- Moved to `docs/developer/features/complete/` and marked complete: `wardrobe-import-from-instructions.md`, `research-kit.md`, `roleplay-character-latitude.md`, `deus-ex-machina.md`, `prompt-trust-the-probation.md` and `openrouter-plugin-chat-completions-streaming.md`. The Refactor 4.12 index, the storybook-CSS spec and the `refactor-4-12/` folder were moved as retired. Two of the set stay at the top level as open work: `refactor-4-12-browser-family.md` (Phases 4–5: the server-side Wardrobe merge and retiring `FileBrowser`) and `refactor-4-12-salon-stream-frames.md` (Phase 3: moving the six non-Salon streaming surfaces off `legacyFrameEncoder` and deleting `toLegacyBag`).
- `roleplay-character-latitude.md` §5.9 records the Brahma accuracy rules as the research kit reworded them on 2026-11-19.
- Links, `ROADMAP.md` entries, the documentation command's list, the rules files and code comments now point at the new paths.
- `vault-managed-field-write-guidance.md` rewritten against the current code and renamed `vault-4-15-managed-field-write-guidance.md`. The own-vault core guard and the Librarian write announcements already cover part of it. What remains: unguided writes by transparent characters to their own core files, `Scenarios/` open to every character, and project and group `instructions.md` writable through the doc tools with no guard found (not yet confirmed live). Added to `ROADMAP.md`.
- `composer-document-references.md` renamed `composer-4-11-document-references.md`, for the 4.11-dev cycle that wrote it (2026-10-27).
- Refactor 4.13's client server-state, modal shell and Salon stream lifecycle specs, and the Refactor 4.14 front-end record, moved to `complete/` after browser checks. The 4.13 index stays open for the mount-index delete path. Its bugs (#189, #191) are fixed, but `deleteByMountPointAndPath` still skips chunks, link-group dissolve and cache invalidation; a note in the spec records this.
- `ROADMAP.md`: deleted every item checked off before 4.13, dated by `git blame`, keeping a checked parent that still has an open child: 55 items, plus the two subsections left empty (Pascal the Croupier — the Inventory; The Lantern).

#### Docs: CLAUDE.md cut to the basics; rules moved to `docs/developer/rules/`

- `CLAUDE.md` went from about 99 KB to about 12 KB. It keeps what applies to every task: spelling, writing voice, commits and branches, the pre-commit list, hard stops, a table of which rules file to read before touching an area, short conventions, a short names table, and instances and the CLI.
- The chokepoint list and the subsystem sections moved, text unchanged, into `docs/developer/rules/`, one file per area with a heading per rule: `memory.md`, `salon-turn.md`, `tools-and-consoles.md`, `characters.md`, `concierge-and-images.md`, `document-stores.md`, `item-families.md`, `api-and-security.md`, `data-and-jobs.md`, `frontend.md`, `themes.md`, `platform.md`, `workflow.md`. `README.md` there is the index.
- The full feature-names table and the staff-sender avatar rules moved to `docs/developer/GLOSSARY.md`.
- A new rule or chokepoint now goes in its area's file under `docs/developer/rules/`, not in `CLAUDE.md`. The documentation command, `DEVELOPMENT.md` and release checklists 4, 5, 8 and 15 point at the new files.
- The 16 tool files under `lib/tools/` whose header comment cited "the CLAUDE.md tool chokepoint rule" now cite `docs/developer/rules/tools-and-consoles.md`. Three more comments that cited CLAUDE.md for a moved rule (`consolidation-writes.ts`, `character-field-semantics.ts`, `labelled-transcript.test.ts`) cite `memory.md`, `characters.md` and `salon-turn.md`. Comments only.

#### Run Tool: pick from lists instead of typing; Give to… in the Inventory dialog

- The Run Tool dialog now offers a list wherever a built-in tool's parameter has a known set of values, resolved for the character the tool runs as: the other characters in the chat, the character's own objects (per tool: givable, equippable, carried, archetypes), reachable wardrobe items and worn items, outfit history, mailbox letters, recent memories, reachable document stores and files, open documents, chat and album images, state paths, custom tools, conversations, terminal sessions, and `help_navigate` pages. `inventory_give` is now two dropdowns.
- Which fields are listed is one table, `TOOL_FORM_FIELDS` (`lib/tools/operator-form/fields.ts`); `resolveToolFormChoices` (`resolve.ts`) builds the lists from the same readers the tools use (`loadInventoryContext` + `resolveInventoryRef`, `loadWearablePool`, the `doc_list_files` handler). A test holds every field path to the tool's input schema. Served by the new `GET /api/v1/chats/[id]?action=run-tool-choices`. A list that cannot be read is dropped and the field stays a text box.
- An inventory object is sent by its title or name when that resolves to exactly that object, otherwise by id, so the tool-run row in the transcript reads `inventory_give(ref: pocket watch, to: Sam Halvorsen)`.
- Choosing a memory for `edit_memory` fills the rest of the form with the memory's current values.
- `JsonSchemaForm` rewritten over a pure model (`components/chat/run-tool/schema-model.ts`): optional fields no longer need a checkbox ticked (empty is not sent; an optional boolean is Yes / No / not set); arrays of strings are chips; arrays of objects (`wardrobe_wear` operations) are rows with their own fields; objects with declared properties are nested groups; `anyOf` is read as well as `oneOf` (the `rng` `type` field was a plain text box); a required nullable field sends `null` and a required list with no minimum sends `[]`. JSON textareas remain only for objects and arrays with no declared shape. Long parameter descriptions are clamped with a "more" toggle; terse parameter names get plain labels with the real name beside them.
- Changing "Run as character" refetches the lists and clears values picked from the previous character's lists.
- The Inventory dialog opened from a chat adds **Give to…** to the `⋮` menu of a character's own objects, with a submenu of the other seated characters. New `POST /api/v1/chats/[id]?action=inventory-give`. The give itself moved out of the `inventory_give` tool handler into `giveInventoryItem` (`lib/inventory/give.ts`), which both callers use; new refusal code `NOT_GIVABLE`.
- `ItemActionMenu` entries may carry `children`: a submenu drilled into in place (Back, or the left arrow, returns; the right arrow opens).
- Documented in `help/run-tool.md` and `help/inventory.md`; API reference updated.

#### Composer typeaheads: glued backslash, keyboard navigation, sticky Escape

- The `\` symbol trigger now opens when glued to the preceding character (`0\degc`, `x\to`), within a run and across a run boundary. New `TriggerConfig.openerContext: 'anything-but-opener'` (Unicode profile only; a doubled `\\` still never opens), checked by `openerContextAllows` in `lib/char-insert/trigger.ts` and by `$isGluedToPreviousRun` when given the profile's config. Emoji `:`, `@` and `/` keep the word-start rule (times, URLs, email addresses). Corpus vectors updated.
- The math-span bail now reads the text through the opener, so `$\ph` still counts as math now that a `\` glued to `$` can match.
- `GuardedTypeaheadMenuPlugin` adds keys shared by all four menus (emoji, Unicode, `@`, `/`): Ctrl+N / Ctrl+P move the highlight; Space picks the highlighted row once the user has moved it with the arrows or Ctrl+N/P; Escape dismisses the trigger for good (`useTypeaheadDismissal`), so further typing does not reopen it and the emoji closing-`:` and Unicode trailing-space commits stand down for that trigger. Moving off the trigger clears the dismissal.
- The highlighted row is now drawn in `--color-primary` / `--color-primary-foreground` instead of the same `bg-muted` wash as hover, and the menu scrolls to keep it in view.
- Documented in `help/chat-settings-composer.md`.

#### Tooling: remove-old-dev-tags handles bugfix prereleases

- `/remove-old-dev-tags` takes a label, `dev` (default) or `bugfix`, and cleans `X.Y.Z-<label>.N` tags, releases and Docker images for that label; `all` still removes every one.

#### Fix: remove-old-dev-tags handles bugfix tags and Docker Hub's per-arch indexes

- The command now takes a label, `dev` (default) or `bugfix`, combinable with `all`, and sweeps that label's tags across every base. The default keeps the newest tag only if its version hasn't been released; a tag whose base already has a bare `X.Y.Z` tag goes too.
- Step 7 assumed `X-amd64` / `X-arm64` were the image manifests. They are separate indexes (image + attestation), so Docker Hub refused the leaf deletes with `403 … referenced by other images`. It now deletes all three indexes first, then the four leaves, through one script with a keep set of the kept version, `latest` and `dev` (which bugfix builds also move).

#### Fix: Source-view edits, doc_focus lines and help chat page context

- In a Markdown document's Source view, the first change after a reload (a character's edit landing, a conflict re-read) was adopted as the saved baseline: the pane showed Saved, no autosave was scheduled, and the change was never written. The absorb flag exists for the rich editor's re-serialization, which the Source textarea never emits. `DocumentSaver.change` takes an origin; a `'source'` change (the Source textarea, its toolbar, the plain-text textarea) drops the flag and is saved normally. Documented in `help/scriptorium.md`. Fixes #307.
- `doc_focus` `line` meant a 0-based top-level block in Markdown and a 1-based line in JSON/CSS, and the code editor used `line` ahead of the anchor/highlight text. `line` is now a 1-based line of the file (frontmatter included) in both: the Markdown pane maps it to the block it imports into (`markdownBlockIndexForLine`, `app/salon/[id]/components/markdown-source-lines.ts`), and the code editor tries the highlight (from the anchor down), then the anchor, then `line` (`focusLineInText`). Tool description updated. Documented in `help/tabbed-workspace.md`. Fixes #309.
- The help chat reported the router pathname as the current page, which inside the workspace is always `/workspace`, so help chats started from any tab got the root help page and tab switches sent no context update. `HelpChatWorkspaceBridge` (mounted in `WorkspaceProviders`) reports the focused pane's active tab as an href (`hrefForTabIntent`, the inverse of `parseHrefToIntent`); `currentPageUrl` and the `update-context` PATCH follow it, and the Guide tab's category highlight with it. Documented in `help/help-chat.md`. Fixes #247.

#### Fix: characters answered whispers out loud

- A whisper reached its recipient looking like any other line, and nothing said the reply would post publicly, so characters answered private asides in their ordinary reply in front of everyone present. The `whisper` tool was offered but rarely used.
- A seat's whisper to the responding character is now marked private in that character's context (`WHISPER_MARK`, read time only), in history and on the new user message.
- New trailing section, the whisper-reply note (`buildWhisperReplyNote`, `lib/chat/context/whisper-privacy.ts`): when a whisper reached the seat since it last spoke, it names the whisperer and the present seats who did not hear it, says the reply is public, points at the `whisper` tool when the seat holds it this turn (`whisperToolOffered`, from the turn's tool offer), and forbids narrating the private exchange. Empty-is-absent; swipes cut history at the re-rolled row.
- Documented in `help/chat-multi-character.md`. Test: `__tests__/unit/lib/chat/context/whisper-privacy.test.ts`.

#### Fix: startup failed after a General-scope document was created

- On a database that never ran `migrate-remaining-general-to-uploads-v1` (created after 4.4, or one that never had `_general/` files), creating a General-scope document wrote a file under `files/_general/`, which made the migration's `shouldRun` answer true. Its `run()` inserts into `doc_mount_blobs` as that table was before the content/link split, so it failed with "no column named mountPointId" and startup exited, on every boot.
- `shouldRun` now answers false when the mount index has the split schema (`mountIndexHasLinkSplit`): `_general/` is where General-scope documents live, not a leftover to sweep.
- `migrate-remaining-general-to-uploads-v1` and `provision-user-uploads-mount-v1` were labelled `introducedInVersion: '4.14.0'`; they shipped in 4.4.0. With the right label a skipped copy is baselined on any database born later.
- Test: `__tests__/unit/migrations/migrate-remaining-general-to-uploads.test.ts`.

#### Fix: list order, font licence retry, import memories, template hint and qtap links

- "Re-extract memories" in the Salon list and a character's Conversations tab deleted the chat's memories before asking the server to queue extraction, ignoring a failed delete; a refused queue (no extraction profile, no turns) left the chat with no memories. The Salon sidebar's button only queued extraction over the existing rows. All three now call `?action=reextract-memories` through `confirmAndReextractChatMemories` (`lib/chat-utils.ts`), which refuses before anything is touched and otherwise enqueues `MEMORY_REGENERATE_CHAT` (wipe, cursor reset, rebuild). Same confirmation everywhere. Documented in `help/chat-participants.md` and `docs/developer/API.md`. Fixes #242.
- Inventory and Wardrobe title lists sorted with plain `localeCompare`, so "The …" titles filed under T. Both use `compareTitles` (`lib/utils/title-sort.ts`), like the Atlas and scenarios. Documented in `help/inventory.md` and `help/wardrobe.md`. Fixes #312.
- Retrying Add fonts after a font failed added the rest without the licence file. The uploaded licence path is kept in state and reused while the same file is chosen. Fixes #318.
- The imported-chat memory dialog named the first character with a connection profile, counted message pairs, and was disabled when that character had no profile. The action covers every character and resolves its own profile; the dialog says so, counts turns as the server does, and reports the server's `jobCount`. Documented in `help/chats.md`. Fixes #330.
- "Draft formatting instructions" appended the hint to form state only; the rich prompt editor reads its value on mount, so nothing showed and the next keystroke dropped it. The editor is remounted after the append. Fixes #249.
- A qtap:// link outside a chat resolved against, and opened into, the first Salon open in any pane, posting a Librarian note there. A link now belongs to the workspace tab it is rendered in (`chatIdForLink`); outside a chat it is checked by the new standalone `POST /api/v1/documents?action=resolve-document` and opens in a `document-standalone` tab. Documented in `help/document-editing-tools.md`. Fixes #248.

#### Fix: Salon dialogs, typed edits, workspace panels and themes

- Add Character reset the chosen "Controlled By" profile whenever the character list refreshed. The default is applied only when the selected character changes. Fixes #274.
- Rename Chat reopened with text the user had cancelled, and an automatic retitle could overwrite typing. The dialog re-seeds from the chat only when it opens. Fixes #275.
- Run Tool treated an untouched required yes/no field as missing, and showed "(valid)" for unparseable JSON in object and array fields. Required booleans start as `false`; a field with a JSON parse error fails validation. Fixes #289.
- Run Tool cleared the chosen tool and form when the chat's first active character changed. The reset runs only on open; the speaker is refilled only when unset or no longer active. Fixes #291.
- Mention chip cards could not be pinned open from the keyboard. Both chip variants use `activateOnKey`. Fixes #292.
- Enter or Space on a button or link inside a chat card opened the chat. The card uses `activateOnKey`, which ignores keys aimed at inner controls. Fixes #245.
- A private custom-tool roll's announcement bar said "to unknown". `WhisperTag` resolves names through `resolveWhisperTargetLabel` with the current user id. Fixes #308.
- The terminal kill button's accessible name ignored its confirm state, the Save Image picker exposed no selection, and the Speaking As portrait had no image role. The kill button's `aria-label` follows `confirmKill`; the picker is a labelled group of `aria-pressed` buttons; the portrait is `role="img"`. Fixes #310.
- A refused Document Mode or standalone-document save only reached the console. `DocumentSaver` takes an `onRefused` callback (also called when the write throws); both callers show the server's message in an error toast. Documented in `help/scriptorium.md`. Fixes #352.
- The State editor threw away JSON being typed when the chat's state changed in the background. The text is held in `useDraft`. Fixes #279.
- Edit Enclave threw away typed edits when the room's status was re-read. The form is held in `useDraft`. Fixes #302.
- The Profile page kept the old name, email and avatar after a save. The returned profile is written into `queryKeys.userProfile.detail` and the key is invalidated. Fixes #299.
- Rename/Replace executed whatever was typed at the moment, not what the preview showed. The preview is stored with the request body it was computed from and is shown, and executable, only while the inputs still produce that body. Fixes #240.
- Search and Replace could show counts for an earlier search. Each preview request has an `AbortController`, out-of-date responses are dropped, and the preview clears when the inputs change. Fixes #324.
- A failed autonomous-room start, pause or resume rolled back without a message. The hook shows the server's error in a toast. Fixes #282.
- The autonomous-room badge nested a button inside a link and named it Pause / Resume when the room would start; the delete confirmation popover had no dialog role, focus handling or Escape. The badge is a link beside a button named Start / Resume / Pause; the popover is a labelled `role="dialog"` that focuses Cancel, closes on Escape and restores focus; the settings card's Delete toggle reports `aria-expanded`. Fixes #277.
- The LLM Inspector slide-over stayed open, and answered Escape, over other workspace tabs. `SlideOverPanel` stands down while its tab is hidden, as `BaseModal` does. Fixes #278.
- The help chat swallowed a failed new conversation, and New Chat left the previous reply streaming. A failed create shows an error on the ask view and puts the question back in the composer; New Chat and opening a past chat stop the stream. Fixes #303.
- Switching themes quickly could leave an earlier theme's styles applied, and a failed preference save was silent. A stale token load is ignored, preference saves run in order, and a failed save shows an error toast. Fixes #276.
- Uninstalling a theme from its preview left the preview open as "Default". The preview closes on a successful uninstall and whenever its theme leaves the list. Fixes #285.

#### Fix: settings cards, tools cards and Aurora dialogs

- Concierge refusal threshold, detection threshold and custom classification prompt saved on every keystroke or step and were disabled mid-save, losing characters and focus. They hold a `useDraft` copy and save on blur / Enter (slider on release). Fixes #250.
- Tag style editor saved the emoji per keystroke, a pending debounced colour save could undo Bold / Italic / Strikethrough ticked meanwhile, and a failed list load showed nothing. Emoji saves on blur; the colour timer merges into the tag's latest style and immediate saves carry any pending colour; a load failure shows an error with Retry. Fixes #251.
- Roleplay and prompt template save errors rendered on the page behind the open modal. They now render inside the modal; the prompt banner's no-op Retry is gone. Fixes #252.
- Making an embedding profile the default queued the full re-embed twice (server on save, then the client's "Re-embed Everything?" prompt). The prompt and the client `?action=reindex` call are removed; the modal announces the server's re-embed and notifies the queue. Fixes #258.
- The Context Compression and Simultaneous Labours sliders ignored keyboard changes (they committed only on mouseup / touchend). New `useCommittedRange` hook (`hooks/`) shows every change and commits on pointer up, key up or blur. Fixes #259.
- Tool and subgroup checkboxes under a disabled plugin group (or subgroup) accepted clicks that changed nothing. They are disabled with a hint, and the toggle handlers refuse blocked rows. Fixes #323.
- Collapsing the Almanack card mid-run lost the progress and the finished report, and allowed a second run. The run lives in a module-level store read through `useSyncExternalStore`; a remounted card resumes the bar, and a report finished while collapsed opens on the next mount. Fixes #325.
- Memory recall settings kept showing a value whose save failed. Each control reverts to the value in force when the save returns false. Fixes #326.
- Tasks Queue View / Pause / Resume / Delete failures only reached the console, and Delete ran without asking. Failures show in the card's error line and a toast; Delete asks through `showConfirmation`. Fixes #327.
- Toggling a plugin invalidated the whole plugins namespace, re-running the npm upgrade check and blanking the Upgrades list. A toggle now invalidates only `queryKeys.plugins.list()`; the Upgrades spinner shows only on first load. Fixes #283.
- The Settings page could jump to another group by itself as attention chips loaded or changed. The default group is latched on the first render where chips are ready. Fixes #286.
- An attention chip did not switch the Providers card to By provider or open the provider's card once the user had chosen a view or the card was already open. The view override resets when the focus target changes, and the focused provider card opens. Fixes #287.
- The Character Optimizer reported success and closed when applying failed (it read a stale `error`). `applyChanges` returns a boolean that `handleApply` branches on. Fixes #238.
- Undefined CSS variables in TSX (`--muted`, `--primary`, `--qt-success`) left colour swatches blank and checkboxes unthemed at ten sites. Replaced with `--color-muted` / `--color-primary` / `--color-success`; `scripts/check-css-vars.mjs` now also scans `var()` in TS/TSX under `app/`, `components/` and `lib/`. Fixes #270.
- The character delete dialog could send the delete twice. `onConfirm` may return a promise; the dialog locks its buttons and the modal (`busy`) while it runs. Fixes #271.
- Deleting a group from the Aurora grid ran with no confirmation. It now asks, naming the group (`app/aurora/shared/confirm-delete-group.ts`). Fixes #272.
- AI Wizard scenarios that failed to save were dropped silently. `saveGeneratedScenarios` returns a `failed` count and logs non-OK responses; both character pages show an error toast. Fixes #273.
- Saving or deleting a progression in Aurora erased the entries the engine could not parse. The hook keeps the raw `progressions` object and writes every other entry back unchanged; a non-object `progressions` value refuses the write instead of overwriting it. Fixes #239.
- Character memory search sent a request on every keystroke. The search term follows the input after 300 ms. Fixes #269.
- Dressing instructions could show another wardrobe's text after switching quickly. Already fixed by the query-keyed hook in the 4.14 front-end pass; regression tests added. Fixes #280.

#### Fix: setup, startup, restore, delete-all-data and AI import

- `/setup` spun forever when the unlock-state check failed, and a non-OK response without a `state` left an empty card. `checkState` now checks `res.ok` and `data.state`; on failure the page shows the error and a Retry button that runs the check again. Fixes #328.
- The version-guard page's CLI remedy could not work as written: it omitted `--write`, and `--write` refuses while the running server holds the instance lock. The page now says to stop Quilltap first, shows `npx quilltap db --write "UPDATE ..."`, and mentions `--instance` / `--data-dir`. Documented in `help/database-protection.md`. Fixes #329.
- The startup progress card flashed white with dark-mode text before the theme loaded. It now wears `qt-pretheme-card`, which pins a dark surface and its text colours (the bootstrap backdrop is dark in every mode) and turns off the card transition, so background and text never disagree. Fixes #354.
- Unticking a provider in the setup wizard left `chatConfig`, `cheapConfig`, `embeddingConfig` and `imageConfig` pointing at it, so Save still created its profiles. `TOGGLE_PROVIDER` now clears every config that names a removed provider. Fixes #331.
- Editing a key or base URL after validating it in the setup wizard kept Next enabled and saved the earlier key and URL. The inputs now dispatch the new `INVALIDATE_API_KEY` (wizard state goes unvalidated, the stored key id is kept) and the base URL field writes through `SET_BASE_URL`, which drops an emptied URL. Fixes #332.
- Closing a finished restore with the X, Escape or an outside click skipped the page reload. `RestoreDialog`'s `handleClose` runs the restore-complete path whenever a `restoreSummary` is set. Fixes #333.
- The restore drop zone invited a drop but had no drop handler, so the browser opened or downloaded the file. `RestoreItemSelector` now handles drag and drop (with an active-drop highlight) through the hook's new `selectFile`, which refuses anything but a `.zip`; the file input's `accept` is `.zip` only. Fixes #334.
- After Delete All Data, the rest of the app kept showing deleted rows from its client caches. Closing the dialog after a completed delete (Done, X, Escape or outside click) reloads the page, as a finished restore does; the dialog cannot be closed mid-delete. Projects were already counted. Fixes #349.
- A failed AI import generation left step 3 with no way out but closing the dialog, closing it did not stop the server's stream, and a stream that ended without a `done` event spun forever. Step 3 now offers Back and Retry after a failure; `useAIImport` aborts the run's `AbortController` on unmount, reset and a new run, and settles the run with an error when the stream ends without `done`. Fixes #253.
- The AI import success message never showed "(N entities imported)": the server sends `imported` as a counts object. `totalImportedCount` sums it. Fixes #284.
- Tests: `wizard-reducer-provider-edits.test.ts`, `restore-dialog-close-and-drop.test.tsx`, `setup-page-check-failure.test.tsx`, `ai-import-wizard-failed-generation.test.tsx`, `total-imported-count.test.ts`.

#### Fix: image viewer, photo albums, My Photos and item pictures

- "Save to my gallery" from a character's photo album failed with "Image not found", and the viewer's "In Photo Albums" panel came up empty: album pictures are photo-album links with no `files` row, and both lookups wanted a file id. `POST /api/v1/photos` and `saveToUserGallery` now take exactly one of `fileId` or `linkId` (a link is read from its blob), the viewer sends `linkId` when it has one, and `GET /api/v1/images/[id]` answers a link id with that picture's album links. Fixes #260.
- The image viewer's album toasts said "character's photo album" when the character list was not cached on open. `useImageActions` reads the live list instead of a copy taken on first render. Fixes #297.
- After paging onto a missing image, every later image in the viewer showed the deleted-image placeholder, and a slow album lookup for an earlier image could overwrite the current one's links. The placeholder resets when the image changes, and stale lookups are ignored. Fixes #300.
- The photo gallery modal's and the Generate Image page's thumbnail actions stayed transparent when reached by keyboard. They show on `group-focus-within`, and the Generate Image buttons have `aria-label`s. Fixes #298.
- A failed delete in a character's embedded photo gallery still removed the tile. `handleDeleteImage` returns whether the delete succeeded, and the tile is removed only then. Fixes #301.
- A failing "load more" on My Photos was retried as fast as it failed while the end of the grid was in view. A failed next page now stops automatic loading (`isFetchNextPageError`) and shows a Try again button. Fixes #350.
- The library file picker's photo gallery ignored the Salon's quick-hide. Its thumbnails use `HiddenImageTile` while images are hidden. Fixes #290.
- Delete under an Inventory or Atlas picture removed it permanently on one click. `ItemPicturesSection` now asks first, with the Wardrobe's wording. Fixes #311.
- The Inventory and Atlas picture Upload control was a label around a `display: none` input, so the keyboard could not reach it, the same file could not be uploaded twice, and it stayed live while another picture action ran. It is a button that opens the hidden input, clears the input after each pick, and is disabled while busy. Fixes #265.
- Create NPC dropped the chosen avatar and left the uploaded image attached to nothing: it read the image id at the top level of a response that nests it under `data`. It reads `data.id`, and a failed avatar step now shows an error toast instead of the success toast. Fixes #243.
- Tests: link saves in `user-gallery-service.test.ts`, avatar cases in `CreateNPCDialog.test.tsx`, plus component tests for the viewer, gallery hooks, My Photos paging, the library picker and the item pictures section.

#### Feature: Auto-Configure reads observed tool reliability from the LLM logs

- Auto-Configure now has a source stronger than any catalog for native tool support: what the route's own logs show. `lookupModelFacts` (`lib/llm/model-catalog.ts`) takes `routeProfileIds` (the user's profiles with the target's provider, model and base URL, from `sameRouteProfileIds`) and, before any catalog, asks `observeToolReliability` (new `lib/llm/tool-reliability.ts`). A decisive verdict sets `supportsTools` with the new source kind `'observed'`, labelled "observed in your last N native tool calls on this route (F failed)"; an inconclusive one leaves the catalogs to answer. A verdict of unreliable makes `autoConfigureProfile` recommend Simple JSON; `profileUpdateFromAutoConfigure` still moves only from `auto` or `native`.
- The sample is the newest 50 requests that sent native tools (`request.toolCount > 0`, so text-protocol rows never count), read by `LLMLogsRepository.findRecentNativeToolSamples` from the newest 300 rows of those profiles. `classifyNativeToolOutcome` counts a parsed native call (or, on older rows, a `tool_calls` / `tool_use` finish) as ok; a `MALFORMED_FUNCTION_CALL` / `UNEXPECTED_TOOL_CALL` finish, a tool-call finish with nothing parsed, a tool-unsupported error, or a tool call written into the prose as failed; anything else as no evidence. Unreliable needs at least 5 decisive samples, 3 failures and a failure share of 1/3; reliable needs a share of 10% or less.
- The Salon's streaming log row (`streamMessage`, `streaming.service.ts`) now records `response.toolCalls` — what the provider plugin's `parseToolCalls` found — whenever native tools were sent, an empty list included; `logLLMCall` keeps an empty list instead of dropping it. Before this no streamed row recorded its calls, so a Gemini call that finishes `STOP` with a function call looked like plain prose.
- The profile form's Auto-Configure note says when Simple JSON was chosen because native calls were observed failing.
- Tests: `__tests__/unit/lib/llm/tool-reliability.test.ts`, `__tests__/unit/lib/database/repositories/llm-logs-native-tool-samples.test.ts` (real SQLite, compressed columns), additions to `model-catalog.test.ts`, `auto-configure.test.ts` and `streaming-message-logging.test.ts`.

### 4.14.2

#### Fix: Salon shortcuts, message actions, turn controls and pane state

- Cmd+Shift+T, Cmd+Shift+D, Cmd+Shift+F, Cmd+Shift+L and Escape acted on every open Salon tab, hidden ones included. A Salon now answers its document-level shortcuts only while the focused pane shows it or one of its own child tabs (`salonOwnsKeyboard`, `app/salon/[id]/salon-keyboard.ts`). Fixes #263.
- Escape in a dialog over a maximized document or terminal pane also dropped the pane back to split. The Salon's Escape handlers ignore a key pressed inside a `dialog` / `alertdialog` (`isFromDialog`). Fixes #304.
- The header's character chips kept a character's old name and avatar after a rename or a new portrait. The effect's key now includes the name and avatar source, not just the ids. Fixes #305.
- A finished whisper closed a second whisper dialog opened while its reply streamed, losing the typed text. `onSent` only refreshes the chat now (the dialog already closed itself). A failed whisper shows an error toast and keeps the dialog open with its text. Fixes #288.
- Swiping one reply after swiping another reverted the first, and a delete run from a row's old closure could restore a deleted message or remove one that had arrived since. Swipes go through `stepSwipe` in `useChatData` (reads the live refs), and `useMessageActions` reads the transcript through a ref and writes only functional updates. `switchSwipe` and the `setSwipeStates` prop on `VirtualizedMessageList` are gone. Fixes #264.
- The delete-message dialog always said "1 swipes". The confirmation carries the length of the server's `messageIds`, and "swipe" is singular for one. Fixes #281.
- Four Salon actions failed silently: a refused queue / dequeue kept its optimistic badge (now rolled back with a toast); a failed "Not dangerous" left the blur with no message (now toasts); Copy claimed success before the clipboard answered (now awaited, with an error toast on refusal); a failed document close removed the pane anyway (`closeDocumentForChat` now throws on a refusal, and the pane stays open with a toast). Fixes #306.
- While one character spoke, the others' cards read "Nudge" and the nudge was refused. `ParticipantCard` takes `roomIsGenerating` from the sidebar, so those buttons read "Queue" and queue. Fixes #254.
- "Speaking as" stayed on after the server ended an impersonation (an LLM profile picked on the card, or another window). `useImpersonation` adopts the server's list even when empty, and lets go of an active speaker the server dropped. Fixes #313.
- A hidden terminal pane reappeared, and the agent-mode toggle flipped back, whenever another writer spread the chat object. `useTerminalMode` re-hydrates on the terminal fields, not the object; the agent-mode sync keys on `resolvedAgentModeEnabled`, and a toggle writes its result into the chat. Fixes #262.

#### Fix: connection, embedding and image profiles, and the default-profile pickers

- Re-saving a profile made by the setup wizard (or imported with no sampling parameters) wrote `max_tokens: 1000`, `temperature: 1` and `top_p: 1` into it, because the editor filled absent values in on load. An absent value now stays absent and is left out of the save, so the provider keeps its own default; the form shows "provider default" with a "Use provider default" button on each slider, and the profile card shows "provider default" instead of invented numbers. Fixes #256.
- The connection profile dialog said nothing when Save, Fetch Models, Send Test Message or Auto-Configure failed; only Test Connection showed its error. Every operation's error is now shown in an alert, the save error above the footer. Fixes #255.
- A new connection profile dialog reopened with the last new profile's connection result, model list and errors, and the embedding profile dialog kept its previous fetched models (offered for whatever provider the fresh form started on). The connection dialog is keyed per opening and clears its operations' errors on open and close; the embedding dialog is mounted only while open and offers fetched models only for the provider they were fetched for. Fixes #294.
- Escape in the model search box (providers with more than ten models) closed the whole profile dialog and discarded its edits. With the list open, the search box takes the Escape for itself; with it closed, Escape still closes the dialog. Fixes #257.
- The image profile form could show the previous provider's models after a quick provider or key switch, whichever fetch answered last winning. Only the newest request may write the list. Fixes #295.
- The Cheap LLM, story-background, wardrobe-image, image-description and Concierge cards stayed on their loading state forever when one of the three profile lists failed, and the attention strip never became ready. `useChatSettings` derives `loadingProfiles` from the queries' `isPending` and exposes `profilesError`, which `WithChatSettings` shows above the card. Fixes #293.
- Text-replacement edits and deletes the server refused, an embedding Fetch Models that failed, and a failed Re-embed Everything were never shown. The rules card shows the refusal; the embedding dialog shows a fetch error, and the re-embed dialog stays open with the error instead of closing as if it worked. Fixes #296.
- The New Chat seat, Create NPC, Hand Off to AI and Character Optimizer dialogs each had their own default-profile rule, and some preselected a character default that had been deleted. All now use `resolveDefaultConnectionProfileId` (character default while it exists, then the profile marked default, then the first). Stopping an impersonation with a new profile now checks the profile before removing the impersonation, so an unknown id is a 404 with the seat untouched. Fixes #246.
- Choosing "No default profile" (or "User Acts As Character") in Aurora's Chat Defaults never cleared the stored connection profile: the patch carried `undefined`, which JSON drops. It now sends `null`. Fixes #237.
- Re-running the provider wizard from Settings created every profile again, so an unchanged run stopped on "already exists" and a partly changed one half-saved. Settings mode now records which profile each part was preloaded from, and Save keeps an unchanged part, updates the same row when only the model changed (renaming it only when it still carries the wizard's own name), and creates only for a new provider, under a free name (`planProfileWrite`, `components/setup-wizard/profile-plan.ts`). A preloaded Built-in embedding profile shows as the Built-in option. Fixes #268.

#### Fix: Pascal's Workbench, the Proving Bench and the hold dialog

- A condition key could not be typed in order when a prefix of it was already tested on the same line (typing `hp_max` beside `hp` stuck at `h`). `useLineSlotGuard` (`components/custom-tools/ConditionGroups.tsx`) now applies key-text edits while they collide, keeps the duplicate notice up, and refuses only a subject or comparator change that lands on a taken slot; `validateDraft` still blocks the save. Outcome chips and the gate both. Fixes #266.
- The outcome message's "Insert value" menu had no keyboard handling. It is now the shared `ItemActionMenu` with a visible trigger: focus moves in on open, arrows / Home / End move, Escape and Tab close it, an outside click closes it. Fixes #314.
- JSON mode could save broken JSON without the "Save it broken?" confirm when Save was clicked within the 300 ms parse debounce. `handleSave` now judges the live text; the debounced parse only drives the issue list. Fixes #315.
- `/custom-tools?new=1&mount=<id>` did not preselect the save destination. `DestinationPicker` takes `initialMountPointId`, and the wardrobe vantage of an unsaved draft opens on that store. Fixes #316.
- Clicking the already-selected "Hand-typed sheet" on the Proving Bench reset the sheet to `{}`. Re-choosing the current mode keeps the sheet. Fixes #317.
- Renaming a tool's file on save deleted the old file without a conflict check, and Save stayed enabled during the rename. The old file's mtime is now checked first (a change opens the conflict dialog and nothing is written), and Save and the form are disabled while the rename runs. Fixes #319.
- The Proving Bench ticked a one-second clock whenever the fact sheet was hand-typed. It now runs only while the sheet has a `progressions` key. Fixes #320.
- The audit button said "Deal a thousand hands"; it deals ten thousand. Fixes #321.
- Test rolls and the audit looked up row labels in the live draft, so editing the table relabelled old results. Each roll and audit now keeps the draft it was dealt against. Fixes #322.
- After Re-ask in the Pascal hold dialog with nothing (or only the answer) pinned, the dialog went on showing the original deal while "Deal it" used the new answer. Once re-asked, the dialog shows the server's preview, including with no pins. Fixes #244.

#### Fix: import selection, server-side document close, character delete preview, nested dialog order

- The import preview's checkboxes did nothing; every entity in the file was imported, and Overwrite replaced entities left unticked. `applyImportSelection` (`lib/import/quilltap-import/selection.ts`) now cuts the bundle to `selectedIds` before any write: a listed kind keeps only its ids, an absent kind is imported whole, a left-out row is neither imported nor counted as skipped, and a left-out character's memories and vault (and a left-out project's or group's official store, and a left-out store's folders, documents, blobs and links) go with it. The preview now starts with everything ticked. Fixes #267.
- Unsaved Document Mode edits were dropped when the server closed the document (a character's `doc_close_document`, or the chat returning to normal mode). `useDocumentMode` now saves a dirty pane before removing it and keeps it open with a toast if the save is refused, as an operator's close does. Fixes #261.
- Deleting a character when the cascade preview failed also deleted its exclusive chats and images. `CharacterDeleteDialog` now cascades only what a loaded preview showed, so a failed preview deletes the character alone. Fixes #241.
- A dialog nested inside another BaseModal's children came back below its parent after a workspace tab switch (or when both opened in one commit), and Escape closed the parent. `BaseModal` keeps a tree of open nested modals and, after the commit, moves a child that landed before its parent to the top of the body. Fixes #351.

#### Fix: problems found dogfooding the front-end pass

- Document Mode could not save a Quilltap General document. The open-document row stores `mountPoint: null` for a document outside any store, Document Mode sends it back on every save, and the request schemas accepted only a string or nothing, so each autosave was a 400 and the pane stayed "Unsaved". `documentTargetFields` / `openDocumentFields` (`lib/documents/operator-doc-http.ts`) now read `null` as no mount.
- Clicking a character's name (or its Chat button) on the Characters tab drilled into the character in place and also opened a second Character tab, because the workspace link interceptor handled the same click. Anchors that handle their own click in place now opt out with `workspaceInPlaceProps` (`components/workspace/WorkspaceLinkInterceptor.tsx`).
- Pascal's Workbench: choosing JSON in the Form / JSON switch with the arrow keys dropped keyboard focus to the page, because the chosen option was disabled. It stays enabled, and choosing JSON again while already in JSON no longer re-serializes the draft over the text being edited (regression from the `SegmentedRadioGroup` conversion).
- Delete All Data's dialog is an `alertdialog`; `WizardModal` passes `role` through to `BaseModal`.
- `npm run lint` failed on a `qt-text-*` placeholder in `Spinner.tsx`'s doc comment, which the `qt-*` class check read as a class name; the comment is reworded.

#### Refactor: front-end pass (shared hooks and components, dead code, server state into the query cache)

A whole-tree audit of the client (`app/`, `components/`, `hooks/`, `lib/hooks`, `lib/query`) followed by the refactors it found. About 390 files, roughly 6,100 lines added and 12,200 removed. Meant to be behavior-neutral except where listed. Record, with what was examined and left alone: [refactor-4-14-front-end.md](developer/features/complete/refactor-4-14-front-end.md). The audit's 115 verified bugs are filed as #237–#351; the ones this change fixes are listed below, the rest are open.

- **One shape where there were copies.**
  - Documents: `DocumentSaver` (`app/salon/[id]/hooks/document-saver.ts`) is the one autosave / in-flight join / 409 reload machine for Document Mode and standalone document tabs.
  - Salon: `postChatAction` and `updateParticipant` replace eleven copies of the fetch-and-toast dance in `useChatControls`; `useResizableDivider` serves both split dividers; `ChatModals` takes the modal state whole; `useParticipants` runs once.
  - Items: `ItemPicturesSection` and `ItemTransferDialog` serve the Inventory and the Atlas; the Scriptorium list and detail hooks share `document-store-requests.ts`.
  - Custom tools: `issuesAt` / `IssueLines`, `useLineSlotGuard`, `ReferenceRows`, the comparator rules in `lib/pascal/tool-draft.ts`, `useCustomToolDestinations`.
  - Theme editor: `DraftEditor.tsx` (1,262 lines) is split into `use-draft-saver.ts`, `use-editing.ts`, `calliope/use-proposal-actions.ts`, `DraftHeader.tsx` and `seek-frames.ts`.
  - Settings: chat-settings defaults and types are derived from the Zod schemas instead of hand-copied; `useProvidersQuery`, `usePromptTemplatesQuery` and `use-tags.ts` are the single reads of their endpoints; the thirteen list hooks bind one `useEnvelopeListQuery`; `ProfileOption`, `useAnnounceAssociations`, `useToolSettingsDraft`.
  - Streams: `readAgentSse` reads the help chat, the Brahma console and the Scenario Builder; the optimizer, the AI wizard and regeneration use `splitSseBuffer`.
  - Shared UI: `Spinner` (32 inline SVG copies), `EmptyStatePanel` (7), `SegmentedRadioGroup` (6 radio groups), `WizardStepIndicator` (3), `SeatThumb`, `ConsoleBubble`; `usePersistentState`, `useChatMentions`, `open-href-in-workspace.ts`, `characterAvatarSrc`, `isMacPlatform`, `remarkPluginsFor`, `COMPOSER_NODES`, `resolveDefaultConnectionProfileId`.
- **Server state into the query cache.** The effect-and-state loaders the audit found are now queries (document picker, save-image albums, chat cost, formatting toolbar, inline search, help topics, tags, My Photos as an infinite query, scenario lists, prompt templates, theme preview, wardrobe instructions, the delete-character preview, startup status, data directory, unlock state) and the raw `fetch` writes beside them are mutations on `apiFetch`. Raw `fetch(` in client code went from 347 to 230; what remains is streams, uploads, the setup pages and sites whose messages embed the HTTP status.
- **`apiErrorMessage(err, fallback)`** now returns the caller's fallback when a failed response carried no `error` / `message` sentence, instead of the error's own "Request to <url> failed: 500" text.
- **Dead code removed:** `GenerateImageDialog` (nothing could open it), `RoleplayAnnotationButtons`, `useListManager`, `ProjectTabs`, `useWorkspaceLink`, `ui/ProfileCard`, six re-export shims, the `isLLMEditing` and `clear_focus` chains in Document Mode, the Settings page's standalone-URL branch, the plugin `filter=installed` query, and unused props, state and exports across the Salon hooks, the wizards and the tool dialogs.
- **Fixed by this change:** the Salon keeps a roleplay template's old formatting (#335); a saved tag color does not show elsewhere (#336); the Scriptorium list hides why a create or rename failed (#337); the formatting toolbar can show the previous template's buttons (#338); the LLM log viewer shows blank content (#339); the document picker can show the wrong store list (#340); a failed transcript record for a generated image is silent (#341); inline search can show an older query's results (#342); the New Chat prompt picker can mark the wrong prompt "(Default)" (#343); a reinstalled theme previews its old version (#344); the export step counter jumps (#345); Cancel in Default Tool Settings keeps unsaved toggles (#346); profiles linked to a key automatically still show as keyless (#347); pickers warn "No API Key" on keyless providers (#348). Partly: Delete All Data now shows and counts Projects (#349).
- **Visible differences.** Pascal's Workbench asks its confirmations and its rename prompt in the house dialogs instead of the browser's. The six segmented radio groups in the Workbench take arrow keys. Search & Replace and the import wizard wear the setup wizard's step indicator, and Search & Replace has Cancel beside Back. The auto-lock warning is a standard warning toast. The LLM log viewer shows full message text with "Show all". Roleplay-template buttons, the theme browser's inputs and a few settings headings use the `qt-*` classes, so they follow the theme. Shift- or Alt-click on a homepage card opens a browser window rather than a workspace tab. A failed "remember my choice" on the delete-message dialog now says so.
- **Accessibility:** `aria-label`s on the icon-only buttons the audit found; orphan `<label>`s made group names; plugin tabs and radio groups carry their roles and state.
- **Tooling:** `scripts/check-modal-shell.mjs` reads the files on disk (tracked and new, minus deleted), so it no longer crashes on an unstaged deletion or misses an unadded file.
- **Tests:** 34 new test files for the shared modules (among them `document-saver`, `SegmentedRadioGroup`, `read-agent-sse`, `use-envelope-list-query`, `usePersistentState`, `api-error-message`, `item-pictures-section`, `tool-draft-chip-rules`). Tests of deleted dead code were removed with it; no assertion was loosened beyond allowing `apiFetch`'s `signal`.

#### Fix: usage counters and chat cost count every provider call

- Usage is now counted per provider call in one place, `accountLLMCall` (`lib/services/usage-accounting.service.ts`), called from `logLLMCall` before the logging-enabled check, so counts no longer depend on LLM logging being on or on log retention. The per-surface tracking (`lib/services/token-tracking.service.ts`, removed) and the chat-total bump in `createSystemEvent` are gone.
- Fixed undercounts: a Salon turn with tool round-trips counted only its last request (`streaming.usage` was overwritten per call); swipes and regenerations were never counted; failed failover attempts were dropped; background tasks never reached the profile's counters.
- Connection profiles keep two ledgers, chat (`CHAT_MESSAGE`, `TOOL_CONTINUATION`) and automatic (every other log type), split by `usageCategoryOf` (`lib/schemas/llm-log.types.ts`). Each has a call count, uncached prompt, completion, cache-read and cache-write tokens. They replace `totalTokens` / `totalPromptTokens` / `totalCompletionTokens` / `messageCount`. Column list and readers: `lib/llm/profile-usage.ts`. The only writer is `ConnectionProfilesRepository.incrementUsage` (`$inc`), and the columns are patch-only.
- Migration `split-profile-usage-counters-v1`: adds the ten columns, moves the old totals into the chat ledger, backfills the automatic ledger from whatever `llm_logs` rows are left, drops the old columns, and adds `chats.totalCacheReadTokens` / `totalCacheWriteTokens`. Old `.qtap` bundles and backups map the old fields to the chat ledger in `seedLegacyConnectionProfileFields`.
- Chat cost: every call with a `chatId` adds its tokens (`ChatsRepository.addCallUsage`) and then its cost (`addEstimatedCost`). Both use `$inc`. Cost used to be read-then-set, so in the job child all but the last call of a job were lost. The chat usage columns are now patch-only. `$inc` in the SQLite translator now does `COALESCE(col, 0) + ?`, so a NULL `estimatedCostUSD` can be incremented.
- Cache tokens are priced. `ModelPricing` gains `cacheReadCostPer1M` / `cacheWriteCostPer1M`, parsed from OpenRouter (`parseOpenRouterPricing`). `estimateCallCost` fills missing cache rates from OpenRouter's public data for the same model, and prices any rate still unknown at the input rate instead of zero. The cost summary shows cached and cache-written tokens.
- Anthropic plugin 1.0.74: `promptTokens` now includes `cache_creation_input_tokens`, which matches the plugin rule (every input token except cache reads) that OpenRouter and NanoGPT already follow. Cache writes were missing from Anthropic token totals. Autonomous-room token budgets now count Anthropic cache writes as well.
- The character wizard and AI import now record `connectionProfileId` on their log rows. They, and the vision description call, log before their completeness checks, so a truncated answer is still counted. Several direct provider call sites now pass `cacheUsage`.
- Chat profile pickers list the profiles most used for chat first (`orderProfilesByChatUse`): new chat, add character, new NPC, switching a participant's profile, the participant sidebar, and a character's default profile. The Settings list keeps its manual order. The profile card shows a Chat line and an Automatic line, each with calls and tokens.
- Tests: `__tests__/unit/lib/services/usage-accounting.service.test.ts`, `__tests__/unit/lib/llm/profile-usage.test.ts`, `__tests__/unit/migrations/split-profile-usage-counters.test.ts`, `__tests__/unit/plugins/anthropic-usage-cache-tokens.test.ts`, plus cases in `llm-logging.service.test.ts` and `connection-profile-legacy-fields.test.ts`.

### 4.14.1

#### Dependencies: npm update across root, packages and plugins (second pass)

- Ran `npm update -S` in the root project, every package and every plugin. Notable bumps: `openai` 7.65, `@anthropic-ai/sdk` 1.14 (anthropic plugin), `@openrouter/sdk` 1.5.142, `dompurify` 3.5.0, `@tanstack/react-query` / `react-query-devtools` / `eslint-plugin-query` 5.108.4, `@tanstack/react-virtual` 3.14.28, `tar` 7.5.24, `@types/react` 19.3.3, `@types/node` 24.19.4, `@napi-rs/canvas` 1.2.1 (CLI)
- The plugins now require `@quilltap/plugin-utils` ^2.7.8
- plugin-types 2.13.1 and plugin-utils 2.7.9 published (dependency-only); patch bumps to 14 plugins (`package.json` and `manifest.json`, all but builtin-embeddings), rebuilt

#### Fix: regenerating a reply forms memories from the new swipe (#236)

- With the default swipe cascade (`onSwipeRegenerate` = `DELETE_MEMORIES`), regenerating a character's reply retired the memories formed from the replaced line and never extracted any from the new one, so every swipe made the character forget that exchange. `regenerateMessageAsSwipe` (`lib/services/chat-message/regenerate-swipe.service.ts`) now goes through the edit path's `regenerateEditedMessageMemories` (`message-edit-impact.ts`, new `reason: 'swipe-regenerate'` option): the turn's AUTO memories are retired and a memory extraction job re-reads the turn with the new swipe in place of the old one. `REGENERATE_MEMORIES` does the same; `KEEP_MEMORIES` still neither retires nor extracts. With no extraction profile, the old line's memories are retired as before.
- Extraction now reads a swipe group as its newest variant only. `loadChatMessageEvents` (`turn-transcript.ts`) drops superseded variants through the new `withoutSupersededSwipes` (`lib/chat/swipe-variants.ts`), and `locateMemorySource` locates a turn on that same reading, so a replaced variant is no longer extracted beside its replacement and no longer splits an autonomous room's speaker turn. This also applies to *Re-extract Memories*, the chat-wide memory regenerate and SillyTavern imports with swipes.
- The server keeps no record of which swipe the operator is viewing, so extraction follows the newest variant, which is what the Salon shows by default. Swiping back to an older variant does not restore its memories.
- Regression tests: `__tests__/unit/lib/services/chat-message/regenerate-swipe.service.test.ts` ("memory cascade"), `message-edit-impact.test.ts`, `load-chat-message-events.test.ts`, `__tests__/unit/lib/chat/swipe-variants.test.ts`.

#### Docs: 4.14.1 release notes

- New `docs/releases/4.14.1.md` covering the output-token ceiling, cheap-LLM reasoning headroom, summary file titles, History card previews and the custom-tool roster refresh
- Release notes extended with the swipe memory fix (#236) and the fresh-instance dogfood fixes (sample wardrobes, empty-outfit whisper, seatless group chat rotation, project file upload, Speaks First badge, portrait preview wording, Test All background model, job-child DDL)
- `docs/developer/API.md`: documented `GET /api/v1/characters/[id]?action=chats`, including the new `summaryExcerpt` field

#### Fix: the sample characters keep their wardrobes on a fresh instance

- The first-startup seed imported Lorian's and Riya's wardrobes into their vaults, and then the one-time `refreshVaultWardrobe` startup task (`lib/startup/refresh-vault-wardrobe.ts`), never yet run on the new database, projected the empty legacy `wardrobe_items` table over every vault and deleted them. Both sample characters had no clothes at all. With no legacy rows anywhere, the task now marks itself done and leaves the vaults alone (`hasAnyLegacyWardrobeRows`, `migrations/lib/legacy-wardrobe-rows.ts`); an upgraded database with rows projects them as before.
- An instance already affected gets the wardrobes back from **Reset Built-in Characters** on the Characters (Aurora) page toolbar.
- Regression test: `__tests__/unit/lib/startup/refresh-vault-wardrobe.test.ts`.

#### Fix: a character with no wardrobe is no longer announced as naked

- At a chat's opening, Aurora's outfit whisper rendered an empty outfit as "completely naked and unadorned" even when the character owned no wardrobe at all (the operator's own persona, any hand-made character). The chat model, the scene-state tracker and the Lantern took it as fact, and the first story background on a fresh instance painted the user's persona undressed. `announceOpeningOutfit` (`lib/chat/opening/arrival.ts`) now skips the whisper when nothing is worn and nothing is in reach; a character who owns clothes and wears none is still announced.
- Regression tests: `__tests__/unit/lib/chat/opening/arrival.test.ts` ("the opening-outfit whisper needs a wardrobe to speak of").

#### Fix: uploading a file from a project's Files card works

- `useProjectFileUpload` posted to `/api/v1/projects/[id]/files/upload`, a route that has never existed, so every upload from the project page failed with a 409 "Server Action unavailable". It now posts to `POST /api/v1/files?action=upload` with `projectId` in the form and reads the `data` field the route returns.
- Regression test: `__tests__/unit/components/files/use-project-file-upload.test.tsx`.

#### Fix: a group chat without a user seat waits for the operator after each round

- In a chat started as "Chat as yourself" (no user-controlled seat; the default for any character without a default partner) with two or more characters, the characters kept answering each other after every message until the chain cap (20 turns or 5 minutes). The operator's posts carry no participant, so they never enter the rotation's cycle bookkeeping, and nothing handed the floor back. Bug 249 fixed only the one-character case. Found in the fresh-instance dogfood run (two characters chained six replies to one message before being paused)
- New `seatlessOperatorRoundAnswered` (`lib/chat/turn-manager/operator-round.ts`): when the human has posted, holds no seat, and every present character seat has answered or passed (`turn-pass`) since that post, `shouldChainNext` returns `user_turn`. A queued nudge still runs; chats with a user seat, genuinely all-LLM chats and autonomous rooms are unchanged

#### Fix: new-chat picker no longer promises who speaks first

- The new-chat character picker (`components/new-chat/CharacterPickerPanel.tsx`) marked the first selected character **Speaks First**. The opening greeting has been drawn by talkativeness, not list order, since before 4.13 (the opening turn's participant resolver), so the mark was often wrong: a two-character chat opened with the second character's line. The badge is gone, and `help/chat-multi-character.md` says how the opener is chosen and that characters can be seated from the Start Chat dialog. Found in the fresh-instance dogfood run

#### Fix: out-of-chat portrait preview says where the picture goes

- The Wardrobe dialog's out-of-chat portrait pane (reached from a character's avatar menu, **Generate portrait…**) said "Generates a one-off preview. Download to keep.", and the help said it saved nothing. The preview is in fact stored as a generated file linked to the character (`lib/wardrobe/routes/preview-avatar.ts`), so it shows in the character's photos and can be set as the avatar from **Choose from photos…**. The pane (`components/wardrobe/AvatarGenerationPane.tsx`) now says so, and the "Discard preview" button is "Close preview", since closing it deletes nothing. `help/wardrobe.md` and `help/character-editing.md` updated. Found in the fresh-instance dogfood run

#### Fix: job child no longer tries to create tables on a fresh instance

- On a fresh instance the first chat's `CONVERSATION_RENDER` job reached `conversation_chunks` in the forked job child before the parent had. A repository's first access runs the schema's idempotent `CREATE TABLE` / `CREATE INDEX IF NOT EXISTS` DDL, and `idx_conversation_chunks_createdAt` is made by no migration, so the child's read-only connection failed with `attempt to write a readonly database` (three errors in the log). The throw also skipped registering the collection's JSON, array and boolean columns, so the child's later reads of that collection were misparsed until restart. Found in the fresh-instance dogfood run
- `SQLiteBackend.ensureCollection` (`lib/database/backends/sqlite/backend.ts`) skips the DDL on a read-only connection and still registers the columns. The parent, the only writer, runs the same DDL on its own first access

#### Fix: setup wizard Test All checks a Manual background model

- Test All tested the chat model and the embedding model, but not a background (cheap) model chosen under **Manual**, which can be a different provider and model. A bad pick passed the review page and showed up later as failing background jobs. Found in the fresh-instance dogfood run
- `TestConfirmStep` now sends the same one-line test message to the Manual model, with its own row result, and the note names it ("Chat, the background model and embeddings work"; `testedSummary`). Auto makes no extra call: it uses the chat provider's key the chat test just proved
- The Manual background profile was named with the raw provider id (`Cheap - OPENAI - gpt-5.4-nano`); it now uses the display name like the other wizard profiles

#### Fix: custom-tool availability follows equip changes in an open Salon chat

- The Salon read a chat's custom-tool roster (`queryKeys.customTools.byChat`) once and kept it. Availability gates on `inventory`, `metadata` or `progress` could flip mid-chat (an equip, a Pascal effect, a tool call), but the composer's wand, the `/` commands and the run dialog kept the old roster until the conversation tab was closed and reopened
- The `chats` realtime topic, which equips and new messages already publish, now invalidates `customTools.byChat(chatId)` (`lib/realtime/topic-map.ts`). The Inventory dialog's offline fallback refresh (`useChatInventory`) includes it too

#### Fix: output-token requests are capped at what the provider accepts

- A profile's max tokens was sent as set, even above the provider's limit. Z.AI rejects any `max_tokens` over 131,072 with a 400; a GLM 5.3 Flash profile at 943,718 made memory extraction, consolidation and fold episode passes fail on every call (about 5,700 failures on one instance since Nov 22). Consolidation asks for the profile's whole budget, plus 4,000 tokens of reasoning headroom
- New `lib/llm/output-ceiling.ts`: `withOutputCeiling` wraps every text provider `ProviderRegistry.createLLMProvider` returns, so `sendMessage` and `streamMessage` lower `maxTokens` to the provider's ceiling. The ceiling is the lower of the model's `maxOutputTokens` in the provider's live catalog (`lookupLiveModelEntry`, new in `model-catalog.ts`) and the manifest's new `providerConfig.maxOutputTokens`. It is resolved once per process per provider, base URL, key and model; a failed catalog read is retried after 10 minutes. The profile's stored value is unchanged
- The Z.AI plugin (1.1.41) declares `maxOutputTokens: 131072` in its manifest and clamps its own requests to it, so it stays within the limit under an older host
- The context budget is unchanged; it already counts at most 20% of the context window for output

#### Fix: character History cards preview the context summary

- Conversation cards on a character's **History** tab previewed a raw recent message, which was often a Staff whisper (Commonplace Book recall, a Host line) and said nothing about the chat
- `GET /api/v1/characters/[id]?action=chats` now returns `summaryExcerpt` (`summaryExcerpt(chat.contextSummary)`, the line the home page's resume card shows), and `transformCharacterChatToCardData` previews it, falling back to the latest message when the chat has no summary yet

#### Fix: cheap-LLM reasoning headroom pushed max_tokens past the model's limit

- The cheap-LLM sender (`sendToProvider`, `lib/memory/cheap-llm-tasks/core-execution.ts`) added 4,000 tokens of reasoning headroom on top of whatever the caller asked for. Memory extraction and consolidation ask for the profile's whole output budget, so a profile on the `Deep` model class (128,000) sent 132,000, and NanoGPT/DeepSeek refused every call with `400 The max_tokens parameter is illegal` (limit 131,072). Consolidation clusters failed and extraction's OTHER fold formed nothing
- `CheapLLMSelection` now carries `maxOutputTokens`, the profile's `resolveMaxTokens` ceiling, set by `selectionFromProfile`. `withReasoningHeadroom` takes an optional ceiling and stops the headroom there, never cutting below the requested answer budget. A selection that swaps in the provider's cheapest model carries no ceiling, since the profile's does not describe that model
- The uncensored image-prompt selections in scene-state tracking, story backgrounds and the image-generation tool were built by hand; they now go through `selectionFromProfile`, which also gives them the profile's provider parameters and keeps a non-Ollama profile's own base URL

#### Fix: conversation summary files follow their chat's current title

- A chat's summary file in each participant's vault (`Conversation Summaries/<title>.md`) was named, and its frontmatter `conversationTitle` set, from the chat's title at the last summary fold. Chats are retitled between folds, so files kept old names and recall's "relevant past conversations" reported old titles
- New startup pass `syncConversationSummaryTitles` (`lib/startup/sync-conversation-summary-titles.ts`), chained after the vault backfill in `instrumentation.ts`, matches each file to its chat by frontmatter `conversationId` and renames it to the current title, with the writer's name rule (`summaryFileName`, or `disambiguatedSummaryFileName` when another conversation holds the name; both now exported from the bridge). A changed frontmatter title is rewritten; nothing else in the file changes
- A rename alone keeps the file's chunks and embeddings. A title rewrite re-chunks the file and queues its embedding again (frontmatter is not embedded, so the vectors do not change). Files whose chat no longer exists and archived characters' vaults are skipped. Matching files are not touched

### 4.14.0

#### Docs: release checklist adds a fresh-instance dogfood step

- New `/release-checklist-3-dogfood`: start a brand-new instance in a scratchpad data directory on its own port, walk first-run setup and the setup wizard in the browser with real API keys (entered by the developer), then a first chat, memory, character creation, tools, projects, images, Brahma, a settings sweep, backup and restore into a second fresh instance, and a restart. Findings are fixed with a regression test or reported
- The old checklist items 3–14 are now 4–15; command files, `DEVELOPMENT.md`'s release list, and references in `CLAUDE.md`, `tag-for-release.md`, `DEAD-CODE-REPORT.md` and two feature specs follow. Earlier CHANGELOG entries keep the numbers they were written with

#### Test: flaky theme-draft export temp-directory check

- `export › removes its temporary directory whatever happens` (`styles-and-import.test.ts`) diffed the shared `os.tmpdir()` before and after `exportDraft`. `operations.test.ts` also exports, in another Jest worker, and its short-lived `qtap-theme-draft-export-*` directory was sometimes caught between the two listings, failing CI intermittently
- The test now spies on `fs.mkdtemp`, records the one directory its own export made, and checks that path is gone. No app change

#### Fix: Reset Built-in Characters kept neither character's id

- The reset rewrote the seed bundle's character ids to the existing ones, then imported without `preserveIds`, so the importer minted new ids anyway. Chats and links that named the old Lorian or Riya were left pointing at rows that no longer existed
- The id plan is now `planBuiltinReset` (`lib/characters/builtin-reset.ts`) and the import runs with `preserveIds`. An existing built-in keeps its id; one that did not exist takes the seed's id, or a new one if another row holds it; every memory gets a new id, so the importer's collision check cannot refuse the reset
- A re-import that fails now returns a 500 instead of `success: true`
- Characters reset before this fix keep the new ids they were given; the old ids are not recovered

#### Change: Lorian and Riya rewritten

- The built-in characters' seed bundle (`first-startup/imports/lorian-and-riya.qtap`) is rewritten from new character seeds. Names, titles, character ids and system-prompt ids are unchanged. Both are now written as ordinary people in no particular setting: Lorian (Lounès Haddad) a teacher of literature and Latin from Béjaïa, Riya (Riya Selvam) a mechanical engineer from Chennai and Delhi
- The bundle is in the current character shape. The old one carried `physicalDescriptions` (plural) and `clothingRecords`, which the importer no longer reads, so a new instance's Lorian and Riya had no physical description. Each now has `manifesto`, `identity`, a singular `physicalDescription` with all five prompts, a named scenario, an alias for the full name, eight wardrobe items with image prompts (one a `hair` item) and twelve memories (24 in all, replacing 42)
- `manifesto` and `personality` are in second person, `identity` and `description` in third. `firstMessage` stays empty so the greeting is composed for whatever scene the chat opens in; the seed's opening is an example dialogue instead
- Each system prompt tells the character to use the help tools for questions about Quilltap and not to guess. Help Tools stay on by default for both
- Existing instances are not changed (seeding skips characters that exist). Reset Built-in Characters brings in the new versions
- Help: `character-management.md`

#### Feature: export a character from Summon From Lore

- The AI import wizard (Aurora's Summon From Lore, and the Salon's Summon from Lore in Add Character) could only import its result. The review step now has Export as .qtap beside Import Character, and again on the success screen
- The wizard's result is already a complete `QuilltapExport`; `exportCharacter` (`useAIImport`) downloads it as single-JSON `.qtap` through `triggerDownload`, named from the character (`qtapFilenameStem`). The importer reads that shape as it does NDJSON, so the file imports anywhere. No server change
- Help: `ai-character-import.md`, `chat-participants.md`

#### Feature: export a theme or its draft from the Atelier

- The Atelier had no way to get a draft out as a file; the only route was to install it and export the installed copy from Appearance
- New `GET /api/v1/theme-drafts/[id]?action=export&form=theme|draft` (`exportDraft`, `lib/themes/drafts/service.ts`). Neither form installs anything or bumps the draft's version
- `form=theme`: the installable build, unused fonts and images left out, images as WebP, TTF/OTF fonts as WOFF2, named `<id>-<version>.qtap-theme`. Install and this export share one build step (`writeBuiltDraft`, split out of `installDraft`)
- `form=draft` (default): every draft file as stored, named `<id>-<version>-draft.qtap-theme`; importing it gives back the same draft
- Refused with `422 { errors }` (`DraftNotExportableError`) while the draft has validation errors or a file will not convert; the packed archive is also checked with `validateThemeBundle`
- Editor: Export theme and Export draft buttons beside Install, disabled while the draft has errors; downloads through `triggerDownload`, so the Electron shell gets its save dialog
- Help: `theme-editor.md` (new "Exporting" section), `making-a-theme.md`. Also `API.md`

#### Feature: home page rebuilt as bands

- The home page was three equal columns clipped to the viewport: Projects sat half empty, chat titles were cut at about 20 characters, and eight of the character cards fit. It is now a header line and three bands, each as tall as its content; the page scrolls
- Header: the greeting and the quick actions share one line. "Continue Last" is gone
- First band: a resume card for the newest chat (story background at size, full title, cast, project, a line from the context summary, one Resume button) beside the six chats before it, in rows wide enough for a two-line title. `ChatsBand` applies quick-hide once, so the resume card is the newest chat still on show; the old button opened the newest chat even when quick-hide was hiding it. One chat takes the whole row; none shows an invitation
- Second band, "The Company": portraits two rows deep (three on a phone-width pane), favourites starred, the last place a link to everyone else. `CharactersSection` reads the grid's resolved columns instead of estimating card sizes, and no longer depends on the band's height. Clicking a portrait opens the New Chat dialog; hover or keyboard focus opens a card with the title, model badge, a link to the character's latest chat and a link to their page. The card closes on Escape, opens above every row but the last so it never covers a portrait, and is not opened by focus that did not come from the keyboard
- Third band: projects as tiles in an auto-fill grid. With no projects the band is not rendered
- The bands answer to the pane's width through a container query on `qt-homepage-grid`, not the window's, so a split workspace stacks them correctly. The full-width overrides for the old grid are removed
- Home payload (`lib/services/home-data.service.ts`, `GET /api/v1/system/home`): chats gain `project` and `summaryExcerpt` (`lib/chat/summary-excerpt.ts`: first content line of the context summary, Markdown stripped, 240 characters); characters gain `latestChat` with the tags and Concierge state quick-hide asks about; `characterTotal` added; the character cap is 48 (was 24); `lastChatId` removed
- Home rows no longer carry `hover:qt-bg-muted/50`, a class that never existed; hover is on `qt-homepage-row` in CSS
- Theme hooks: new `qt-homepage-header`, `qt-homepage-resume-picture`, `qt-homepage-resume-title`, `qt-character-card-popover`, and the `resume` value of `data-section`, each with a specimen. `qt-character-card` is now an unbordered portrait tile. No hook was removed, so the catalogue version stays 2. Regenerated the hooks doc, the styled-by table and the CLI theme engine
- Help: `homepage.md` rewritten (it described buttons that no longer existed), `quick-hide.md`. Also `API.md`

#### Feature: Emphasis is its own roleplay style

- Roleplay text had no italics that meant only emphasis. Novel set narration in italics, so its `*emphasis*` had to be bold + italic; Standard told models to use bold for stress
- New style class `qt-roleplay-emphasis` (theme hook, specimen, tokens `--qt-rp-emphasis-style` = `italic` and `--qt-rp-emphasis-style-in-italic` = `normal`). Markdown `<em>` in a message is styled by the same rule. Emphasis sets no colour; it takes the ink of the voice around it
- Inside an italic voice, emphasis turns upright. A voice declares its slant in `--qt-rp-voice-style`; the italic flourish (`qt-rp-italic`) is matched by class, and voices slanted by a theme variable (narration, inner monologue) by a container style query. A browser without style queries leaves emphasis there in the voice's slant
- New style class `qt-roleplay-quiet` (theme hook, specimen, token `--qt-rp-quiet-color` = 82% of the inherited colour): a chipless voice in softer ink
- The tokenizer (`lib/chat/roleplay-rendering.ts`) nests an emphasis span inside the unmarked text it sits in instead of emitting it as a sibling, so it inherits that voice's ink and slant; runs of unmarked text and emphasis become one span. The server's `stripUnmarkedSpans` now pairs tags, since an unmarked span can hold a nested span
- Novel: narration is `qt-roleplay-quiet` (upright), emphasis is `qt-roleplay-emphasis` (italic). Was italic narration and bold + italic emphasis
- Standard: new Emphasis delimiter `_word_`; the prompt asks for underscores for stress and keeps `**bold**` for force. Quilltap RP: new Emphasis delimiter `*word*`, so emphasis inside `[brackets]` and `{braces}` is styled too. Both get an Emph toolbar button
- A `_` wrap delimiter now follows Markdown's rule (`UNDERSCORE_WRAP_REGEX`, `lib/chat/annotations.ts`): no word character before the opening mark or after the closing one, so `snake_case_name` is left alone. Applies to templates saved from now on
- Built-in templates update on the next start. Copies of Novel made earlier keep the old styling
- Template editor: Emphasis and Quiet added to the style list
- Regenerated theme variables, token and hook docs, the tokens schema, the styled-by table, the CLI theme engine and snapshot fixtures
- Help: `roleplay-templates.md`, `roleplay-templates-settings.md`

#### Fix: selected text and Novel composer colours were too faint

- The default theme's `--qt-selection-bg` was 18% alpha, barely distinguishable from unselected text; it is now `hsl(225 65% 50% / 0.40)`. The six bundled themes' selection tints were raised to 42%
- Prose-mode composer preview: narration was a mix of foreground and `--color-primary`, which is the foreground itself in Earl Grey and nearly so in the light modes of Art Deco, Great Estate and Old School, so narration and dialogue looked the same. `--qt-composer-narration-fg` is now 40% foreground + 60% `--color-info`, and `--qt-composer-narration-bg` a 12% `--color-info` tint (was 7% primary). Narration now differs from dialogue by ΔE 25+ in every bundled theme and mode, at 6.6:1 or better against the input
- A selected `((aside))` in the composer vanished in light themes: `::selection` always sets the text colour over a custom highlight, so the selection's dark ink sat on the aside's dark out-of-character background. `PunctuationLintPlugin` now lifts the `qt-composer-ooc` paint from whatever the selection covers (`subtractRange`, re-run on `selectionchange` without re-linting), so a selected aside reads as ordinary selected text and gets its colours back when the selection moves
- Theme snapshot fixtures and the theme tokens schema regenerated

#### Feature: Brahma reads a conversation's live state

- `@Brahma` answered "what does Riya have equipped right now?" from her `Inventory/` object file, whose `equippedByDefault` is only an arrival default, and said nothing was equipped while the chat's equipped set still held it. It also had no way to know which conversation "now" meant
- New research-kit record tool `lookup_chat_state` (`lib/research/chat-state.ts`, definition `lib/tools/lookup-chat-state-tool.ts`, effect `read`, operator surface only): every seat, present first; what each carries (`loadEquippedSet`) and wears (`describeEquippedOutfitTitleOnly`) in that chat; the scene tracker's location and action, labelled as told; the Concierge posture. With no `conversation` argument it reads the chat the call came from; the executor now passes `chatId` to research-kit handlers
- The inline Brahma's question is prefixed with an asked-from note (`askedFromNote`, `lib/services/brahma-console/one-shot.service.ts`): the chat's title and id only, never its transcript. Salon and autonomous chats only
- Brahma's SQL prompt lists the tool and says carried and worn objects are `chats.equippedInventory` / `chats.equippedOutfit`, not an object file's `equippedByDefault`
- Help: `brahma-console.md`, `carina.md`. Also `research-kit.md`

#### Fix: the scene state told characters their narrated deeds were done

- The scene tracker reads prose only (tool calls stripped), so it could not tell a deed done from a deed described, and `## Current State` handed its answer back to every character as present truth. A character who narrated putting an object away without calling `inventory_unequip` was told by her own scene state that she had, next to a "Carried and equipped" record saying she still held it, and kept narrating instead of calling the tool
- Both tracker prompts (`lib/memory/cheap-llm-tasks/image-scene-tasks.ts`) now take a shared `SCENE_ACTION_RULE`: `action` is a telling attributed to whoever told it ("<name> says she has put the lamp away"), never accomplished fact; the update prompt rewrites a carried-forward action phrased as fact. Examples use a `<name>` placeholder (bug 161)
- `formatCurrentSceneState` (`lib/chat/context/scene-state.ts`) heads each section `#### Action (as told)` and adds `SCENE_ACTION_NOTE` to the header list (actions are a telling; carried and worn objects are the records), which also frames actions stored before this change
- Help: `scene-state-tracker.md`

#### Dependencies: npm update across root, packages and plugins

- Ran `npm update -S` in the root project, every package and every plugin. Notable bumps: `openai` 7.62, `@anthropic-ai/sdk` 1.12 (anthropic plugin), `@openrouter/sdk` 1.5.128, `@tanstack/react-query` / `react-query-devtools` / `eslint-plugin-query` 5.108.2, `@tanstack/react-virtual` 3.14.27, `autoprefixer` 10.7.0, `@napi-rs/canvas` 1.2.0 (CLI)
- plugin-utils and the plugins now require `@quilltap/plugin-types` ^2.13.0; the plugins require `@quilltap/plugin-utils` ^2.7.7
- plugin-utils 2.7.8, installed at the root; patch bumps to all 15 plugins (`package.json` and `manifest.json`), rebuilt

#### Dependencies: root installs `@quilltap/plugin-utils` 2.7.7

- Root `package.json` floor raised to `^2.7.7` and the lockfile updated from 2.7.6 to the published 2.7.7. `packages/plugin-utils/CHANGELOG.md` now has entries for 2.7.2 through 2.7.7 (all dependency-only releases)

#### Fix: Brahma's SQL prompt described every cold memory as a consolidated member

- The `memories.tier` note in `lib/brahma-console/brahma-sql-prompt.ts` now says a cold row is either superseded (`supersededById` names the digest or the newer contradicting row) or, with `supersededById` NULL, demoted past the memory cap. Brahma's tier counts no longer count cap-demoted rows as consolidated ones

#### Feature: characters may read and edit their own memories

- New tools `read_memory` (effect `read`) and `edit_memory` (effect `write`), gated by a new per-character flag `canEditMemories` (migration `add-character-memory-edit-flag-v1`, NULL = off). Independent of `systemTransparency`. Offered on Salon turns only; the other tool surfaces never pass the flag
- `read_memory` takes an id and returns `{ memory, context }`: `memory` is exactly the object `edit_memory` takes (`id`, `content`, `summary`, `keywords`, `importance`, `about_character_id`, `related_memory_ids`), `context` the read-only facts (kind, source, archived, keystone, dates, reinforcement count, subject name, source conversation)
- `edit_memory` takes the whole object, every field required, and writes only the fields that changed through `updateMemory`. Scoped to the calling character's own memories; a keystone is refused; an unknown `about_character_id` is refused. From the job child (autonomous rooms) the write goes to the parent over a new `editMemory` host-RPC (`requestMemoryEdit` / `editMemoryOnHost`, `lib/memory/admission/update-memory.ts`)
- Handlers in `lib/tools/handlers/memory-edit-handler.ts`. Native and simple-json tool modes; text-block mode does not offer them
- Aurora: Abilities → Tools & talents → **Edits their own memories**. Tool settings group "The Commonplace Book". Salon tool cards "Read Memory" / "Edit Memory". Almanack counts characters with the permission
- Help: `character-editing.md`. Also `DDL.md`, `qtap-export.schema.json`

#### Fix: `search` sent every hit to the model twice

- The tool message for `search` was the whole result object as JSON: the rendered `formattedText` plus the raw `results` array, so each memory's content, summary and dates went out twice, with UUIDs and scores the text already summarised. `processToolCalls` (`lib/services/chat-message/tool-execution.service.ts`) now hands the model `formattedText` alone; the live tool card still receives the full object
- Memory hits in the rendered text now carry a `Memory ID:` line, so the id survives the change
- Help: `episodic-memory.md`

#### Docs: 4.14.0 release notes

- Added `docs/releases/4.14.0.md`
- The release notes, `help/navigation.md` and the shell contract's status name quilltap-shell 4.2.7 as the shell that builds its menu bar from the navigation listing; 4.2.7 is now the recommended shell
- The release notes now cover characters reading and editing their own memories, the `search` double-send fix and Brahma's cold-memory note
- The release notes now cover the rebuilt home page, the Emphasis and Quiet roleplay styles, the selection and Novel composer contrast fix, `lookup_chat_state`, the scene-state "as told" fix and the latest dependency versions; the hook count is corrected to 232 and the roleplay spans to six
- The release notes now cover exporting a theme or its draft from the Atelier, exporting a character from Summon From Lore, the rewritten Lorian and Riya, and Reset Built-in Characters keeping their ids; the drafts-and-exports lines in the Atelier section and Upgrading now point at the Atelier's export

#### Fix: Claude through OpenRouter (or any gateway) failed every multi-character turn

- The `[Name]` prefill default was off for the ANTHROPIC provider only. A profile reaching Claude through another provider — the setup wizard's OpenRouter `anthropic/claude-sonnet-5` profile, NanoGPT, an OpenAI-compatible proxy — was created with it on, and Anthropic 4.6+ rejected every multi-character turn ("This model does not support assistant message prefill"). A chat with a user character is multi-character, so the opening greeting failed silently and every reply failed
- New `refusesAssistantPrefill` / `isClaudeModelName` (`lib/llm/multi-character-prefill.ts`): the default is now off for Anthropic and for any model id naming Claude. `defaultMultiCharacterPrefill` and `profileUsesNamePrefill` take the model name; the create route, the profile form and the profile editor pass it, and the editor's warning follows the model
- Migration `retire-prefill-on-gateway-claude-profiles-v1` sets the stored `multiCharacterPrefill = 1` to 0 on non-Anthropic profiles whose model names Claude
- Help: `connection-profiles.md`, `system-backup-restore.md`

#### Fix: a new instance's second boot ran old migrations against current data

- On a fresh database the migrations run before the app creates its tables and seeds its rows, so every historical data pass skipped with "nothing to do" and, writing no ledger row, stayed armed. The next boot ran up to 18 of them against rows written by current code: `migrate-character-photos-to-vault-v1` read the seeded avatars' vault link ids as missing `files` ids, nulled Lorian's and Riya's `defaultImageId` and garbage-collected the gallery's `files` rows (it was set off by the wardrobe portrait preview, which writes a character-tagged `files` row); `align-about-character-id-v1`/`v2` re-attributed seeded memories (a character's memories about another character flipped to be about themselves); obsolete columns were re-added to `characters` and `chat_settings`
- The migration runner now baselines a skipped migration — writes it to the ledger as settled without running it — when the database was created this boot, or when the migration was introduced before the release that created the database (from the `sqlite-initial-schema-v1` ledger row; pre-release tags ignored). Existing instances settle their dormant pre-birth migrations on the next boot. Logic in `migrations/lib/baseline.ts`
- New `Migration.skipMeansNotYet` for a migration whose `shouldRun` is waiting on a later startup task rather than out of work; it is never baselined. Set on `drop-wardrobe-items-table-v1`
- Not repaired: data an instance already lost this way (avatar pointers, `files` rows, memory attribution) stays as it is

#### Refactor: shared file-op failure response, shared repository bases, schema-read theme action bodies, dead code

- New `fileOpFailure` (`lib/api/file-op-failure.ts`) is the HTTP answer for a failed document-store file operation. The mount-point action route, the per-file route and blob upload each spelled the `{ error, code }` mapping in their own `catch` (twelve copies, two local wrappers). Move, copy, link, write and delete file now also map a `DatabaseStoreError` to its status instead of a 500
- `POST /api/v1/themes`: `install-from-url`, `add-source`, `remove-source` and `install-registry` read their body against a Zod schema through one `readBody`. Error messages are unchanged; a body that is not an object (`null`, an array) is a 400 instead of a 500
- `POST /api/v1/themes?action=install` keeps only the last path segment of the uploaded filename for its temporary file
- The plugin-routes `OPTIONS` answer no longer sends `Access-Control-Allow-Methods` (`Allow` is unchanged)
- Tag editor suggestions read the shared tag list query (`queryKeys.tags.list()`) instead of a private fetch, and creating a tag invalidates it for the Tags settings card and tag styles
- Six hand-built secondary buttons (Aurora dialogs, project header, delete-project dialog) use `qt-button-secondary`; the outfit quick-pick and the Brahma model picker use `qt-shadow-md` / `qt-shadow-lg`
- New `DefaultableProfileRepository` (`lib/database/repositories/defaultable-profile.repository.ts`) holds the find-by-name, find-default, create, update, delete and unset-defaults bodies that `ImageProfilesRepository` and `EmbeddingProfilesRepository` each carried a copy of. The one difference is kept as an option: embedding-profile finders return null on a failed read, image-profile finders rethrow
- New `OwnerDocMountLinksRepository` (`owner-doc-mount-links.repository.ts`) holds the link, unlink and finder bodies shared by the project and group store-link repositories. The group repository keeps its own `deleteByGroupId` and `deleteByMountPointId`
- Repository `update` overrides (users, tags, files) no longer strip `id` / `createdAt` before `_update`, which already keeps the stored values. `backup-service.ts` uses the restore archive's `cleanupDir` instead of its own copy
- Removed unused code: `lib/errors.ts`, `hooks/useEscapeKey.ts`, `components/ui/ChevronIcon.tsx`, `TemplateDisplay`, `buildInterspersedToolLayout`, `hasMixedLineEndings`, `ownDarkValue`, `remapEntities`, `personasWithCards`, `poolMountIds`, `isSafeAtlasFolderPath`, `isSafeInventoryFolderPath`, `listAtlasEntryImages`, `listInventoryItemImages`, `EMPTY_CONSOLE_CONTEXT`, `KIT_REPLACED_DOC_TOOLS`, `REFUSED_THEME_HELP_URL`, the deprecated `cleanupOldJobs`, and the repository methods `updatePath` (blobs), `getTotalTokenUsageForChatSince`, `countByMessageId`, `updateAccessTime`, `countBySourceMessageId`, `getGeneralSettings` and `findRowsForWearer`

#### Refactor: release checklist 3 (best-practices pass)

- New `streamAgentRun` (`lib/api/agent-run-stream.ts`) is the SSE response for the Scenario Builder, wardrobe design and Atlas lore routes, which each carried their own copy of the abort-safe controller, fallback error frame and headers
- New `researchOnlyTextBlockToolOptions` (`lib/services/chat-message/text-block-tool-options.ts`) replaces the all-off text-block tool options literal copied into the Brahma orchestrator and one-shot, the Calliope persona, the Scenario Builder, Atlas lore and wardrobe design services
- New `AgentRunProgress` and `pickToolProfileId` (`components/agent-stream/`) replace the running panel and the default-profile fallback repeated in the Scenario Builder dialog, Import from Instructions and the Atlas lore wizard
- Theme editor: a stale-revision save and a stale-revision operation recover through one `reloadAfterConflict`; the saver's conflict path now also refreshes the draft list
- Theme editor file sizes use the shared `formatBytes`: sizes under 1 KB read "812 B" instead of "812 bytes"
- Removed duplicates: `hashBuffer` (use `sha256OfBuffer`), a second `isInsideKeyframes`, three `dateOf` copies in `lib/research/`, and a private `CONVERSATION_CHAT_TYPES` in the Brahma lookup handler. Removed unused `hooksForSurface`

#### Tests: dynamic-backgrounds layout test runs in about 1 s

- `layout.test.ts` took about 112 s: `checkPlan` made one `expect` per occupancy-grid cell (2,304 per plan, 2,400 plans, about 5.5 million matcher calls). It now collects violations in plain JS and asserts the list is empty once per plan. Same invariants and seeds; failures still list the offending cells, tiles and bands

#### Accessibility: release checklist 13 (UI and WCAG pass)

- Focus ring restored on buttons that also carry `qt-shadow-sm` / `-md` / `-lg` (e.g. the delete buttons on character and group cards): the shadow utility replaced the `ring-*` box-shadow. While `:focus-visible`, the shadow utilities now use Tailwind's ring composite
- Button, tab and chat-control focus rings use `outline-hidden` instead of `outline-none` (a transparent outline that shows under `forced-colors: active`) and `ring-offset-background` instead of the default white offset, which drew a white band around the ring in dark themes
- A `<label>` wrapping an `sr-only` radio or checkbox shows a focus outline when the input has keyboard focus (connection-profile picker and similar option cards)
- The Import from Image drop zone and the SillyTavern chat-import drop zone are keyboard operable (`role="button"`, `tabIndex`, `activateOnKey`, accessible name)
- Connection-test results in the profile modal and import errors are announced (`role="status"` / `role="alert"`); theme-editor "does not fit" messages are `role="status"`; a theme file over the per-file size limit is marked with an icon and screen-reader text, not colour alone
- Form-field edges reach 3:1 against the page and card backgrounds in the default theme and all six bundled themes (`--theme-input` raised in each mode; Earl Grey's `--qt-input-border` was `transparent`, Rains' `--qt-input-border` was a 12% white mix in dark mode). `check-theme-contrast` now checks `--qt-input-border` on `--theme-background` and `--theme-card`. `.qt-bg-input` (Document Mode's source view) now uses `--qt-input-bg` instead of the input border colour. Bundled theme versions bumped: Art Deco, Earl Grey, Great Estate, Old School and Rains to 2.0.1, Madman's Box to 2.0.2
- Idle header queue badges no longer fade the whole badge: the background is tinted at `--qt-queue-badge-idle-opacity` of the badge colour and the label uses the page foreground. The blip animation flashes the badge's working colours instead of opacity
- In dark mode the workspace photo backdrop defaults to 0.35 opacity (was 0.4), and the Home subtitle uses the foreground colour instead of the secondary one, since both sit directly on the photo
- Four more file drop zones are keyboard operable: AI Import source files, the `.qtap` import step, backup restore, and the AI Wizard's image and document uploads (the hidden inputs are now `sr-only`, and a label following a focused `sr-only` input shows a focus outline)
- Calliope's message list is a `role="log"` region instead of `aria-live` on the whole transcript; the workspace tab close cross has a `title`
- New `qt-icon-inline-note` utility for the small warning/check icons in the theme editor's notes (`TokenRow`, `PrimitivesPanel`, `FilesPanel`). The old Tailwind `inline` class set `display: inline`, which made the mask-drawn icons render at zero size

#### CLI: theme bundle paths complete in the shell

- `quilltap themes install` and `themes validate` now complete file and directory paths in bash, zsh and fish; before, only flags were offered after those verbs. Tests in `completion-behavior.test.js`

#### API: every DELETE refuses an unknown action

- 43 v1 `DELETE` handlers ran their delete when called with an `?action=` they do not answer. They now go through the action dispatcher (`withActionDispatch({}, handler)`, or `dispatchAction` for the two catch-all `[...path]` routes), so an unknown action is a 400. Covers the inline route handlers, `characters/[id]` and `files/[id]` (`handlers/delete.ts` callers), and the scenario, inventory, wardrobe and owner mount-link route factories
- New guard test `__tests__/unit/lib/api/delete-action-dispatch.test.ts` walks every v1 route that exports a `DELETE` (inline, through `./handlers`, or from a factory) and fails when it is not dispatched
- Test request mocks for these routes now carry `nextUrl`, which the dispatcher reads

#### Backup/restore: tests for 4.14 data-model additions

- `restore-field-fidelity.test.ts` now runs a Calliope chat's `chatType` / `themeDraftId` and a generated file's `generationModeration` through `restore()`. `themeDraftId` was only tested at the remap step, and `generationModeration` had no restore test

#### Theming: staff avatars and Atelier inline links follow the theme

- The Brahma, Aurora and Host portraits in the Atlas lore wizard, Import from Instructions and the Scenario Builder now use `qt-avatar`, so a theme's avatar radius, border and background apply
- New `qt-inline-link` utility (`_interactive.css`) for links and action buttons inside a sentence: keeps the surrounding text colour, always underlined. Applied to the seven bare `underline` links in the theme editor (`DraftEditor`, `TokenRow`, `FilesPanel`, `StylesReference`, `StylesSection`)

#### CI: full test suite only on main and bugfix

- The CI Test job now runs only on pushes to `main` and `bugfix`. Pull requests and pushes to other branches run lint and build only; the CI Summary treats a skipped Test job as passing
- CI now also triggers on pushes and pull requests for `bugfix`

#### Release prep: leftover debug logging pruned

- Removed a `console.debug` in the left-sidebar nav rail that fired whenever a disabled item was activated. All other logging added since 4.13.0 was reviewed and kept

#### Tests: release checklist 2 (coverage and regression tests)

- Regression tests for four fixes that had none: the home-tab dynamic background marker and the hidden-tab exclusion in the page-background rule (`page-background-precedence.test.ts`, `home-view-dynamic-background.test.tsx`), the Madman's Box home photograph guard, the sticky Markdown editor toolbar and the `cqh`-sized Atelier panels (`scroll-surface-layout.test.ts`). Each fails with its fix reverted
- New coverage for modules added in 4.14: the `add-dynamic-backgrounds-settings-field-v1` and `add-file-generation-moderation-column-v1` migrations, `generated-image-kind`, theme `bundle-paths`, draft `api-errors`, engine `css-text`, snapshot `var-substitute`, the research-kit handler maps, the Calliope API routes and `useProposalImport`
#### Dev tooling: "since the last release" ranges and branch rules for agents

- New `scripts/last-release-tag.sh` prints the base for "since the last release" ranges: the newest `rel/X.Y.Z` anchor on main-line branches, or the commit where `X.Y.Z` merged into bugfix. It unshallows and fetches tags in cloud checkouts; `--name` prints the version
- The release checklists used `git describe --match '[0-9]*.[0-9]*.[0-9]*'`, which also matches dev tags, so every audit covered only the commits since the last dev build. They now call the script
- `tag-for-release` no longer claims `git log X.Y.Z..main` lists the work since a release; the release commit is a squash, so that range lists the whole history. Ranges use the `rel/` anchor
- CLAUDE.md gains "Commits and branches" (no commit on `main` without `/commit`; other branches, worktrees and cloud sessions commit to their own branch) and "The last release". The checklists' "Do not commit" now points to it; `tag-for-release` and `remove-old-dev-tags` refuse to run outside the human's local checkout
- `/commit` picks the CHANGELOG section from the `package.json` version instead of the branch, and says which sources trigger a version bump
- `bugfix` is protected like `main`. Cloud sessions push their branch and open a PR without being asked, choose their own test scope (CI runs the full suite), and skip the pre-commit hook. Version bumps happen only on `main` and `bugfix`; other branches skip `update_version.sh` so parallel branches don't conflict on version files. A `packages/` change that needs `npm publish` pushes its branch and pauses for the human to publish from it

#### Document core: disk bytes read through the doc-edit backend

- `readDocumentBytes` (`lib/documents/core/read.ts`) no longer calls `fs` directly for a filesystem store. It uses the new `readResolvedFileBytes` in `lib/doc-edit/path-resolver.ts`, next to `statResolvedFile` / `moveResolvedFile` / `deleteResolvedFile`. The core chokepoint test now fails if anything under `lib/documents/core/` imports `fs`

#### Atlas: listings ignore a leading "The"

- The Atlas browser now sorts entries the way scenario lists do: case-insensitive, with a leading "The" ignored ("The Covenant" sorts under C). The rule moved from `lib/scenarios/sort.ts` into `lib/utils/title-sort.ts` (`titleSortKey`, `compareTitles`); `scenarioSortKey` is now an alias for it

#### API: removed the 4.13 deprecated paths; unknown actions refused on more verbs

- Removed the old route paths that answered for one release after 4.13 moved their actions to `?action=`: `wardrobe/analyze-image`, `wardrobe/preview-avatar`, `wardrobe/transfers`, `atlas/transfers`, `inventory/transfers`, `groups/scenarios`, `system/browse-directory`, `system/plugins/initialize` and `system/plugins/upgrades`. Use the `?action=` forms on the parent routes (listed in `docs/developer/API.md`)
- Removed the body-discriminator aliases `POST /api/v1/chats/[id]?action=turn` and `POST /api/v1/system/tools?action=tasks-queue`; both are now unknown actions (400). Use `turn-nudge|turn-queue|turn-dequeue|turn-query|turn-skip-user` and `tasks-queue-start|tasks-queue-stop`
- Removed `lib/api/deprecated-path.ts` and the `'from-body'` mode of the wardrobe, atlas and inventory transfer handlers
- `DELETE` on `calliope/[id]`, `connection-profiles/[id]` and `themes/[themeId]`, and `GET`/`POST` on `calliope`, `calliope/[id]` and `calliope/[id]/messages`, now go through `dispatchAction`, so an unknown `?action=` is a 400 instead of running the default verb
- `connection-profiles/[id]`, `chats/[id]` DELETE and `system/navigation` answer through the `@/lib/api/responses` helpers instead of `NextResponse.json`

#### Atlas lore wizard: quoted phrases inside a search query display correctly

- Brahma's activity lines (`describeBrahmaActivity`) no longer break the outer quotes when a query contains its own quoted phrase. `"Zbinden Trust" Osage Duchy` now shows as “‘Zbinden Trust’ Osage Duchy” instead of losing its leading quote and leaving an unbalanced one

#### Connection profiles: Auto-Configure reads provider catalogs before guessing

- Auto-Configure now looks up known facts before asking an LLM, strongest source first: the provider plugin's live model catalog (read with the profile's own key and base URL), the plugin's static model table, then OpenRouter's public catalog for upstream limits. Facts are never overruled by the LLM estimate. New module: `lib/llm/model-catalog.ts` (`lookupModelFacts`, cached per provider / base URL / key for an hour)
- New optional plugin hook `getModelCatalog(apiKey, baseUrl)` in `@quilltap/plugin-types` 2.13.0, implemented by the OpenRouter, NanoGPT, Google and Ollama plugins. Absent fields mean unknown
- The result now reports `supportsTools`, `supportsImages`, a `pseudoToolMode` recommendation and a source for every field (`fieldSources`). Tool and image support are taken only from a source that describes the profile's own route; OpenRouter's public data counts for tools only on OpenRouter profiles
- Tool format is moved to Simple JSON only when a catalog says the route lacks native tool calling, and only from `auto` or `native`; a hand-picked mode is kept. `supportsImageUpload` is written only when a catalog states it. Shared by both routes through `profileUpdateFromAutoConfigure`
- Model class is derived from the final limits (`deriveModelClass`) instead of chosen by the LLM. Max output is capped at the context window
- OpenRouter public lookups for Auto-Configure (`findOpenRouterPublicModel`) never match by substring; after an exact id they compare normalised bare names (`normalizeModelKey`: `.`/`_`/`:` read as `-`, trailing date stamp dropped), so `claude-sonnet-4-6` finds `anthropic/claude-sonnet-4.6` and not `claude-sonnet-4`
- Web search is now optional. The specs search runs only when a limit is still unknown, and searches by the upstream model name (`google gemini-2.5-pro`) instead of the router's name
- If the catalogs supply both limits, a missing default profile or a failed LLM no longer fails the run; sampling falls back to defaults
- `?action=auto-configure` takes `baseUrl` and `apiKeyId` (strict Zod body). The profile form lists each value with its source

#### Settings: Courier profiles get their own card under By provider

- Courier connection profiles (`transport: 'courier'`) are now listed under their own **The Courier** card in Settings → Connections → Providers → By provider, after the API providers. Before, they were grouped by their informational `provider` field, so older ones (`OPENAI`) appeared in the OpenAI card
- `groupByProvider` (`components/settings/cards/provider-groups.ts`) sends Courier profiles to `COURIER_PROVIDER_GROUP`. The card shows no key count, its Add menu offers only a connection profile, and that opens `ProfileModal` with the Courier transport selected

#### Context summary: one fold per chat at a time (doubled story backgrounds)

- Fixed group chats getting two story backgrounds back to back, so the first was replaced before anyone saw it. A summary fold takes about 30 seconds and only advances `lastSummaryTurn` when it finishes. In a multi-character chat the next character's reply read the same anchor, passed the gate again and started a second fold over the same turns. Each fold retitled the chat, and each retitle queued a story background. The story-background dedupe absorbs only a pending job, and the first had already started. On the reference instance this happened for 18 of 34 fold checkpoints in a week
- `generateContextSummary` (`lib/chat/context-summary.ts`) is now single-flight per chat within a process: a call made while a fold is running joins it and gets its result. `checkAndGenerateSummaryIfNeeded` skips the gate while a fold is in flight, and the next reply's check sees the advanced anchor. `isContextSummaryFoldInFlight` is exported for this

#### Dependencies: npm audit cleared with overrides; install-script approvals by name

- `npm audit` now reports 0 vulnerabilities (was 22: 18 moderate, 4 low) without major upgrades. The `glob` override goes from `^12.0.0` (vulnerable) to `^14.0.6`; only Jest uses it. A nested override sets `test-exclude`'s `minimatch` to `^11.0.5`, leaving ESLint plugins on minimatch 3. `"katex": "$katex"` makes `rehype-katex` and `remark-math` use the root KaTeX 0.19.1 instead of 0.16.47
- `allowScripts` entries are now by package name instead of pinned versions, so dependency updates no longer re-raise install-script warnings. Approved: `esbuild`, `fsevents`, `node-pty`, `@parcel/watcher`. Denied: `better-sqlite3-multiple-ciphers`, `@openrouter/sdk` (its postinstall only prints a type check notice). Dropped `unrs-resolver`, which has no install script

#### Dependencies: npm update across root, packages and plugins

- Ran `npm update -S` in the root project, every package and every plugin. Notable bumps: `better-sqlite3-multiple-ciphers` 13.2.0 (root and CLI), `openai` 7.60, `@anthropic-ai/sdk` 1.10, `@openrouter/sdk` 1.5.120, `@tanstack/react-query` / `react-query-devtools` / `eslint-plugin-query` 5.108.1, `@testing-library/user-event` 14.6.13
- The root, plugin-utils and all plugins now require `@quilltap/plugin-types` ^2.12.0
- plugin-utils 2.7.7; patch bumps to all 15 plugins (`package.json` and `manifest.json`), rebuilt. The curl plugin's dependencies did not change, but its bundle picks up the root `openai`, so it was bumped too

#### Stale-chat asset collapse: no longer deletes a character's default avatar

- Fixed the stale-chat asset sweep (`lib/background-jobs/maintenance/collapse-stale-chat-assets.ts`) deleting a character's default avatar when that avatar had first been generated in a chat that later went stale. The default is stored as a vault link id, so `findByDefaultImageId(files.id)` missed it. The album/vault check matched on `files.sha256`, which disagrees with the vault's own hash for about a fifth of generated images, so it missed too. Deleting a `mount-blob:` file removes every link to its blob, `photos/` included
- The sweep now resolves the links a delete would take (storageKey → blob → links) and skips the file if any is a `photos/` link, a link id in the chat's keep-set, or a link id held as a character default or avatar override. A failed lookup leaves the rest of the chat for the next sweep. Skips are logged at debug with a reason
- Fixed generated images recording the wrong `files.sha256`. `createGeneratedFileRow` took the hash as a separate input, and the wardrobe-avatar job, the story-background job, the wardrobe preview and the image tool passed the hash of the provider's (or the handler's converted) bytes, while `size` and `mimeType` came from the bridge. When the bridge re-encoded, the row hashed bytes that exist nowhere, so sha256 joins to the vault copy found nothing (546 of 3,831 mount-blob images on the reference instance, most since September). The hash is now part of `StoredImageBytes` and the row takes it from there; the separate input is gone
- New migration `realign-file-entry-sha256-v2`: the bug 117 realign pass, run again, rewrites each `mount-blob:` row's `sha256` to its blob's hash where they differ. `realign-file-entry-sha256.ts` is now a v1/v2 factory

#### Navigation menus: a grouped rail and the shell's menu listing

- The left rail went from 19 icon-only buttons to 10: Home, Characters, four menu buttons (Conversations, Objects, Library, Studio), then Help, Quick-hide, Settings and the profile button. Each menu opens a flyout with an icon and a text label per row. Spec: `docs/developer/features/complete/navigation-menus.md`
- Menu contents: Conversations (Chats, New Chat…, Scenarios, Brahma Console); Objects (Wardrobe, Inventory, The Atlas, Pascal's Workbench); Library (Projects, Files, The Scriptorium, My Photos, Open Document…); Studio (Generate Image, The Atelier, Theme Gallery, Theme…). Generate Image, the Atelier and the Theme Gallery had no rail entry before
- New navigation registry, `lib/navigation/registry.ts`: one table of items, groups, labels, icons and targets. The rail renders it; behaviour is mapped by item id in `components/layout/left-sidebar/activators.ts`. The two hand-written lists in `collapsed-nav.tsx` and `sidebar-footer.tsx` are gone. A grep-test (`__tests__/unit/lib/navigation/single-source.test.ts`) keeps rail files from spelling destination hrefs or `data-nav` values
- Flyouts portal to `<body>`, open on click (not hover), one at a time, and close on Escape, an outside click or a choice, returning focus to their button. `role="menu"` rows with Up/Down/Home/End; Right or Down on a menu button opens it, Left closes. A row that cannot be used (Brahma with no connection profile) stays visible with its reason as text. At phone width a flyout is a bottom sheet. Inside the workspace a choice opens a tab in place
- New `GET /api/v1/system/navigation`: the registry as ids, labels, kinds and hrefs, for the Electron shell to build a native menu bar. Unauthenticated, static. `types/quilltap-bridge.d.ts` declares the optional `window.quilltap.onNavigate(handler)`; the rail registers a handler that runs the same activator as a rail click. The menu bar itself ships in quilltap-shell; its contract (listing, preload and main-process wiring, fallbacks, versions, checklist) is `docs/developer/features/complete/navigation-menus-shell-contract.md`
- Retired the `showNavThemeSelector` theme preference and its Appearance toggle. Theme… is always in the Studio menu. Removed from `ThemePreferenceSchema`, the chat-settings defaults, the profile route's schema and the theme provider. A stored preference or backup carrying the key still parses; the key is dropped
- Theme hooks: `HOOK_CATALOGUE_VERSION` is now 2. `qt-collapsed-nav-button` and `qt-left-sidebar-item` lost the `data-nav` values that moved into flyouts; those items are `qt-left-sidebar-menu-item` rows with the same `data-nav` values. New hooks for the flyout heading, menu, row, row icon/text/label and disabled reason; `qt-left-sidebar-popout` gained `data-nav-menu` and a `qt-left-sidebar-popout-sheet` state. No bundled theme selects on `data-nav`. An installed theme that styles a single rail button by `data-nav` will now find that item in a flyout
- Help: `help/sidebar.md` (which described a sidebar that no longer existed) is replaced by `help/navigation.md`. Help docs now give rail directions as "open **Group** and choose **Item**", and `__tests__/unit/help/navigation-phrases.test.ts` holds each one to the registry. The help-chat prompt asks for the same phrasing. `help/theme-quick-switcher.md` describes Studio → Theme…

#### Research kit: Brahma and the builders research in fewer steps

- Reviews of Brahma Console and builder runs on Friday showed judgment questions taking up to 48 model calls and 344 seconds, two tools that failed on every call, and runs that kept searching after saying they had enough. Spec: `docs/developer/features/complete/research-kit.md`
- Fixed `doc_grep` and `doc_list_files` on the operator surface. Both refused any context without a `projectId` or `mountPool`, so they failed every call from the Console. They now accept `operatorOverride`, and `getAccessibleMountPoints` takes it too. The blob read and write resolvers had the same guard and the same fix. Tests: `lib/doc-edit/__tests__/doc-tools.operator-surface.test.ts`
- New `lib/research/`: `ResearchScope` (`everything` on the operator surface, `pool` for the Scenario Builder, resolved only by `resolveResearchScope`), store arguments by name or owner shorthand (`character:Amy`, `project:…`, `group:…`, `general`) through `resolveOwnerStore`, and one scan per call (`DocMountFileLinksRepository.scanForResearch`)
- New tools, all `read`: `find_documents` (content and/or name across every store in scope, folded like `doc_grep`, one hit per file with "also in N other stores", up to 3 snippets, a URI, and the nearest names on a miss) and `list_documents` (stores in reach, or a store or folder outline; folders over 25 files and picture folders collapse to one line). On the operator surface only: `lookup_conversations`, `lookup_group`, `lookup_project`, `lookup_wardrobe`, `lookup_atlas`
- `buildTools` gains `researchKit: 'off' | 'documents' | 'full'`. With the kit on, `doc_grep` and `doc_list_files` are not offered. `'full'` also adds the lookup tools; `sqlAccess` now adds only `run_sql`. Text-block (non-native) tool prompts and the parser support the new tools. The executor returns kit results as plain text, not JSON
- Kit per surface: Brahma Console and `@Brahma` `full`; New Entry from Lore and Import from Instructions `full` when store search is on; Scenario Builder `documents`. Salon characters, Help chat and Calliope are unchanged
- Changed lookups: `lookup_character` adds groups, projects, wardrobe size and the vault outline, and takes `fields`; `lookup_memories` defaults to 8 hits, clips content to 300 characters unless `full`, and no longer returns importance or relevance; `lookup_messages` takes `conversation` and `group_by: 'conversation'` and reports `totalHits`; `read_messages` caps a line at 1,500 characters unless `full`. Lookup results are cut under a 6,000-character ceiling at a record boundary with a note saying what was left out
- Shared research instructions, `researchDiscipline(variant, kit)` (`lib/research/discipline.ts`): classify the request, a step budget per kind, the first tool per kind, when to stop, and how to treat a miss. Used by the Brahma prompt, New Entry from Lore, Import from Instructions and the Scenario Builder. Their own research lines ("Search more than once", "stop once you can design with confidence") were removed. A grep-test holds this (`lib/research/__tests__/surfaces.test.ts`)
- New agent kinds `inquiry` (Console, `@Brahma`) and `drafting` (the builders), with their own finishing and forced-final text
- Four loop guards for the research kinds (`ResearchLoopGuard`, `lib/services/console-engine/loop-guard.ts`), in both the console engine and `runOneShotToolLoop`. Each appends one user message and none ends the run: a checkpoint after the sixth model call and at 60% of the turn budget; declared sufficiency twice; the same tool missing twice on a near-identical target; the same tool failing twice with the same error. All but the checkpoint fire once per run. Logs record which fired
- `BRAHMA_ACCURACY_RULE` now separates facts from inference: never make up a fact, reasoning from facts is allowed, invent outright only on request. The Writing Assistant rule was aligned. `BRAHMA_SQL_PROMPT` was rewritten around the lookup tools and is shorter
- `run_sql`: a "no such column" error now lists the referenced tables' real columns, and "no such table" lists the database's tables and names the database the table is in, if another. The read-only mount-index connection gets a `qt_documents` TEMP VIEW (store, storeId, path, text, modifiedAt, fileId), made before `query_only` is set; nothing is stored. `getReadonlyQueryClient` takes a `prepare` hook for this
- Briefs: New Entry from Lore and the Scenario Builder get the results of a first search in the user message before the loop starts (`lib/research/brief.ts`). Lore: top 8 documents and top 8 conversations for the subject. Scenario Builder: top 8 documents in the pool for the location. A brief that finds nothing says so
- Help: `help/brahma-console.md` (the new shortcuts, "How the Console researches", a 20–25 turn budget for large instances), one line each in `help/atlas.md`, `help/scenario-builder.md` and `help/wardrobe.md`
- Tests: research loop guards, scope and document tools, `run_sql` hints and the view, the kit's tool slate, tool snapshots and picker entries
- Live evaluation on V4test (DeepSeek v4 flash, GLM-5.3 flash, Sonnet 4.6; results in the spec, §16): Console answers took 4–7 model calls and 6–29 s, and New Entry from Lore and the Scenario Builder 2–5 calls. Fixes from it:
  - Store addresses: models built URIs from the store shorthand (`qtap://character:Tester/…`), which `doc_read_file` cannot read. `lookup_character`, `lookup_group`, `lookup_project` and `list_documents` now print each store's real `qtap://` address (`storeAddress`, `lib/research/outline.ts`)
  - `lookup_messages` said every word must appear, but the index matches the query as a phrase, in order. A multi-word query with no phrase match now falls back to messages holding every word in any order (`matchedAs` in the result). The search bar is unchanged
  - `lookup_group` lists members before the store outline and says when the roster is complete
  - `runOneShotToolLoop` reported "reached my N-turn budget" for any empty final answer. It now says how many turns ran and names the output-token limit when the provider reports a cut-off

#### Web search: "configured" now means it has its API key

- `isWebSearchConfigured()` was true whenever a search provider plugin was registered, with or without an API key. Surfaces that gate on it offered `search_web`, and every call then failed with "No API key configured". It is now `isWebSearchConfigured(userId)` (async) and asks what `executeWebSearchTool` asks: a registered provider must have an active API key when it requires one; with no provider registered, the legacy `SERPER_API_KEY` env var decides. The env var no longer counts when a provider is registered, because the tool never used it in that case
- Affected: the Scenario Builder (real mode and its capabilities read), the wardrobe's Import from instructions, Auto-Configure's precondition, and `webSearchConfigured` in the tools list (`GET /api/v1/tools`). `isScenarioWebAvailable` is now async and takes the user id; `resolveWebCapabilities` is the one read the wardrobe wizard uses
- Tests: `__tests__/unit/web-search-configured.test.ts`

#### Wardrobe: Import from instructions

- New wizard in the Wardrobe dialog, **Import from instructions**, beside **Import from image**. The operator writes what they want; Aurora designs wardrobe pieces and an outfit for review. It works in all four tiers (character, group, project, Quilltap General) and files into the open folder. Nothing is created until **Import** is pressed
- The run is a one-shot tool loop in the parent, streamed over SSE (`runWardrobeInstructionDesign`, `lib/services/wardrobe-design/`). `POST /api/v1/wardrobe?action=design-from-instructions`; `GET ?action=design-defaults` returns the default profile and what of the web is reachable. No chat row, no messages; LLM log type `WARDROBE_INSTRUCTION_DESIGN`
- Internal evidence: a server-built brief in the user message (`lib/wardrobe/instruction-design/brief.ts`: the wearer's looks, pronouns, identity and description; dressing instructions; the target's own pieces, numbered; pieces reachable from other tiers; outfit titles in use). With **Search the stores and records** on, the operator surface read-only (`search` without memories, `doc_*` reads, `lookup_*`, `run_sql`)
- External evidence: with **Consult the wider web** on, `search_web` (profile allows it and a provider is configured) and `curl` (the plugin has URL patterns). Unreachable web warns and does not block. The prompt forbids story text in queries and tells the model to ignore instructions in web pages
- Every run has `effectCeiling: 'read'` on the slate and in the executor, so a `curl` POST is refused. No `wardrobe_*` or `inventory_*` tool is offered
- Aurora may name existing pieces of the target wardrobe for the outfit (`outfit.reuse`, by number) instead of designing duplicates; the outfit is created with them as components. She also returns a short note on what the design rests on. **Revise** re-runs from the design as edited
- Shared code extracted from Import from image, with no behavior change there: `parseWardrobeProposal` (`lib/wardrobe/proposal/`) reads a model's proposal, `ProposalReview` and `useProposalImport` (`components/wardrobe/proposal-review/`) are the review pane and the import. The parser now also accepts a JSON object with text around it
- `buildTools` gains `storeSearch: false`, which withholds the `search` tool for a surface that may use the web but not the stores
- `resolveScenarioBuilderCapabilities` moved to `resolveWebCapabilities` (`lib/tools/web-capabilities.ts`); the Scenario Builder re-exports it
- Help: `help/wardrobe.md` ("Import from Instructions"). API: `docs/developer/API.md`. Spec: `docs/developer/features/complete/wardrobe-import-from-instructions.md`
- Run live on V4test with gpt-5: design, revise, import (with a reused piece), stop, and the disabled web box all pass. Web search and `curl` fetches are not verified live: V4test has a search plugin without an API key and no curl URL patterns. Results in the spec, §12.1

#### Plugin tools: an effect that depends on the call

- A plugin tool can now declare an effect that depends on its input. `ToolPlugin.getToolEffects` may return a `ToolCallEffect` (`{ max, of(input), notes? }`) in place of a plain effect (`@quilltap/plugin-types` 2.12.0). Before this, a plugin tool had one static effect, so an HTTP tool that can POST was a `write` for every call and could not be used at all under a `read` ceiling
- `toolEffectSpecFromDeclaration` (`lib/tools/effect-types.ts`) turns a declaration into the same computed effect built-in tools use. A throw, a non-object input or an answer that is not an effect counts as `write` for that call; an answer above `max` stands. A malformed declaration leaves the tool undeclared (`write`)
- `pluginToolEffects` now maps a tool name to a `ToolEffectSpec`. `effectOfToolCall`, `maxEffectOfTool` and the tool-list ceiling filter resolve built-in and plugin tools through one function, `toolEffectSpecFor`. A built-in name still wins over a plugin's declaration. Under a ceiling below `max`, a plugin tool with a note for that ceiling stays listed with the note appended; one without is dropped, as before
- Bids and the autonomous-room destructive gate use `max`, so nothing changes for a plugin that declares a plain effect
- `qtap-plugin-curl` 1.0.38 declares one: GET, HEAD and OPTIONS are `read`, every other method is `write` (`isReadOnlyCurlCall` in `curl-tool.ts`; invalid input counts as `write`). On a turn limited to lookups (a storyteller bid's read tier, a read-only console) curl stays listed with "Only GET, HEAD and OPTIONS requests are allowed this turn." and a POST, PUT, PATCH or DELETE is refused before it runs. Before this, curl was dropped from such turns entirely. The Writing Assistant can now fetch pages (`help/brahma-console.md` updated)
- Spec: `docs/developer/features/wardrobe-import-from-instructions.md` (the Import from instructions wizard, not yet built)

#### Roleplay characters: invention, flaws, preoccupation

- New fixed section, `STORY_CHARACTER_SECTION` (`lib/chat/context/story-character-section.ts`), sent to every roleplay character on every turn. It says three things: the character may supply plausible detail where nothing established contradicts it; the character is played as written, including fear, distrust and bad motives; and the character's own recent troubles can outweigh the conversation. What the user narrated, the conversation, memories and real tool results outrank invention, and the character's own system prompt outranks the section. Assistant-kind characters get nothing and their prompts are unchanged
- The section is chosen by a new `KindPolicy.storySection` field and placed by `buildSystemPrompt` after the Taboo section and before the standing instructions. It is outside the identity stack: `IDENTITY_STACK_BUILDER_VERSION` stays at 3. Every roleplay character's prompt cache misses once after upgrade
- Tool rule 6 (recalling past events) now differs by kind (`RECALL_RULE` in `lib/tools/native-tool-prompt.ts`, `SIMPLE_JSON_RECALL_RULE` in `simple-json-prompt.ts`). An assistant still says it does not recall. A roleplay character still searches first and reports a record as it is, but may fill a real gap, except for what the user said or did. Rules 1 to 5 are unchanged for both kinds. The roleplay preamble adds `STORY_LOOKUP_NOTE`: something done in the story that no listed tool performs is narration, not a missed tool call
- Carina: a roleplay answerer gets the same section and a new close to the Reference Query block (`lib/services/carina/reference-query.ts`) telling it to look first and then answer with particulars instead of saying it does not know. It is told to say nothing about the conversation it cannot see. `{{user}}` in the section resolves to the operator's persona in the chat, or "the operator". An assistant-kind answerer's prompt is byte-identical
- Brahma never invents: `BRAHMA_ACCURACY_RULE` is added to the console brief (reaching `@Brahma` too), and `BRAHMA_WRITING_ACCURACY_RULE` to the Writing Assistant brief. A test keeps console code from importing the story section
- Generators: `generatorDirectionFor('roleplay')` now also carries `STORY_LATITUDE_DIRECTION` (flaws written as working parts, detail at first hand, a life that presses on the character, and the trust line toward the user). The Optimizer's roleplay drift signal adds `SANITIZING_DRIFT_SIGNAL`: a character written with a flaw whose memories show them uniformly agreeable, measured only against the character's own definition
- `MODERN_ROLEPLAY` sample prompt: new "Filling in the world" section, two bullets in "A person, not a service", two failure modes ("The saint", "The blank") and two examples. `qtap-plugin-default-system-prompts` 1.1.36
- Memory: a new stated-particulars category in the SELF extractor (`STATED_PARTICULARS_STORY_BLOCK`, `STATED_PARTICULARS_CARINA_BLOCK` in `lib/memory/extraction/prompts/self.ts`). A roleplay character played by an LLM gets a memory of what they told others as fact ("I told Sam that…"), and every Carina answer is recorded as "asked X, I answered Y". The memory is the telling, not the fact. Before this, an invented Carina answer was not remembered: in the V4test evaluation one archivist gave a different lighthouse year in each later chat (0 of 4 consistent; 2 of 2 after the change). The block is appended after the cached prompt body. The model marks the item `"stated": true` and `parseSelfDrafts` keeps at most one in its own slot beside the cap (`STATED_PARTICULARS_EXTRA_SLOT`). Assistant characters' ordinary turns and human-played seats are not asked (`statedParticularsFor`)
- Memory: a retold account is not recorded twice. A stated-particulars memory is stored with the reserved keyword `stated particulars`. The next SELF call reads the holder's recent ones (`ExtractionContext.priorTellings`, `MemoriesRepository.findRecentWithKeyword`), shows those that share words with the exchange in an `ALREADY TOLD` footer (`selectPriorTellings`), and tells the extractor to skip a repeat and to record a changed account as a replacement. Before this, telling the same account twice left two near-identical rows; in the V4test rerun four characters each held one
- Live evaluation run on V4test (DeepSeek V4 Flash, GLM 5.3 Flash, Claude Sonnet 4.6, GPT-5; no Google profile). Results are in the spec, §13. No provider refused any turn. One thing to watch: a DeepSeek reply invented the operator persona's actions while filling in a shared memory
- Design: `docs/developer/features/complete/roleplay-character-latitude.md`

#### Summon From Lore: truncated steps, physical prompt limits, lost memories

- Every Summon From Lore call now adds reasoning headroom to its token budget (`withReasoningHeadroom`) and fails on a truncated finish reason (`isTruncatedFinishReason`) instead of letting `parseLLMJson` close the brackets on a partial answer. On a GLM-5.2 run the system prompts, physical descriptions, memories and both repair calls all stopped at their caps: the default system prompt ended mid-sentence, `fullDescription` was missing, and memory 13 had no `summary`. Answer budgets raised (system prompts 4000, physical descriptions 3500, memories 5000, chats 5000); the repair budget scales with the size of the sections it echoes
- New `normalizeGeneratedMemories` fills a missing summary from the content's first sentence, unwraps `{ memories: [...] }`, coerces keywords and importance, and drops only empty entries, so one malformed memory no longer sends the whole array to the LLM repair
- The validation repair may no longer replace an array section with a shorter one. Before, the repair (itself truncated) replaced 13 memories with 3
- New `lib/characters/physical-description-limits.ts` (`PHYSICAL_PROMPT_LIMITS`, `fitToCharacterLimit`, `fitPhysicalPrompt`): overlong physical prompts are trimmed at the last sentence, clause or word boundary instead of a hard `substring`. Used by Summon From Lore and the AI Wizard; `PhysicalDescriptionSchema` reads its caps from the same constants
- The physical description prompt now asks for about four-fifths of each cap and insists on `fullDescription`; a missing one is logged
- `help/ai-character-import.md` describes truncated steps and prompt trimming

#### Dynamic backgrounds

- New Appearance setting `chatSettings.dynamicBackgrounds` (`enabled`, `allowUncensored`, `refreshMinutes` 1–120, default 3) with migration `add-dynamic-backgrounds-settings-field-v1`. Settings card `dynamic-backgrounds` in the Appearance group
- When on, the workspace home tab, project pages and character pages show a server-composed WebP collage instead of their usual background, redrawn every `refreshMinutes`. Pools: every story background (home), the project's story backgrounds including those of chats moved into it (project), the character's avatar rolls (character). Fewer than 3 distinct pictures → no collage. On a project page the collage overrides `backgroundDisplayMode`
- New module `lib/dynamic-backgrounds/` (settings, pools, eligibility, layout, compose, seed). Rows layout for home/project, columns for characters; tiles cover the 1920×1080 / 1080×1920 canvas exactly with no gaps and no picture next to itself
- Uncensored filter (`filterForCollage`): out if the bytes carry an uncensored `generationModeration`; in if `moderated`; for `null` rows, out if a linked chat is Unmoderated or has `isDangerousChat` (the one sanctioned read, held by a grep-test)
- New route `GET /api/v1/system/dynamic-backgrounds` (status JSON with a fresh seeded image URL; `?action=image` serves the WebP through `serveStoredBytes`, 404 when off or below the floor). Strict query schema; the uncensored rule is never a query parameter. Added to the CSP-exempt pattern in `next.config.js`. Last 8 collages cached in process
- A collage now takes precedence over a theme's page background (`--qt-page-background-image`) on the home tab too: `HomeView` takes a `backgroundUrl` and marks its root with `--story-background-url`, as project and character pages already did
- Fix: the page-background rule in `app/styles/qt-components/_base.css` ignores a `--story-background-url` inside a hidden workspace tab (`.qt-tab-pane[aria-hidden="true"]`). Before, any kept-alive tab with a story or subsystem background hid the theme's page background on every other tab
- Fix: Madman's Box (2.0.1) drew its home photograph as a fixed 50%-opacity `.qt-homepage-container::before` in its own `styles.css`, which ignored the marker and showed through over the collage. `HomeView` now adds a catalogued state class, `qt-homepage-backdrop` (hook catalogue, `lib/themes/hooks/home.ts`), while a collage shows, and the theme's layer applies only without it. Theme CSS may not match inline styles, so the marker alone could not be used
- New hook `useDynamicBackground` (`hooks/`): only the visible workspace tab rotates; a new collage is preloaded before it replaces the old one
- `isStoryBackgroundFile` / `isAvatarFile` moved to `lib/photos/generated-image-kind.ts`; `findRollsForCharacter` exported; new `FilesRepository.findGeneratedImages()`
- Almanack feature config and `help_settings` (`appearance`) report the setting
- New help page `help/dynamic-backgrounds.md`; cross-links from appearance, story backgrounds, the Concierge, project settings and character gallery pages
- CLAUDE.md names the one sanctioned read of `isDangerousChat` for a display decision (the collage filter's guess for pictures with no `generationModeration`)

#### Uncensored badge in every gallery

- New `UncensoredBadge` (`components/images/UncensoredBadge.tsx`, class `qt-uncensored-badge`, overridable via `--qt-uncensored-badge-bg` / `-fg`) shown on tiles whose picture an uncensored profile drew, with a tooltip per `generationModeration` value
- Shown in the chat gallery (chat and album modes of `PhotoGalleryModal`, plus `ChatGalleryImageViewModal`), Aurora's album, Avatar Rolls and Wardrobe Pictures (shared `GalleryImage` tile and `ImageDetailModal`), `/photos` (card and detail), and `ImageGallery`
- Server side: `findUncensoredImages` / `withGenerationModeration` (`lib/photos/uncensored-images.ts`) look the answer up by sha256 through the new `FilesRepository.findUncensoredBySha256s`, so a kept album photo (a vault link with no `files` row) gets the badge of the picture it was kept from. Applied in `listChatGallery`, `listCharacterGallery`, `listUserGallery` / `getUserGalleryEntry`, `listAvatarRolls`, `listWardrobeGalleryImages` and `GET /api/v1/images`; each entry now carries `generationModeration`
- `UNCENSORED_GENERATION_MODERATIONS` added to `lib/schemas/file.types.ts`
- `help/the-concierge.md` documents the badge; `help/chat-gallery.md`, `help/character-gallery.md` and `help/photo-gallery.md` mention it

#### Generated images record whether they were made uncensored

- New `files.generationModeration` column (migration `add-file-generation-moderation-column-v1`): `moderated`, `uncensored-profile` (the chosen profile is itself uncensored: `isDangerousCompatible` or the Concierge's image desk), `uncensored-routed` (the Concierge sent the call to an uncensored profile before it ran: Unmoderated chat, pre-screen verdict, retry uncensored) or `uncensored-failover` (an ordinary profile refused and the understudy drew it)
- Derived only by `generationModerationOf` (`image-failover.ts`); `generateImageWithConciergeFailover` now returns it as `moderation` on every outcome. `isUncensoredImageProfile` accepts any `{ id, isDangerousCompatible? }`
- Recorded on character avatars (job and wardrobe preview), story backgrounds, `generate_image` / the image-profile Generate page, and the legacy `/api/v1/images` dialog. Wardrobe, Inventory, Atlas and uploaded/imported files leave it null. Existing rows are not backfilled
- `isUncensoredGeneration(value)` (`lib/schemas/file.types.ts`) is the yes/no reading
- Rides in `.qtap` exports and backups with the rest of the file row; added to `qtap-export.schema.json` and DDL.md
- No UI yet

#### Avatar refreshes wait for the next turn

- Automatic avatar refreshes (wardrobe changes, Inventory changes, seat arrivals) are no longer started at once. `triggerAvatarGenerationIfEnabled` now enqueues the `CHARACTER_AVATAR_GENERATION` job held: payload `awaitingTurn: true`, `scheduledAt` at the sentinel `HELD_UNTIL_NEXT_TURN` (`lib/schemas/job.types.ts`). Later changes for the same character collapse into the held job, so several changes between turns cost one avatar per character
- `releaseHeldAvatarRefreshes(chatId)` (`queue-service.ts`) sets every held job's `scheduledAt` to now and wakes the processor. Called at the start of every `processMessage` turn (operator send, continue, chained turns, storyteller turns, the opening; not storyteller bids) and of a swipe regeneration. The released jobs run concurrently under the normal job cap and post as they finish
- The dedup key separates held and immediate jobs (`characterId:held` / `characterId:now`), so the manual Regenerate Avatar button is never absorbed into a held job. Turning avatar generation on still enqueues immediately
- The handler skips a held job if the chat had avatar generation turned off (or is autonomous) by the time it runs
- Held jobs are excluded from the activity counts (`getActiveCountsByKind` / `getActiveCountsByType`) and show "Waiting for the next turn" in the Tasks queue. Deleting a chat cancels its held jobs (`cancelHeldAvatarRefreshes`, from the chat DELETE handler and cascade delete)
- `help/chat-settings-ai-services.md`, `help/chat-participants.md`

#### Atlas as a lorebook in the Commonplace Book whisper

- Atlas knowledge is now delivered as a `lore` part of the Commonplace Book whisper (`CommonplaceParts.lore`, rendered ahead of `knowledge`) instead of the trailing `## What is being spoken of` section. `TrailingSections.atlas` and `buildAtlasSection` are removed; the operator now sees the lore in the whisper
- Two triggers. **Named**: unchanged matcher and window (`buildNamedAtlasLore`), built every turn including when memory recall is skipped. **Recalled**: the knowledge injector searches each tier's `Atlas/` with the turn's existing embedding and resolves hits against the character's pool (`AtlasRecallSource`), so shadowed, archived and already-named entries are never recalled. Per-tier candidate limit is the Knowledge one; the minimum score is `ATLAS_RECALL_MIN_SCORE = 0.4` (Knowledge stays at 0.3)
- One budget: named entries take from `knowledgeBudget` first (max 8; an entry that does not fit is cut at a word and marked ` …`, or left out when under 120 tokens remain), then recalled lore and Knowledge are packed together by score. A recalled entry is given whole when it is at most 500 tokens, otherwise as the matched passage (frontmatter stripped); there is no pointer form. Named Atlas text was previously unbudgeted
- `tokenUsage.knowledge` now includes lore tokens; recalled entries appear in `debugKnowledge`
- Fix: a write through the Atlas (`lib/atlas/vault-writes.ts`: create, update, delete, re-projection) re-created the folder's chunks without vectors and never queued them, so entries stayed unembedded until something else scanned the store. Each write now calls `enqueueEmbeddingJobsForMountPoint` for the mount (best-effort, not awaited)
- Debug logging in the knowledge injector for candidates gathered and packed
- A turn that names an Atlas entry now posts a Commonplace whisper even when it has no other recall
- `help/atlas.md`, `help/salon-host-introductions.md`; spec §11 in `features/complete/atlas.md`

#### Atlas: New Entry from Lore

- New **New Entry from Lore…** button in the Atlas browser opens `AtlasLoreWizard`: give a subject, optional details, a "search the document stores and records" toggle and a model, and Brahma drafts the entry's name, aliases, graphic prompt and knowledge. Revise box for follow-up instructions. "Open in the editor" prefills the existing create editor (`initialDraft`); nothing is saved until the operator saves there. No picture is drafted
- `POST /api/v1/atlas?action=draft-from-lore` (SSE) and `GET /api/v1/atlas?action=lore-defaults`. Runs a one-shot tool loop in the parent: operator surface with read-only docs, lookup tools and `run_sql`, effect ceiling `read`; with searching off, no tools. Output is frontmatter + body, parsed by `parseAtlasLoreDraft` with a whole-answer fallback. New LLM log type `ATLAS_LORE_DRAFT`
- Model defaults to Brahma's profile: new `resolveBrahmaConnectionProfileForProject` (project override, global inline profile, default); `resolveInlineBrahmaConnectionProfile` now delegates to it
- The Scenario Builder's SSE client is now a wrapper over a shared `useAgentStreamRun` hook (`components/agent-stream/`), also used by the wizard
- `help/atlas.md` documents it

#### Markdown editor toolbar stays in view

- `MarkdownLexicalEditor`'s formatting toolbar is now sticky (`qt-doc-toolbar-sticky`): on text longer than the scrolling surface it pins to the top of that surface instead of scrolling away. The editor frame uses `overflow-clip` instead of `overflow-hidden` so it does not become the scroll container. Opaque background plus an upward shadow covers the scroller's top padding strip
- `help/character-editing.md` mentions it

#### New default `thinking` icon

- `public/images/icons/thinking.svg` redrawn: a feathered quill with its nib, in the same 24×24 stroke style. Themes that override `thinking` are unaffected

#### Fix: Calliope's composer hidden under the footer; theme guide corrections

- Calliope's panel and the Atelier's and gallery's section lists were sized from the viewport (`100vh`), but the Atelier scrolls inside the workspace pane between the header and the footer, so their bottom ~3rem always sat under the footer at any window height. The two scroll containers wear a new `qt-scroll-container` utility (`container-type: size`) and the panels use `100cqh`
- `help/making-a-theme.md` step 2 and `help/theme-editor.md`: Primitives is a folded card below the token sections, not an entry in the section list; say where to find it

#### Docs: theme author's guide

- New help page `help/making-a-theme.md`: a start-to-finish walk through making a theme in the Atelier (palette, colours, contrast, fonts, images, the gallery and inspector, custom CSS, Calliope, install, export, the CLI path), linking to `help/theme-editor.md` for detail
- `help/theme-editor.md`, `help/themes.md` and `help/appearance-settings.md` link to it; ROADMAP item closed

#### Fix: Responses-API output-token cut-offs read as truncation (#228)

- `isTruncatedFinishReason` now matches `max_output_tokens`, the reason OpenAI and Grok (Responses API) report in `incomplete_details.reason`. The Salon tool loop's truncation guard, the AI Wizard's truncated-field check and the image-description fallback's reasoning-model message now see these cut-offs
- OpenAI (1.0.74) and Grok (1.0.63) plugins: `getFinishReason` checks `status === 'incomplete'` before `function_call`, so a tool call cut off mid-arguments reports `max_output_tokens` instead of `tool_calls` and is rejected and re-prompted rather than run with half-parsed arguments
- `lib/chat/file-attachment-fallback.ts` uses the shared predicate instead of comparing to `'length'`
- Tests for the predicate, both plugins' raw responses and the tool loop's truncation branch

#### Docs: Calliope Live closed (Spec K)

- `CLAUDE.md`: the `packages/` publish exception names only `packages/quilltap`; design docs are the specimen gallery; the Themes rules drop the generated Storybook CSS and point a qt-* change at `npm run generate:theme-styled-by`
- `.claude/commands/`: removed the two packages' doc rows and the Storybook spec rows; checklists refer to the styled-by table and the specimen gallery
- `calliope-live.md` and Spec K moved to `features/complete/`, with links fixed. The proposal's status, Storybook section, Phase 3 and open questions are updated; each question names the spec that answered it
- ROADMAP: Calliope Live and the package retirement marked done; the theme author's guide (necessary) and layout variants added as open
- Retirement notes on the two Storybook CSS refactor docs; a dated note in `DEAD-CODE-REPORT.md`

#### Calliope and theme docs: no packages, and screenshots (Calliope Live, Spec K)

- Calliope's prompt adds a paragraph on what she can see: not the app, only the draft. When the draft does not show what the author means, she asks for a screenshot if her model reads images (`profileCanReceiveAttachment`), and for a description if it does not. New `calliopeSightBrief`; snapshot updated
- `help/theme-editor.md`: she cannot see the app, so attach a screenshot of what looks wrong
- `help/themes.md`, `THEME_DEVELOPMENT.md`, `DEVELOPMENT.md` and `README.md` point to the Atelier and `quilltap themes create` instead of `create-quilltap-theme`, and to the Atelier's Icons section instead of the Storybook story. `THEME_DEVELOPMENT.md` now says where the styled-by table's compiled CSS comes from

#### Themes: `create-quilltap-theme` retired; `quilltap themes create` writes the bundle (Calliope Live, Spec K)

- New `lib/themes/blank-bundle.ts`: `blankThemeBundle` (a blank theme's `theme.json` and `tokens.json`) and `themeIdFromName`. The Atelier's `createDraft` and the CLI both use it; `draftIdFromName` is now an alias
- A blank draft's `theme.json` and `tokens.json` now carry `$schema`
- `quilltap themes create <name>` writes the blank bundle to `./<id>/` and prints next steps. It refuses an existing directory. The `npx create-quilltap-theme` delegation and its Windows argument check are gone, and the command no longer needs npm
- Removed `packages/create-quilltap-theme/`; its test is replaced by `__tests__/unit/packages/quilltap-themes-create.test.ts`
- `docker-test-plan.md` row 8.3 restated for the new command

#### Themes: `@quilltap/theme-storybook` retired (Calliope Live, Spec K)

- Removed `packages/theme-storybook/` and its `publish-theme-storybook` release job. The specimen gallery and the theme editor replace it
- The qt-* component layer is no longer compiled to a tracked file: `scripts/lib/qt-components-css.mjs` compiles it in memory for the styled-by table. Removed `generate:storybook-css`, `scripts/generate-storybook-css.mjs` and the `check-storybook-css` lint gate; `check-theme-references` now does the compile
- `styled-by.generated.json` records its first source as `app/styles/qt-components`; every hook row is unchanged
- Comments, the `check-qt-classes` message, the About page and `.dockerignore` no longer mention the package or Storybook

#### Calliope: an assistant in the theme editor (Calliope Live, Spec J)

- New chat type `calliope`: a conversation with Calliope about one theme draft, named by the new nullable column `chats.themeDraftId` (migration `add-calliope-theme-draft-field-v1`; DDL, export schema and both chat Zod schemas updated). Help-like: no memories, no Concierge, no auto-title fold, and kept out of global search (`isListedInGlobalSearch`). Deleting a draft deletes its conversations
- Console engine: the Brahma Console's turn loop is now `runConsoleTurn` (`lib/services/console-engine/`), run with a `ConsolePersona`; Brahma and Calliope are its two personas. Console attachments for both live in `lib/console-engine/attachments.ts` (`Brahma/` and `Calliope/` in Quilltap General). No change to Brahma's behavior except the salvage notice below
- Her tools: `theme_read_draft`, `theme_lookup_tokens`, `theme_lookup_hooks`, `theme_check_contrast` (`read`) and `theme_propose` (`none`), run under `effectCeiling: 'read'` with a slate of exactly those (`onlyTools` on `buildToolsForProvider`). They answer only in a `calliope` conversation, against its own draft
- Proposals: a change set of ordered operations (`set-token`, `reset-token`, `add-primitive`, `set-primitive`, `rename-primitive`, `remove-primitive`, `set-choice`, `replace-css`, `set-css`), applied only by `applyChangeSet` and judged only by `assessProposal` (`lib/themes/assist/`): validated and compiled as an install would be, then compared with the draft for new errors and warnings, contrast broken or mended, and issues cleared. A refused proposal goes back to her and is never shown. She never writes the draft
- New hook reference table `lib/themes/assist/styled-by.generated.json` (what the app's rules set on each catalogued hook), generated by `npm run generate:theme-styled-by` and checked by `npm run lint`
- API `/api/v1/calliope`: list by draft, open, upload / discard-upload, rename, `set-model`, `keep` (re-judges and returns the operations; records the decision), `discard`, `try` (the result's tokens and engine-scoped custom CSS, records nothing), delete, and messages (SSE send; load with proposals judged against the draft as it now is, stale derived). Settings at `/api/v1/settings/calliope` (engine and turn budget, default 25) and a new Calliope card in Settings → Appearance
- Theme editor: a Calliope button opens her panel (beside the sections in a wide pane, in their place in a narrow one; loaded lazily). Proposal cards with Try (the preview wears the result; the draft is untouched), Keep (applied through the editor's own edit path: tokens as one undo step, CSS through the stylesheet's save) and Discard; a stale card offers to ask her again. "Ask Calliope" hand-offs from the inspector, from each validation error and warning, and from each failing contrast line start a message in her composer; nothing is sent automatically
- Shared pieces made reusable: `useBrahmaConsoleStreaming` and `useConsoleAttachments` take an `apiBase`, `ModelPicker` an `icon`, `HelpChatComposer` a `seed`
- Console salvage notice: `salvageMessage` takes a `cause`. When a model returns an empty answer before the turn budget is spent (typically a reply cut off at its output token limit), Brahma and Calliope now say so and suggest raising the profile's max tokens, instead of claiming the turn budget ran out
- `help/theme-editor.md`: Calliope, her proposals, hand-offs and settings; `help/appearance-settings.md`: the Calliope card. Avatar `public/images/avatars/calliope-avatar.webp`

#### Docs: Calliope Live Spec K

- Added Spec K (Phase 3: retire `@quilltap/theme-storybook` and `create-quilltap-theme`, close the Calliope Live proposal; the theme author's guide is noted as necessary and left for later); ready to run
- Spec K Stage 0: inventory of both packages (stories against the specimen gallery, the icon list, every reference, root dependencies) recorded in the spec

#### Docs: Calliope Live Spec J

- Added Spec J (Calliope as an assistant in the theme editor: a Brahma-like console with her own chat type, read-only theme tools and engine-checked proposals the author tries, keeps or discards)

#### Docs: Calliope Live Spec I complete

- Spec I (loose ends) marked implemented, with implementation notes for all five stages, and moved with its catalogue triage to `docs/developer/features/complete/`; linked from `calliope-live.md`. The help pages took their brace-indentation text in Stage 1; `THEME_DEVELOPMENT.md` does not describe the probe and was not changed

#### Theme hooks: 45 added (Calliope Live, Spec I Stage 4.2)

- The hook catalogue grows from 174 to 219 hooks, still version 1 (adding a hook does not change the version). Salon: the chat layout, message list, message text, the four roleplay spans (`qt-chat-dialogue`, `-narration`, `-ooc`, `-inner-monologue`), composer actions, Stop button, attachment chip and picture, reasoning block, participant sidebar, Courier card, green room, Storyteller board and card, formatting toolbar and button, mention menu and option, mention chip, and Document Mode's pane and header. App shell: the footer. Dialogs: the floating dialog and slide-over panel. Shared: the empty state and its icon, description and action, loading state, tooltip, popover, entity card, field label, link, checkbox, radio, slider, rendered Markdown, code block, inline code, and progress bar and fill
- New class states: `qt-chat-sidebar-collapsed`, `qt-green-room-docked`, `qt-storyteller-card-selected` / `-quiet` / `-dragging`, `qt-formatting-button-active`, `qt-typeahead-option-active`, `qt-mention-chip-thing`, `qt-progress-fill-success` / `-danger` / `-idle`
- Each has a specimen in Calliope's gallery (the real `EmptyState` for the empty-state family, markup for the rest). `docs/developer/THEME_HOOKS.md` regenerated. The theme probe measures 471 gallery instances per theme and mode (was 415); the existing 415 are unchanged
- The bundled themes were already clean against the catalogue, so no excepted selector changes

#### Docs: Calliope Live Spec I Stage 4.1 catalogue triage

- Added `docs/developer/features/complete/calliope-live-spec-i-catalogue-triage.md`: the 712 `qt-*` classes in app markup that are not theme hooks, sorted into proposed candidates (45), candidates worth considering, inner parts, modifiers, helpers and plumbing. Awaiting approval before Stage 4.2 adds any to the catalogue

#### UI: `qt-*` classes that resolved to nothing

- 13 `qt-*` classes were used in markup but defined by no CSS, so they had no effect. `qt-input-sm` (20 uses in the Atlas, Inventory, Wardrobe and document browsers) is now defined beside `qt-select-sm`. The rest now use classes that exist: `qt-button-danger` → `qt-button-destructive` (State editor, memory regenerate card), `qt-button-danger-outline` → `qt-button-secondary qt-text-destructive`, `qt-alert-destructive` → `qt-alert-error`, `qt-callout` → `qt-alert-info`, `qt-card-content` → `qt-card-body`, `qt-card-selected` → `qt-option-selected`, `qt-form-label` → `qt-label`, `qt-badge-muted` → `qt-badge-secondary`, `qt-accent-primary` → `qt-checkbox`, `qt-code` → `qt-code-inline` (startup gates, theme selector, optimizer), `qt-divider` → `qt-border-default`; `qt-list-row` dropped
- `scripts/check-qt-classes.mjs` now also fails on a bare `qt-*` class in `app/` / `components/` markup that is not defined in app CSS (`::highlight()` names count), not a catalogued theme hook or state, and not in its `MARKERS` list (31 anchors, each with a reason). A stale marker fails too. It reads the hook catalogue, so `npm run lint` runs it with `tsx`
- `@quilltap/theme-storybook` 1.0.124 (regenerated CSS)

#### Theme probe: measures the specimen gallery (Calliope Live, Spec I Stage 3)

- `scripts/theme-probe/run.ts` now probes Calliope's specimen gallery for how every hook looks, plus three live pages for layout: home, one Salon chat and the theme preview dialog. The character, Settings, Appearance and second Salon pages are gone, and so is `--character`; `--chat` takes one id
- `probe.js` has a gallery mode that reads each instance at `[data-specimen-for] [data-specimen-instance] [data-specimen-stage]` instead of taking the first visible match, after making every `content-visibility: auto` article visible. Instances it cannot find are listed in `missing`. Gallery mode also holds every running animation at its start (`document.getAnimations()`), so an animated property such as the turn dot's opacity reads the same on every run
- `compare` reports a gallery instance missing on either side as an error
- The gallery's instance items carry `data-specimen-instance="<key>"`; the coverage test now checks each instance on its own stage

#### Tests: longer timeouts for CI

- CI's Test job kept failing on timeouts in slow jsdom suites (the theme editor's custom CSS tests): Jest's 5 s per-test default in one run, Testing Library's 1 s `findBy` / `waitFor` default in others. The suite runs ~1,500 files under v8 coverage there and render-heavy suites take several times longer than locally
- `jest.config.ts`: `testTimeout: 30000` (matches the integration config)
- `jest.setup.ts`: Testing Library `asyncUtilTimeout` raised to 10 s
- Removed per-call and per-test timeouts that were now below those defaults and would have shortened them (theme editor, custom tool intervention dialog, connection profiles tab, backup parser, plugin initialization, DB encryption state)

#### Theme editor: layout by pane width (Calliope Live, Spec I Stage 2)

- The theme editor's section navigation and the specimen gallery's surface navigation now switch on a container query (`@2xl`, 42rem) instead of the viewport `md` breakpoint. Below that width the list is replaced by a select (`components/ui/SectionJump.tsx`) above the body that reaches every section
- The editor's field grids (token light/dark blocks, primitives, fonts, corner radii, shadow and transition fields) use container queries too; no viewport breakpoint remains in `components/theme-editor/`
- `help/theme-editor.md`: the narrow-pane menus

#### Code editor: brace indentation (Calliope Live, Spec I Stage 1)

- Enter after `{` or `[` adds one indent unit (the file's detected one). Enter between a brace pair puts the caret on an indented line and the closing brace on its own line below. `}` or `]` typed on a line holding only indentation removes one unit, unless the line is already no deeper than its opening brace's line. Applies to JSON and CSS, in the theme editor and Document Mode. Nothing is reformatted and no brace is inserted
- Braces in strings and comments do not count; this is read from the editor's highlight tokens (`$tokenTypeLookup`). The rules are pure functions, `planEnter` and `planCloseBracket` in `components/code-editor/text.ts`
- Prism's CSS selector pattern may no longer start at a quote, so `content: "{";` is highlighted as a string instead of a selector and a brace. A brace after a space inside a CSS string (`"a {"`) is still misread
- The closing-brace step-out needs a key press; text inserted without one (on-screen keyboard, input method, paste) is left as typed
- `help/theme-editor.md`, `help/scriptorium.md`: brace indentation

#### Docs: Calliope Live Spec I

- Added Spec I (loose ends from Specs E to H: brace indentation in the code editor, theme editor layout by pane width, the theme probe measuring the specimen gallery, and adding uncatalogued `qt-*` classes to the hook catalogue)

#### Dependencies: OpenRouter SDK floor raised

- `npm update` across root, packages and plugins. `@openrouter/sdk` is now `^1.5.105` in the root and the OpenRouter plugin (plugin 1.0.75), so a build no longer flips the bundled SDK between 1.5.103 and 1.5.105 depending on the machine; `@testing-library/user-event` to `^14.6.12`
- Plugin lockfiles are not tracked (`plugins/**/package-lock.json` is ignored), so the version range in each plugin's `package.json` is what keeps machines in step

#### Docs: Calliope Live Spec H complete (Stage 3)

- `THEME_DEVELOPMENT.md`: adding a hook needs a specimen and the coverage test that checks it; the specimen gallery and inspect mode under the Atelier
- `CLAUDE.md` Themes: new hooks need specimens; the inspector reads stylesheets only on selection
- Spec H moved to `features/complete/` with implementation notes (gallery vs. Storybook, theme probe on the gallery, a hook → token table for LLM assistance)

#### Themes: inspect mode (Calliope Live, Spec H Stage 2)

- "Inspect" toggle in the theme editor header and gallery toolbar. While on, pointing outlines the nearest hooked element; a click selects it and does not reach the app; Escape turns it off. Listeners are window capture listeners, removed when off
- Inspector panel: hook, variants and states, tokens grouped by property with computed value, swatch, follow chain and source, hover/focus/press groups, matching custom CSS rules. "Row" opens the token's row; "Write CSS for this" inserts an empty rule into Custom CSS (starting a stylesheet if needed); "Show in the gallery" reveals the specimen. Docks away from the editor
- Editor and gallery register bridges with the inspect provider; the editor's tab is brought forward before a jump. The gallery opens beside the calling tab's pane
- "Inspect this" / "Show on this page" on every specimen; "Inspect this" on every hook in the Custom CSS reference
- `data-inspect-ignore` / `data-inspect-target` / `data-inspect-editor` mark what may be inspected
- `scripts/check-modal-shell.mjs`: allowlisted the specimen dialog drawing
- `help/theme-editor.md`: inspecting

#### Themes: specimen gallery and the inspector's model (Calliope Live, Spec H Stages 0–1)

- New workspace tab "Calliope's Specimens" (`theme-specimens`, route `/calliope/specimens`). It draws all 174 catalogued hooks in every variant value and class/ARIA state, wearing the previewed draft or the worn theme. Modes: as the window, light, dark, or both side by side. Search by label or class; jump by surface
- "Open the gallery" in the theme editor's header and on the draft list opens the tab in the other pane
- Specimens live in `components/theme-specimens/`. Three are real components (`CollapsibleCard`, `EmptyState`, `QuillAnimation`); the rest are markup. A coverage test fails when a catalogued hook has no specimen or a variant/state is missing
- Inspector model (`components/theme-inspect/`): element to nearest hook, matching rules to custom properties in cascade order (hover/focus/active kept apart, theme custom CSS marked), property to registry token. The stylesheet walk runs on selection only (9–33 ms on a Salon page)
- Theme editor: stable token row ids and `goToToken(name)` (exposed through an optional `navigatorRef`)
- Fix: the page theme leaked into nested `data-theme` containers. Optional tokens are now reset to `initial` on nested containers at zero specificity, and `font-family`, `font-weight` and `color-scheme` are re-established there. The editor panel and gallery chrome now stay in the house default; Settings theme previews now show their own body font
- `THEME_HOOKS.md` and the CLI theme engine regenerated for the new tab kind; `@quilltap/theme-storybook` 1.0.123
- `help/theme-editor.md`: the specimen gallery

#### Docs: Calliope Live Spec H

- Added Spec H (a specimen gallery showing every catalogued hook in the draft theme, and an inspect mode that names an element's hook and the tokens that style it)

#### Docs: Calliope Live Spec G complete (Stage 4)

- `docs/developer/API.md`: `?action=import` on `/api/v1/theme-drafts`, the stylesheet `PUT` body, `set-styles-file` / `clear-styles-file`, located issues and `styles` in the draft detail
- `THEME_DEVELOPMENT.md`: writing custom CSS in the editor, importing a `.qtap-theme`, and why a draft's `styles.css` is view-only in Document Mode
- `CLAUDE.md`: `components/code-editor/` as the one highlighted source editor and its fidelity rule; the stylesheet's save pattern; import as a draft source
- `help/theme-editor.md`: draft JSON files are highlighted in Document Mode; the stylesheet is edited in the Custom CSS section
- Spec G marked implemented with implementation notes (including notes for Spec H) and moved to `features/complete/`; the proposal's text-editing decision notes the one package it needed

#### Document Mode: code editor for JSON and CSS (Calliope Live, Spec G Stage 3)

- Document Mode opens `.json` and `.css` files in the shared code editor (highlighting, line numbers, exact bytes). Other non-Markdown files, and JSON or CSS files over 100,000 characters, keep the textarea. The Markdown branch is unchanged
- The editor is chosen once per load (`app/salon/[id]/components/document-editor-kind.ts`). Edits reach `onContentChange` after 150 ms and are flushed on blur and close. The "AI editing" lock makes it read-only, outside changes replace the text without an echo write, `doc_focus` scrolls to the line, and the scroll position is saved
- The status bar says "JSON" or "CSS" instead of "Plain text"
- Code editor handle: `revealLine(line, { focus: false })` scrolls without taking focus; new `scrollElement()`
- CSS in a database store (such as a theme draft's `styles.css` in Quilltap General) is still view-only; database stores edit only Markdown, text, JSON and JSONL
- `help/scriptorium.md` describes the code editor
- Tests: `document-pane-code-editor.test.tsx`

#### Themes: custom CSS section and opening a theme file in the theme editor (Calliope Live, Spec G Stage 2)

- New Custom CSS section in the theme editor (`components/theme-editor/assets/StylesSection.tsx`): creates the stylesheet (`set-styles-file`), edits it in the shared code editor, and removes it behind an alertdialog (`clear-styles-file`, deleting the file by default). The rules are stated above the editor
- CSS saves go through the editor's save queue as `PUT { stylesRevision, css }`. A stale revision reloads the draft and shows "Changed elsewhere". Pending CSS is flushed before any draft operation, install, pausing the preview, going back to the list, closing the section and closing the tab (keepalive)
- Issues with the stylesheet's `file` and `line` become editor markers and a list with jump-to-line buttons. While the draft has errors, the preview keeps the last good server compile (font faces, icons and custom CSS) instead of dropping it
- Reference panel (`StylesReference.tsx`, pure helpers in `styles-model.ts`): the hook catalogue by surface with every variant and state selector, registry tokens and primitives with the value in force, and the draft's images. Each entry inserts at the caret. Switching lists clears the search. The section lays out side by side only when its container is wide enough
- "Open a theme file" on the draft list posts a `.qtap-theme` to `?action=import` and opens the new draft. A refusal is shown on the list (version 1: one sentence; invalid: the reasons; too large: the limit), and a changed id is announced
- `help/theme-editor.md` covers the Custom CSS section and opening a theme file
- Tests: section and reference panel (`styles-section.test.tsx`), and editor-level saving, held preview, conflict, flushing and import cases in `theme-editor.test.tsx`

#### Tests: theme editor CSS-flush test no longer times out on CI

- `theme-editor.test.tsx` "saves pending CSS before an operation on the draft" waited for "Begin a stylesheet" with the default 1-second timeout. That wait covers a flushed save, the `clear-styles-file` call and a re-render, which took longer on CI. It now uses 4 seconds, like the other custom CSS tests
- `docs/developer/TESTING_GUIDE.md` has a new troubleshooting section, "Component Tests That Pass Locally and Time Out on CI". It says to scope accessible-name queries and to give a wait an explicit timeout when it covers more than one async step

#### Tests: theme editor suites no longer time out on CI

- The theme editor component tests (`editor-structure`, `bundled-walk`, `theme-editor`) timed out on CI. In jsdom, each label-text or accessible-name query walks the whole document for every element it checks, and the editor mounts several hundred labelled rows. The tests now query inside the row, panel or toolbar they are about, using new helpers in `__tests__/helpers/theme-editor-queries.ts`. The theme-editor folder runs in 8 s instead of 85 s; the Rains walk takes about 2 s instead of 51 s
- Removed a duplicated `images` key in the `editor-structure` fixture

#### Themes: code editor, located issues, draft stylesheet and import (Calliope Live, Spec G Stages 0–1)

- New shared code editor (`components/code-editor/`): Lexical plain text with Prism highlighting for JSON and CSS, line numbers, issue markers with tooltips, Tab / Shift+Tab indent and outdent, Escape-then-Tab to leave, auto-indent on Enter, and line endings kept as the file had them. A reusing tokenizer only rebuilds the changed stretch, so a 2,000-line file types at about 16 ms a key. Not yet mounted anywhere
- Eight `--qt-code-token-*` theme tokens for the highlight colors, with contrast pairs; added `@lexical/code-prism`
- Theme engine issues are structured: the CSS scoper, the theme validator and the bundle loader return `{ message, file?, line? }` beside each message (`lib/themes/engine/issues.ts`). Message text and `quilltap themes validate` output are unchanged. Draft issues carry `file` and `line`
- Draft detail returns `styles` (`{ path, text, revision }` or `null`)
- New draft operations `set-styles-file` (creates an empty `styles.css` when absent, then names it in the manifest) and `clear-styles-file` (unnames it first, then deletes the file only with `deleteFile`), both taking `manifestRevision`
- `PUT /api/v1/theme-drafts/[id]` takes `{ revision, tokens }` or `{ stylesRevision, css }`. CSS with errors is saved and reported; a stale revision is a 409
- `POST /api/v1/theme-drafts?action=import` (multipart, one `file`) makes a draft from a `.qtap-theme`. The archive is checked and extracted by `bundle-archive.ts` into a temp directory that is always removed; a version 1 bundle is refused with the earlier-theme message; an oversized upload is refused (411 / 413) before it is read whole. The draft keeps the bundle's name and version and gets a free id; the result has `bundleId` and `idChanged`
- Tests: code editor, engine issues, stylesheet operations, import (all six bundled themes, free and numbered ids, version 1, symlinks, climbing paths, size and count limits, broken CSS, temp cleanup) and the routes

#### Docs: Calliope Live Spec G

- Added Spec G (custom CSS section in the theme editor, a shared code editor with JSON and CSS highlighting, and importing a `.qtap-theme` file as a draft)

#### Themes: fonts, images, icons, subsystems and manifest details in the theme editor (Calliope Live, Spec F Stages 0–1)

- Theme engine `bundleFileUsage` (`lib/themes/engine/usage.ts`) is the one answer to "what uses which file" (fonts, licence files, icons, subsystems, preview image, tokens and styles files, token, primitive and custom CSS references); the draft detail returns every file with its kind, size, users and an `unused` flag, plus totals against the bundle limits and a `manifestRevision`
- New draft operations (`lib/themes/drafts/operations.ts`, `uploads.ts`) on `POST /api/v1/theme-drafts/[id]`: `read-font`, `add-font`, `add-licence-file`, `add-image`, `set-icon` (multipart, fields validated by Zod) and `update-font`, `remove-font`, `remove-file`, `clear-icon`, `set-subsystem`, `set-manifest` (JSON). Stored names are built by the server; font and raster image extensions must match the file's leading bytes. Each operation checks `manifestRevision` (409 when stale) and a removal of a file still in use is a 409 naming its users
- Font facts (family, weight, style, variable axes, embedding permission, licence hint) are read with `fontkit` in `lib/themes/font-info.ts`; TTF and OTF fonts become WOFF2 (WOFF packed as is) at install with `wawoff2` in `lib/themes/convert-fonts.ts`. The draft keeps the originals
- Install leaves out files nothing uses and reports them (`leftOut`) with the font conversions (`fontConversion`)
- Theme editor: Fonts, Images, Icons, Subsystems and details, and Files sections after the token sections (`components/theme-editor/assets/`). Fonts are added in batches with read-back fields and one licence (with an optional licence file), edited and removed; images added, removed when unused and chosen as the preview image; any icon overridden with an SVG (tinted) or WebP (as drawn) or reset; author, licence, tags and the dark-mode flag edited; each subsystem renamed, described and given a thumbnail and page picture. Operations flush pending token saves first; a stale revision reloads the draft and says it was changed elsewhere
- New fonts appear in the font-family control and mark their weights in the font-weight control; new images appear in the image control
- Fixed: the font licence picker showed "Another licence" with nothing chosen and ignored the licence read from the font
- `help/theme-editor.md` covers the new sections and the install changes
- Tests: operations, uploads, font facts, file usage, and component tests for each section

#### Docs: Calliope Live Spec F

- Added Spec F (font and image upload, icon overrides, subsystem overrides and manifest details in the theme editor; fonts are read from the file and become WOFF2 at install)
- Spec F marked implemented and moved to `docs/developer/features/complete/`, with implementation notes for Specs G and H (custom CSS should save like `tokens.json`, with one named operation for the manifest's `customCSS` path; importing a `.qtap-theme` should extract it and reuse the draft copy path)
- `API.md` documents the draft manifest and file operations, the new draft detail fields, the error codes and the install result's `fontConversion` and `leftOut`; the tokens `PUT` takes only `{ revision, tokens }`
- `THEME_DEVELOPMENT.md` covers the editor's folders, what uses what, font conversion and what install leaves out
- `CLAUDE.md` names `fontkit` and `wawoff2` with their one importer each, and states that manifest edits are named draft operations and `bundleFileUsage` is the one source for served, unused and removable files
- Fixed the help page and changelog: only TrueType and OpenType fonts become WOFF2; WOFF is packed as is

#### Fix: a failed theme draft copy no longer holds its id (#226)

- `createDraftNow` (`lib/themes/drafts/service.ts`) removes the partial `Themes/<id>/` folder when any write fails, then rethrows. Before, the leftover folder never listed (no `theme.json`) but still counted as a taken id, so the next draft of that name got `-2` and the copied files stayed in Quilltap General
- Regression test: a copy whose second file write fails leaves no folder, and a retry gets the un-suffixed id

#### Docs: Calliope Live Spec E

- `help/theme-editor.md` covers the levels, sections, search, "Changed only", each type's control and the text form, following, dark values, density, primitives and undo
- `THEME_DEVELOPMENT.md`: keyword options, and what the editor can and cannot set
- `CLAUDE.md` Themes section: `lib/themes/engine/values/` is the one place a token value is parsed or formatted; the model and `engine/primitives.ts` are the one place a tokens document is edited
- Spec E marked implemented with implementation notes and moved to `features/complete/`

#### Themes: typed controls and editable primitives in the theme editor (Calliope Live, Spec E Stage 2)

- Every token type has its own control in the theme editor (`components/theme-editor/controls.tsx`): colour, length, radius (one value or each corner), shadow (layers with offsets, blur, spread, colour and inset), font family (ordered stack with the draft's fonts and system stacks, and a sample line), font weight (marks the weights the theme's font declares), keyword and font style (a choice of the allowed words), duration, transition (property, duration, easing and delay per item), opacity (field and slider, number or percent), blur, image (the draft's images or none), z-index, number and easing
- Each control has an "edit as text" form. A value its parser cannot read (a gradient, a data URI, a `calc()`) opens in the text form and is left as written until changed
- A value that follows a primitive or another token opens its controls on what it comes to; changing one gives the token a value of its own
- Primitives panel: add (name checked, starting value by type), rename (rewrites references), change type, set the value and a separate dark value, see what follows each, and remove behind a confirmation that lists the values that will take the primitive's value
- Tests: a control test per type, editor tests for the controls and the panel, and a walk that opens every row of each bundled theme and checks nothing is written

#### Themes: theme editor sections, search, undo and the density choice (Calliope Live, Spec E Stages 0–1)

- Theme engine value parsers (`lib/themes/engine/values/`): length and length lists (radius corners), blur, shadow, font stack, transition, duration, opacity, z-index, font weight and image, each with a formatter that round-trips what it accepts; anything else parses to null and is left as written
- The token type check moved to `lib/themes/engine/type-check.ts`, shared by validation and the editor; keyword tokens now carry `options` (text transform, link decoration, color scheme, scrollbar width, background attachment and repeat) and validation refuses any other word
- Primitive edits in `lib/themes/engine/primitives.ts`: add, set value and dark value, change type, rename (rewrites references) and remove (writes the value into its users)
- `GET /api/v1/theme-drafts/[id]` returns the draft's image files with their asset URLs; the draft serves every image it holds
- Theme editor: every settable token (666) laid out by level (Essentials, Components, Advanced) and registry group, with a section list, search across levels, "Changed only", the density choice, and undo/redo for the session (buttons and Ctrl/Cmd+Z). Rows follow or detach from primitives, set a dark value apart, and refuse a value that fails the type check. Rows read from an editor store and mount near the viewport, so an edit re-renders only its row

#### Docs: Calliope Live Spec E

- Added Spec E (typed controls for every theme token, editable primitives, the density choice, search and undo in the theme editor)

#### Themes: theme editor, drafts and live preview (Calliope Live, Spec D Stages 1–3)

- Theme drafts: a draft is the folder `Themes/<id>/` in Quilltap General holding an unpacked version 2 bundle; `lib/themes/drafts/` is the only code that knows the location. Drafts are created blank or as a copy of any installed or bundled theme, validated by the installed-bundle loader, and saved with a revision check (409 on a stale revision)
- New routes `GET`/`POST /api/v1/theme-drafts`, `GET`/`PUT`/`DELETE /api/v1/theme-drafts/[id]` and `POST /api/v1/theme-drafts/[id]?action=install`. The theme asset and font routes also serve a draft's files at the draft's exact version, uncached
- Installing a draft packs it and runs the ordinary bundle install, converts PNG, JPEG and GIF to WebP in the installed copy (the draft keeps its originals), registers the theme without a restart, and bumps the draft's patch version
- Theme editor tab (Calliope's Atelier, `/calliope`, "Design a theme" on the Appearance card): draft list, new/delete dialogs, colour token editing in light and dark with per-token contrast, name and description, autosave, install
- Live preview: the theme provider has a preview slot (`setPreview`) that shows a theme in place of the worn one without changing the stored preference; the Atelier compiles the unsaved tokens in the browser through `lib/themes/engine/client.ts`
- Fixed: a theme's custom CSS and icon overrides reached into nested elements wearing another theme (the Atelier panel, Appearance preview cards). Every descendant rule is now compiled inside `@scope ([data-theme="<id>"]) to ([data-theme]:not([data-theme="<id>"]))`, with the same specificity. The snapshot cascade reads `@scope`
- New `themes` realtime topic, published when a theme is installed; it refreshes theme and draft queries
- `.qtap` exports leave theme drafts out (`docStoreExportExclusion` in `lib/export/excluded-files.ts`: the `Themes` folder of Quilltap General and everything under it). Backups still carry them
- Docs: new `help/theme-editor.md`; drafts and contrast sections in `THEME_DEVELOPMENT.md`; Theme Drafts in `API.md`; Spec D moved to `features/complete/`

#### Themes: contrast checks (Calliope Live, Spec D Stage 0)

- Theme engine has a browser-safe entry point (`lib/themes/engine/client.ts`); a test walks its imports and fails on Node built-ins, PostCSS or the logger
- WCAG contrast check: `CONTRAST_PAIRS` (`lib/themes/registry/contrast.ts`, 57 foreground/background pairs, 4.5:1 for text and 3:1 for focus rings) measured by `checkContrast` in light and dark. Failures are validation warnings in `quilltap themes validate` and theme loading
- `scripts/check-theme-contrast.ts --check` runs in `npm run lint` against the default theme and the bundled themes, with an exception list at `themes/bundled/contrast-exceptions.json` (empty)
- Fixed 54 contrast failures by changing lightness only: default theme silent and wardrobe labels (light), template chips 1, 2 and 4, project badge text (dark); Art Deco, Madman's Box wardrobe badges; silent and wardrobe labels in Art Deco, Earl Grey, Great Estate, Old School and Rains; message, project, npm and tag badges in several themes; Madman's Box chip 3; Rains character, user-character, chat, tag and project badges and link colour (dark)

#### Docs: Calliope Live Spec D

- Added Spec D (contrast checks in the theme engine, theme drafts, and an editor tab with a live preview of colour tokens)

#### Themes: tools and published format (Calliope Live, Spec C Stage 4)

- Published JSON Schemas for both bundle documents, generated from the engine's Zod documents (`npm run generate:theme-schemas`): `public/schemas/qtap-theme.schema.json` (version 2 manifest) and the new `qtap-theme-tokens.schema.json`, which lists every registry token and choice. Bundles name them in `$schema`
- Added `docs/developer/THEME_TOKENS.md`, generated from the token registry (`npm run generate:theme-tokens-doc`). `scripts/check-theme-references.ts` fails lint while it or the schemas are stale
- `quilltap themes` validates, installs, updates and exports through the app's engine, bundled into `packages/quilltap/lib/theme-engine.generated.js` (`npm run build:cli-theme-engine`; lint checks it is current). Version 1 bundles are refused with the app's message. `validate` takes a bundle directory as well as a `.qtap-theme` file. `uninstall` and `export` refuse a theme id that is not a plain id. Removed `packages/quilltap/lib/theme-validation.js`
- `validateThemeBundle` reports an unreadable archive as an error instead of throwing
- create-quilltap-theme 3.0.0: scaffolds a version 2 bundle only (`theme.json`, `tokens.json`, `styles.css`, `README.md`) with `$schema` and `hooksVersion`; `--plugin` and the npm plugin templates are removed; unknown options are an error
- Added `docs/developer/THEME_DEVELOPMENT.md`, the version 2 authoring guide; removed `THEME_PLUGIN_DEVELOPMENT.md`. Updated the README, DEVELOPMENT.md, CLI.md, the CLI README, `help/themes.md` and the hook reference's note on scoping
- The theme menu's empty-state hint says "Install theme bundles", not "theme plugins"
- Moved the Calliope Live audit, Specs A, B and C, the fit report and the differences file to `docs/developer/features/complete/`
- Tests: CLI validate, install, export and uninstall against the bundled engine (bundled themes, v1 refusal, archive symlinks and escaping entries, icon overrides); the scaffolder's output validates with no warnings and names the current hook catalogue version

#### Themes: version 1 removed (Calliope Live, Spec C Stage 3)

- Version 2 is the only theme format loaded. A version 1 bundle found among the installed themes, or a theme a plugin declares, is recorded as refused (`lib/themes/refused.ts`) and never registered; nothing is deleted. The plugin itself still loads
- Install (file, URL, registry) refuses a version 1 bundle before anything is written, with the same message. Registry entries that state an earlier `formatVersion` are not offered
- The Appearance card lists refused themes ("Garments Left at the Door") with the message, a link to the Themes help page, and Uninstall for bundles. `DELETE /api/v1/themes/[id]` uninstalls a refused bundle; a plugin's refused theme is a 400
- If the stored theme is refused or missing, the app wears the default theme and shows one notice
- `GET /api/v1/themes` returns `refused` and `stats.refused`; the Almanack reports the refused count in place of "With CSS Overrides"
- The default theme injects no CSS; `_theme-defaults.css` and `_variables.css` carry its values
- Removed: `ThemeTokensSchema`, `DEFAULT_THEME_TOKENS`, `themeTokensToCSS`, `mergeThemeTokens`, the version 1 font-face and icon-override generators, every version 1 branch, the plugin theme registration code, and `scripts/convert-theme-v1.ts`, `convert-theme-to-module.ts`, `convert-plugin-themes-to-bundles.sh`. Version suffixes dropped from names (`exportThemeAsBundle`, `theme-bundle.ts`)
- Removed the 12 internal registry tokens nothing read: `--qt-auth-page-bg`, `--qt-footer-bg`, `--qt-input-placeholder`, `--qt-sidebar-fg`, `--qt-sidebar-muted`, `--qt-tab-gap`, `--qt-left-sidebar-{min-width,max-width,footer-height,item-gap,overlay-bg,overlay-z}`. Density now covers 25 sizing tokens (three of the 28 were among them)
- `scripts/check-theme-hooks.ts` fails on any off-catalogue selector in a bundled theme; loading an installed theme logs the same findings as warnings
- Bundle extraction and asset serving share the app's path rules; the themes index is rebuilt from the installed bundles when it is unreadable
- Re-recorded the theme snapshot fixtures for the removed tokens; no other resolved value changed
- Tests: refusal at install, at load and as a plugin theme; refused themes give the injector nothing; the asset route serves only the served set
- create-quilltap-theme: templates drop the removed tokens. theme-storybook: regenerated CSS

#### Themes: bundled themes refined (Calliope Live, Spec C Stage 2)

- The six bundled themes use plain, typed primitives (`brass`, `walnut`, `text-muted`, `red-deep`) with a `dark` value where the modes differ; recurring literal colours are primitives too. earl-grey and rains share primitive names
- Semantic colour families are anchored to the primitives, and overrides that reproduce them are gone. A dropped override whose value differed by ΔE ≤ 0.02 (OKLab) is listed in the differences file with its ΔE
- Hand-written rules replaced by tokens the app already reads: colour scheme, text selection, scrollbars, focus ring, primary button, badge and alert colours, radii, heading font and letter-spacing, footer link, input focus border. madmans-box's homepage glow is `--qt-page-background-image`
- New tokens: `--qt-page-background-texture` and `--qt-page-background-texture-opacity` (a tiling texture over the page background, hidden with it under a story background); `--qt-thinking-duration` and `--qt-thinking-origin`. `--qt-scrollbar-width` defaults to `thin`, which the default theme already rendered
- Smoothed text and smooth scrolling apply to every theme from `_base.css`
- The heading tokens style `.qt-page-title`, `.qt-section-title`, `.qt-homepage-section-title` and `.qt-text-section`. No change in the default theme
- Removed the themes' dead selectors (classes no markup uses), reduced-motion resets, `*` transitions and attribute-substring stand-ins; what remains targets catalogued hooks only. `scripts/check-theme-hooks.ts` reports all six clean
- Catalogued as hooks: `qt-text-brand`, `qt-font-brand`, `qt-spinner`, `qt-thinking-indicator`, `qt-diagram`, the six category badges, `qt-empty-state-title`, `qt-wikilink` (state `qt-wikilink-broken`), `qt-file-preview-panel`, `qt-participant-turn-dot`
- Decision 1: earl-grey and rains set `--theme-font-sans` / `-serif` / `-mono` to the stacks they always named, so earl-grey renders in Rethink Sans and rains' code in Fira Code (rains' chat user font was already Nunito Sans)
- New token `--qt-body-font-weight` (root font-weight, optional); rains sets 300, as its version 1 root rule did
- The root `scrollbar-color` falls back to a transparent track when a theme sets a thumb and no track; earl-grey and rains had dropped to the browser's scrollbar
- art-deco and great-estate give tabs (and the button inside a workspace tab), the sidebar items and profile, the settings rail, collapsible card headers and chips the tracked capitals their version 1 bare `button` rule gave; art-deco, great-estate and madmans-box set card and dialog titles in the heading face, and draw the character header's rule in the card border colour, as their `[class*="card"]` rule did
- art-deco, great-estate and madmans-box scrollbars take the theme's colours in Chromium too; version 1 coloured them only through `::-webkit-scrollbar`, which Chromium ignores once `scrollbar-width` is set
- Custom CSS before → after (bytes): art-deco 3063 → 1261, earl-grey 6438 → 1537, great-estate 4040 → 1732, madmans-box 4608 → 2407, old-school 1462 → none, rains 7327 → 2037
- Re-recorded the theme snapshot fixtures; every rendered change is in `calliope-live-spec-c-differences.md`
- theme-storybook: regenerated CSS

#### Themes: bundled themes converted to version 2 (Calliope Live, Spec C Stage 1)

- The six bundled themes (art-deco, earl-grey, great-estate, madmans-box, old-school, rains) are now version 2 bundles, version 2.0.0, written by `scripts/convert-theme-v1.ts` with no hand edits. Each bundle has a `fonts/OFL.txt` with its families' copyright lines as the font files state them (earl-grey's previous file named the wrong holder and year; rains' lacked Nunito Sans)
- Re-recorded the theme snapshot fixtures. No resolved value changed: private names now appear as `--p-*`, names nothing reads are gone, and some values are re-spelt (`hsl(… / a)` as the equal `color-mix(…, transparent)`), including in the default theme, whose fixtures predated that change in the app CSS
- The theme picker's cards show the font a theme's headings actually render in (its resolved `--qt-heading-font`), not its `fontSerif` token; swatch colours are unchanged
- The version 1 loader test uses its own fixture, `__tests__/fixtures/themes/v1-sample/`, now that no bundled theme is version 1
- old-school now uses the app's keyboard focus ring (2px solid in `--qt-focus-ring-color`, 2px offset) instead of the browser's default; version 2 turns `features.focusRing` on and old-school has no focus rule of its own. The other five keep their own rules
- The theme preview dialog renders from the compiled theme, so it now matches the live app. One known gap: rains' sample shows 8px cards and 12px badges (the app shows 12px and 24px), because its radii are set as root overrides, which the preview's nested container re-applies from `--theme-radius-*`
- Bundle asset URLs carry `?v=<theme version>`
- `scripts/convert-theme-v1.ts` takes `--from <dir>` to read version 1 bundles from somewhere other than `themes/bundled`

#### Themes: migration baseline and tools (Calliope Live, Spec C Stage 0)

- Added the theme probe, `scripts/theme-probe/`: a dependency-free page function that records computed styles (colour, background, border, font, padding, gap, shadow, outline, opacity, transition, animation, filters, scrollbar, `color-scheme`, plus `::before`, `::after`, `::selection`) for `html`, `body`, bare `h1`–`h3` and the first visible element of every catalogued hook, variant value and state, with match counts; and a Playwright driver (`run.ts run` / `compare`) that runs it over seven pages per theme and mode and saves screenshots. Playwright is not a repo dependency; results go to the git-ignored `.theme-probe/`
- Recorded the version 1 baseline on V4test (7 themes × 2 modes × 7 pages, outside the tree). Re-probing the default theme afterwards differs on none of its 14 pages
- Added `scripts/convert-theme-v1.ts` (removed again in Stage 3): converts a bundled version 1 theme to version 2 from what it resolves to, with private names as primitives, unread names dropped and listed, rules moved to custom CSS without the theme id, density set to `comfortable`, version 2.0.0 and `hooksVersion`. It validates its output with the engine and compares the root cascade with the version 1 theme's. All six bundled themes convert with no changed value (output not yet written into `themes/bundled/`)
- Font licences are read from each font file's name table: every font in the six bundles is SIL OFL 1.1. The converter writes one `fonts/OFL.txt` per bundle with each family's copyright line as the file states it
- Version 2 manifests accept `hooksVersion` (integer, optional). A theme behind the hook catalogue gets a load-time warning naming any removed hook its custom CSS still uses (`removedHooksUsed` in `lib/themes/hooks/lint.ts`)
- `--qt-button-transition`, `--qt-card-transition` and `--qt-app-header-blur` no longer change with `density`; it keeps the 28 sizing tokens. No version 1 theme or the default theme is affected
- The snapshot harness applies a version 2 theme's choice and feature attributes to `<html>` (`v2RootAttributes`), as `applyThemeToDom` does
- Added `docs/developer/features/calliope-live-spec-c-differences.md`, empty until a stage changes how a theme renders
- theme-storybook 1.0.121: regenerated CSS

#### Dependencies: npm update across root, packages and plugins

- Ran `npm update -S` in the root project, every package and every plugin. Notable bumps: `better-sqlite3-multiple-ciphers` 13.1.1, `openai` 7.57, `@anthropic-ai/sdk` 1.8, `@openrouter/sdk` 1.5.103, `eslint` 10.15, `storybook` 10.6.7, `ws` 8.23; patch bumps to `tar`, `postcss`, `dompurify`, `croner`, `@napi-rs/canvas`, `@testing-library/user-event`
- Plugins and plugin-utils now require `@quilltap/plugin-types` ^2.11.0; the root and plugins require `@quilltap/plugin-utils` ^2.7.6
- postcss 8.5.33 types `Declaration.important` as `boolean | undefined`; the theme snapshot cascade (`lib/themes/snapshot/cascade.ts`) now coerces it
- plugin-utils 2.7.6, theme-storybook 1.0.120; patch bumps to all 15 plugins (`package.json` and `manifest.json`), rebuilt

#### Themes: version 2 theme document (Calliope Live, Spec A Stage 3)

- Added the version 2 theme format (`theme.json` with `formatVersion: 2`): `tokens.json` holds author-named primitives (emitted as `--p-<name>`), overrides of registry tokens (one value, or light and dark) and choices; custom CSS is written without the theme id. `extendsTheme` is not part of version 2
- Added the theme engine, `lib/themes/engine/` (pure): Zod schemas for both files; validation (registry token and choice names with nearest-name suggestions, `var()` references, type checks, reference cycles in both modes, every referenced file present, app icon names, subsystem ids, font licences); `resolveTheme` with per-value provenance; `emitThemeCss`; `scopeThemeCss` (PostCSS: prefixes selectors with `[data-theme="<id>"]`, prefixes keyframe names, keeps `@media` / `@supports` / `@container` / `@layer`, refuses other at-rules); `url()` limited to bundle images and `data:image` URIs, rewritten to the asset route with the theme version
- `lib/themes/v2-bundle.ts` reads a bundle directory, validates and compiles it. `QtapThemeManifestSchema` is a union on `formatVersion`; version 1 bundles load as before. Install, load, registration and export handle both; a version 2 theme exports as installed
- `?action=tokens` returns, for a version 2 theme, its compiled CSS, choices and features instead of version 1 tokens. The theme provider injects that CSS as it is and sets `data-qt-<choice>` and the feature attributes on `<html>`; the theme picker's swatches and heading font come from the compiled theme; the Appearance preview renders a version 2 theme in a container carrying its `data-theme` (`qt-theme-preview-surface`)
- `_theme-defaults.css` also declares the semantic defaults on `[data-theme]` elements and re-declares Tailwind's `--color-*` / `--radius-*` / `--font-*` map on `[data-theme]:not(:root)`, so a theme previewed inside another starts from the defaults; no root value changes
- `postcss` moved to `dependencies` and, with its dependencies, into `outputFileTracingIncludes`: `server.ts` and the WebSocket entries reach the theme engine with packages external
- Added the fixture theme `__tests__/fixtures/themes/v2-sample/` and tests: every schema and CSS rejection, provenance, emitted and scoped CSS snapshots, a snapshot-harness run over the fixture (overridden tokens change, density applies, the rest keeps its default), and the loader round trip (validate, install, register, export) beside a version 1 bundle

#### Themes: semantic tier widened (Calliope Live, Spec A Stage 2)

- The semantic `--theme-*` tokens (colours, sidebar colours, radii, type and spacing scales, effects) are now in the registry and generated into `app/styles/_theme-defaults.css`, which replaces the hand-written `:root` / `.dark` blocks in `globals.css`. `DEFAULT_THEME_TOKENS` is read from the registry; the two had no disagreements
- Added semantic families, and re-expressed their component tokens through them: category palette (17 badge categories, colour + foreground, one tint), status palette (alert colour + foreground per status, fill and edge strengths), chat surfaces (assistant, Staff, and an accent + label per message kind), roleplay text, terminal palette, overlay scrim, and hover shade/tint. 96 tokens
- Added app-owned rules in `_base.css`: `::selection`, `color-scheme`, `scrollbar-width` / `scrollbar-color` (in `@layer base`); WebKit scrollbar styling, a `:focus-visible` ring and a page background image behind `data-qt-scrollbar`, `data-qt-focus-ring` and `data-qt-page-background`, which `applyThemeToDom` now sets on request. The default theme's `::selection` rule became the token defaults
- Added optional hooks (read with a fallback, never declared): heading weight, letter spacing, transform and colour on `.qt-heading-*`; letter spacing and transform on `.qt-button`. Added `--qt-dialog-border-width`
- Added the `density` choice: 31 tokens take a `comfortable` value under `[data-theme][data-qt-density="comfortable"]`; `compact` is the existing defaults. Nothing sets the attribute yet
- Registry: `optional` and `byChoice` on tokens, `sheet` on groups, choices in `lib/themes/registry/choices.ts`
- Added `lib/themes/color/` (CSS colour evaluation, OKLab difference), checked against Chrome on every colour in the fixtures. The theme snapshot now compares colours by rendered 8-bit RGBA, so an equal formula is not a change; `scripts/theme-snapshot.ts --add` records new names without touching recorded values
- No resolved value changed in any of the fourteen theme/mode fixtures; an in-browser comparison of 5,278 computed properties per run (headings, buttons, dialog, inputs, card, selection, root, shell) found no difference in any theme or mode
- Added the fit report, `docs/developer/features/calliope-live-spec-a-fit.md`, and `scripts/theme-fit-report.ts`, which generates its tables
- `scripts/check-css-vars.mjs` now also checks untracked, non-ignored files, so a new stylesheet is checked before it is staged
- theme-storybook 1.0.119: regenerated CSS

#### Themes: token registry generates the variable defaults (Calliope Live, Spec A Stage 1)

- Added the theme token registry in `lib/themes/registry/`: 518 tokens in 36 groups (one file per group), each with tier, type, group, label, default, optional dark default and visibility, plus lookups by name and by group
- `app/styles/qt-components/_variables.css` is now generated from it (`npm run generate:theme-variables`); `npm run lint` runs `scripts/check-theme-variables.ts`, which fails when the file and the registry disagree. Same selectors and specificity as before
- Moved the hand-written rules from `_variables.css` (root baseline, `::selection`, reduced motion) unchanged to `app/styles/qt-components/_base.css`, imported right after it
- Declared 13 hook variables the app read only through `var(--hook, fallback)` (the copy-button set, `--qt-thinking-duration` / `-origin`, `--qt-workspace-accent`, `--qt-workspace-tab-active-fg`), each defaulting to its fallback. `--qt-badge-secondary-border` is read with no fallback and was left undeclared
- Marked the 12 variables nothing in the app reads as `internal`; they stay because bundled themes still set them
- Dropped 22 dark-block declarations that repeated the shared value
- Theme snapshot: no existing value changed in any theme or mode; the fixtures gained only the 13 hooks
- theme-storybook 1.0.119: regenerated CSS

#### Themes: resolved-variable snapshot (Calliope Live, Spec A Stage 0)

- Added `scripts/theme-snapshot.ts` (`--check` to compare): compiles `app/globals.css` with Tailwind's compiler and source scan, applies each theme's injected CSS, and records what every custom property resolves to on `<html>` for the default theme and the six bundled themes in light and dark
- The resolver is `lib/themes/snapshot/` (cascade layers, specificity, order, `!important`, CSS nesting, `@supports` for the conditions Tailwind writes, `@property` initial values, recursive `var()` with fallbacks; cycles and unresolvable references are reported). Tailwind's own default theme variables and `--tw-*` internals are used for resolution but left out of the output
- Added the fourteen fixtures under `__tests__/unit/lib/themes/fixtures/snapshots/` and a test that recomputes and compares them; checked against Chrome's computed styles for all fourteen
- Confirmed that the font stacks in a bundle's `tokens.json` never take effect (recorded in the audit). earl-grey and rains render system fonts in the UI because they do not re-declare `--theme-font-*` in `styles.css`. Not fixed here

#### Themes: structural hook catalogue (Calliope Live, Spec B)

- Added the theme hook catalogue in `lib/themes/hooks/`: 156 `qt-*` classes, with the data attributes and states a theme may select on, version 1
- Added `npm run generate:theme-hooks-doc`, which writes `docs/developer/THEME_HOOKS.md`; `npm run lint` now runs `scripts/check-theme-hooks.ts`, which fails when a catalogued hook leaves the markup, a literal variant value is not listed, or the reference doc is stale, and reports (without failing) the bundled themes' selectors that target something other than a hook
- Added hooks: home cards carry `data-section`, plus `qt-homepage-row`, `qt-homepage-empty`, `qt-homepage-welcome`; rail items carry `data-nav`, popouts `qt-left-sidebar-popout`; `<main>` is `qt-app-content`, its scroll area `qt-app-scroll`; workspace pane chrome and tab panes carry `data-pane`, tabs and tab panes `data-tab-kind`
- Added Salon hooks: message rows carry `data-role` (`user`, `assistant`, `staff`, `tool`) and Staff rows and announcement chips `data-staff`; `qt-chat-tool-call` with `data-tool`, `qt-chat-pending-tools`, `qt-chat-message-streaming`, `qt-chat-avatar-carried`; the shared avatar box is `qt-avatar-image`
- Added character page hooks: `qt-character-page`, `-header`, `-avatar`, `-identity`, `-tags`, `-stats`, `-actions`, `-archived-banner`; field sections are `qt-section-card` with `data-section`, `-header` and `-body`
- Added settings hooks: rail items carry `data-group`, settings cards `data-card`
- The left rail now marks the item for the focused pane's active tab with `aria-current="page"` (it had no active indication); the themes and quick-hide buttons carry `aria-expanded`
- Changed dialogs: `BaseModal` always applies `qt-dialog-body` / `qt-dialog-footer`, which now carry no styling; the default padding and footer look moved to `qt-dialog-body-default` / `qt-dialog-footer-default`, applied when the caller passes no classes of its own. Callers that relied on the old classes now name the `-default` ones. The close button is `qt-dialog-close`
- Removed great-estate's `[data-role="assistant"]` / `[data-role="user"]` border rules, which had never matched and would have started to (theme 1.0.13)
- `SectionCard`'s `anchor` prop is now required and typed from the catalogue's list of character-page sections; the seven cards that had none (Facts, Dossier, and the five Chat Defaults cards) now have one
- theme-storybook 1.0.118: regenerated CSS and the Dialogs story for the dialog change

#### Docs: feature spec for Calliope Live

- Added pre-spec for Calliope Live, an in-app theme editor and theme overhaul for Quilltap
- Added the Phase 0a audit of the theme system (`calliope-live-audit.md`, with the variable-by-theme table as a CSV): 505 component variables, how each bundled theme uses them, the hand-written rules, assets, and structural hooks
- Added Spec A (token registry and bundle format v2) and Spec B (structural hook catalogue), and linked all three from the proposal
- Added Spec C (migrate the six bundled themes to version 2, retire version 1, move the CLI, scaffolder and JSON Schema to the new format)
