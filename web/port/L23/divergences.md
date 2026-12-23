# L23 — Settings: chat, memory, the Concierge and the system: what the census still lists, and why

Each line is one the census prints for L23 (`npx tsx scripts/port-census.ts L23`), with its reason (spec 2 §5.9).

Two proofs are named below. **The record** is `web/e2e/l23/react-record.json`: the accessible outline of every card, and of its dialogs and other states, as React draws it, to which `cards.spec.ts` and `states.spec.ts` hold both UIs word for word; the name after it is the entry that holds the words. **The template** is the Angular file that holds the same words, for what is on screen only for a moment.

## Written elsewhere, or through a variable

- `api: /api/v1/settings/text-replacements` — the address is `TEXT_REPLACEMENT_RULES_URL` in `web/src/app/data/text-replacement-rules.ts`, where the editors’ typeaheads can share it; `chat/text-replacement-card.spec.ts` sees it asked.
- `key: write settings.brahmaConsole` — written by `injectInstanceSetting` and `qt-instance-number-setting` (`shared/`), which take the key from the card, so the census sees no literal write; the card reads it as `queryKeys.settings.brahmaConsole`.
- `key: write settings.calliope` — written by `injectInstanceSetting` and `qt-instance-number-setting` (`shared/`), which take the key from the card, so the census sees no literal write; the card reads it as `queryKeys.settings.calliope`.
- `key: write settings.history` — written by `injectInstanceSetting` and `qt-instance-number-setting` (`shared/`), which take the key from the card, so the census sees no literal write; the card reads it as `queryKeys.settings.history`.
- `string: Connection profiles could not be loaded` — said by the page, not by a card: lane L21’s `web/src/app/surfaces/settings/chat-settings-state.ts` loads the three lists.
- `string: Embedding profiles could not be loaded` — said by the page, not by a card: lane L21’s `web/src/app/surfaces/settings/chat-settings-state.ts` loads the three lists.
- `string: Image profiles could not be loaded` — said by the page, not by a card: lane L21’s `web/src/app/surfaces/settings/chat-settings-state.ts` loads the three lists.

## Given to a component as an attribute

React writes these as a prop in an expression or as text; the Angular template passes them as a plain attribute (`label="…"`, `heading="…"`), which the census does not read.

- `string: Consult past conversations every turn` — the same words; the record, `memory-recall`.
- `string: Enable Agent Mode by Default` — the same words; the record, `agent-mode`.
- `string: Enable Logging` — the same words; the record, `llm-logging`.
- `string: Enable Story Backgrounds` — the same words; the record, `story-backgrounds`.
- `string: Follow the threads between memories` — the same words; the record, `memory-recall`.
- `string: Portraits from the Wardrobe Tools` — the same words; the record, `wardrobe-images`.
- `string: Run at most` — the same words; the record, `chat-parallel-calls`.
- `string: Send the model at most` — the same words; the record, `character-generation`.
- `string: Show thinking by default` — the same words; the record, `thinking-display`.
- `string: Start New Chats in Composition Mode` — the same words; the record, `composition-mode`.
- `string: Start collapsed` — the same words; the record, `thinking-display`.

## The same characters, written differently

React writes these with an HTML entity and the census compares the source as written. The Angular template’s entities are decoded, so the same sentence reads as another. A fragment of one or two characters is a piece of a longer sentence that React breaks round a value.

- `string: &ldquo;` — the same words; the template, `system/chat-parallel-calls-card.ts`.
- `string: &ldquo;curly quotes&rdquo;` — the same words; the record, `smart-typography`.
- `string: &mdash; an explicit value on a chat wins over an explicit value on a character, which in turn wins over these global defaults.` — the same words; the record, `core-whisper`.
- `string: &middot;` — the same words; the template, `memory/memory-cap-settings.ts`.
- `string: &ndash;` — the same words; the template, `shared/instance-number-setting.ts`.
- `string: &quot;` — the same words; the template, `chat/smart-typography-card.ts`.
- `string: &rdquo; (` — the same words; the template, `system/chat-parallel-calls-card.ts`.
- `string: , where the Commonplace Book draws the &ldquo;relevant past conversations&rdquo; it offers a character before their turn. Run this to seed those files for older chats, or to repair them after a format change. Nothing is deleted that isn&rsquo;t replaced; the work runs in the background, so you may close this tab and come back whenever.` — the same words; the record, `conversation-summaries-regenerate`.
- `string: A character&rsquo;s notes about` — the same words; the record, `memory-extraction-grain`.
- `string: A conversation left to gather dust accumulates a surprising amount of behind-the-scenes paraphernalia — compression caches, pre-rendered pages, the models&rsquo; own scratch-work. Once a chat has gone this many days without anyone actually speaking in it, Quilltap&rsquo;s nightly housekeeping quietly tidies that working data away. The conversation itself — every word anyone said — remains exactly as you left it, and the tidied bits are rebuilt the moment you take up the thread again.` — the same words; the record, `data-retention`.
- `string: A generous budget only helps a Console that is making headway. Should it fall to asking the same question twice over, Quilltap notices the engine chasing its own tail and calls a halt regardless of this figure &mdash; so raising the ceiling never lets a truly stuck search run on and on.` — the same words; the record, `brahma-console`.
- `string: A soft cap: nothing is cut when a file runs long, but the prompt&rsquo;s overall ceiling may trim it.` — the same words; the record, `running-history`.
- `string: A telephone&apos;s keyboard keeps no Shift key handy, so while this is ticked (the default) Return begins a fresh line in chat mode and the Send button dispatches the message. Untick it and Return sends at once, as on a desk-bound typewriter. Keyboards with a mouse or trackpad are unaffected. Saved in this browser only.` — the same words; the record, `composition-mode`.
- `string: Applies to the whole establishment — there is no per-chat dial. Announcements from the Staff don&rsquo;t count as activity; only you and your characters do.` — the same words; the record, `data-retention`.
- `string: Ask Calliope for a new look and she works it out a step at a time &mdash; reading the draft, looking up a token, measuring a contrast, setting down a proposal &mdash; each a` — the same words; the record, `calliope`.
- `string: Auto-lock requires a passphrase to be set. Without one, there is nothing to lock behind, rather like installing a deadbolt on a door that has no frame. Set a passphrase under &ldquo;Encryption Passphrase&rdquo; above, then return here.` — the same words; the template, `system/auto-lock-card.ts`.
- `string: Calliope&rsquo;s engine` — the same words; the record, `calliope`.
- `string: Choose which image generation profile to use for creating story backgrounds. A chat&apos;s own image profile is used first, then its project&apos;s default image profile. If neither is set, this one is used, then your default profile.` — the same words; the record, `story-backgrounds`.
- `string: Consulting the archivist&hellip;` — the same words; the template, `system/running-history-card.ts`.
- `string: Consulting the list of forbidden phrases&hellip;` — the same words; the template, `system/taboo-card.ts`.
- `string: Consulting the muse&hellip;` — the same words; the template, `system/calliope-card.ts`.
- `string: Consulting the switchboard&hellip;` — the same words; the template, `system/web-search-card.ts`.
- `string: Custom templates you&apos;ve created for your roleplay sessions.` — the same words; the record, `roleplay-templates`.
- `string: Different open &amp; close` — the same words; the record, `roleplay-templates: a new template`.
- `string: Each chat&rsquo;s own profile` — the same words; the record, `running-history`.
- `string: Each tool use counts as one &quot;turn&quot; toward the maximum` — the same words; the record, `agent-mode`.
- `string: Enable Aurora&apos;s Core whisper` — the same words; the record, `core-whisper`.
- `string: How many of a character&apos;s own turns may pass between offerings. Lower is more attentive; higher is more spacious.` — the same words; the record, `core-whisper`.
- `string: How narration and action text is marked in this template&apos;s formatting &mdash; or, as in a proper novel, not marked at all.` — the same words; the record, `roleplay-templates: a new template`.
- `string: Impersonated lines in the character&apos;s own words` — the same words; the record, `composer-spellcheck`.
- `string: In the course of a conversation the house runs a number of small errands that have no need to wait upon one another: the several things a character looks up in a single breath, the notes taken for each person&rsquo;s memory once a turn has closed, and the tidying that follows a fresh summary. This dial sets how many such errands may be abroad at once. The characters themselves still speak strictly in turn; nothing here hurries one of them past another.` — the same words; the record, `chat-parallel-calls`.
- `string: Keep inactive chats&rsquo; working data for` — the same words; the record, `data-retention`.
- `string: Let pictures drawn at the Concierge&apos;s uncensored desk onto the walls. With this off, they are kept in the back room. Pictures painted before Quilltap 4.14 carry no record of which desk drew them; those are left out only when a chat they belong to is Unmoderated or was flagged — a guess, and an imperfect one.` — the same words; the record, `dynamic-backgrounds`.
- `string: Loading Console settings&hellip;` — the same words; the template, `system/brahma-console-card.ts`.
- `string: Loading backfill status&hellip;` — the same words; the template, `memory/memory-backfill-card.ts`.
- `string: Loading character-generation settings&hellip;` — the same words; the template, `system/character-generation-card.ts`.
- `string: Loading extraction limits&hellip;` — the same words; the template, `memory/memory-extraction-limits.ts`.
- `string: Loading extraction settings&hellip;` — the same words; the template, `memory/memory-extraction-grain-card.ts`.
- `string: Loading maintenance settings&hellip;` — the same words; the template, `memory/memory-maintenance-card.ts`.
- `string: Loading parallel-call settings&hellip;` — the same words; the template, `system/chat-parallel-calls-card.ts`.
- `string: Loading recall settings&hellip;` — the same words; the template, `memory/memory-recall-card.ts`.
- `string: Loading retention settings&hellip;` — the same words; the template, `system/data-retention-card.ts`.
- `string: New chats reveal a thinking model&apos;s reasoning in the bubble. Reasoning is always captured and stored either way — this only governs whether it is shown, and it is never sent back to any model.` — the same words; the record, `thinking-display`.
- `string: No profile is marked uncensored-compatible yet, so the desk has no one to send for. Tick &ldquo;Uncensored-compatible&rdquo; on a` — the same words; the record, `uncensored-desk`.
- `string: No vision-capable profiles found. Edit a connection profile and enable &ldquo;Supports image attachments&rdquo;, or create a new one.` — the same words; the record, `image-description`.
- `string: None &mdash; plain prose` — the same words; the record, `roleplay-templates: a new template`.
- `string: Nothing forbidden yet &mdash; every tongue in the house runs free.` — the same words; the record, `taboo: nothing forbidden`.
- `string: Now and again, before a character takes the floor, Aurora pauses by the workbench and sets the character&apos;s own plumb line into their hand &mdash; whatever they have filed in their vault under` — the same words; the record, `core-whisper`.
- `string: One phrase at a time &mdash; commas are perfectly welcome inside a phrase, so they cannot serve as separators. Press Enter or use Add.` — the same words; the record, `taboo`.
- `string: One round of the household staff tends each character&rsquo;s memories, in a fixed order: repetitions are folded together, related notes are consolidated into digests, anything over the cap goes to the archive, and superseded archive notes past their retention are let go. Archived notes are not lost: they stay on the shelf, still guard against repeats, and return to active duty if the world asks for them again.` — the same words; the record, `memory-maintenance`.
- `string: Open Pascal&rsquo;s Workbench` — the same words; the record, `custom-tools`.
- `string: Opening the ledger&hellip;` — the same words; the template, `memory/memory-maintenance-ledger.ts`.
- `string: Permanently delete all your data including characters (the ones you play among them), chats, files and API keys. This action cannot be undone. The database safety copies in the instance&apos;s data/backups folder are left where they are; remove that folder by hand if nothing at all should remain.` — the same words; the record, `delete-all-data`.
- `string: Permits Pascal to lay your own contrivances upon the baize, where any model at the table may reach for one of its own accord, and posts the little button in the composer&apos;s gutter for when you&apos;d rather call the play yourself. Unchecked, the croupier sweeps the lot out of sight: no model is offered them, the gutter button retires, and your contraptions wait — undisturbed and entirely intact — until you see fit to invite them back.` — the same words; the record, `custom-tools`.
- `string: Phrases the household has agreed never to utter &mdash; strike the tired ones from every tongue in the establishment. Each entry is forbidden outright: not merely word for word, but in every inflection, rewording, and near-variant of the same weary formula. Characters are told to say what they actually mean instead, in plain and particular words, and are under strict instruction never to mention the list itself.` — the same words; the record, `taboo`.
- `string: Put a knotty question to the Brahma Console &mdash; &ldquo;where in the ledgers is such-and-such buried?&rdquo; &mdash; and it sets about the search one step at a time: a query here, a document read there, each a` — the same words; the record, `brahma-console`.
- `string: Re-mirrors every summarised conversation into each participant&rsquo;s vault under` — the same words; the record, `conversation-summaries-regenerate`.
- `string: Run maintenance&hellip;` — the same words; the record, `memory-maintenance`.
- `string: Same open &amp; close` — the same words; the record, `roleplay-templates: a new template`.
- `string: Should a local Ollama or llama.cpp engine be up and answering, hand it the background chores ahead of the provider&apos;s cheapest model` — the same words; the record, `cheap-llm`.
- `string: Some older memories may not carry an embedding &mdash; usually because the pre-write gate fell back to a keyword check when the embedding provider was briefly unavailable, or because the memory was imported before the gate became embedding-aware. Such memories can&rsquo;t be found by semantic search and are invisible to the deduplication gate, which lets phrase-variants accumulate. Running the backfill enqueues an embedding job for each of them so they rejoin the fold.` — the same words; the record, `memory-backfill`.
- `string: Straight quotes also match curly ones (&quot; and &ldquo;&hellip;&rdquo; alike)` — the same words; the record, `roleplay-templates: every kind of delimiter`.
- `string: The clock every chat keeps unless it names a zone of its own: message timestamps, the dates the Commonplace Book reckons by, and exported transcripts. Leave it empty and the house falls back upon the server&rsquo;s own clock.` — the same words; the record, `time-zone`.
- `string: The master switch. When off, no Core whispers fire anywhere &mdash; regardless of per-chat or per-character overrides.` — the same words; the record, `core-whisper`.
- `string: The model that reads the day&rsquo;s conversations for each history, drafts a closed scene&rsquo;s items, and proposes changes to the standing facts. Left to its own devices, each conversation is read by its own main engine.` — the same words; the record, `running-history`.
- `string: Want the warning badges but never an uncensored model? Set your chats to Locked, or leave every desk profile on auto-detect and untick &ldquo;Uncensored-compatible&rdquo; on every profile, so there is no one for the Concierge to send for.` — the same words; the record, `uncensored-desk`.
- `string: Whatever no delimiter lays claim to. Give it a style of its own and it is dressed accordingly &mdash; italic narration, say, for a template whose narration wears no marks.` — the same words; the record, `roleplay-templates: a new template`.
- `string: When Aurora sets the AI Wizard to drafting a character, refines one from memories and instructions, or summons one from lore, the work is a long queue of separate errands to the model — one for each field, each scenario, each system prompt, the wardrobe, and so forth. None of them waits upon another&rsquo;s answer, so several may be dispatched at once and the whole affair concluded a good deal sooner. This dial sets how many are abroad at any one moment.` — the same words; the record, `character-generation`.
- `string: When a character files away something true only inside a particular project or story, that memory shouldn&rsquo;t come wandering into an unrelated conversation. This setting decides what becomes of such a memory when it tries to surface in a chat belonging to a different project.` — the same words; the record, `memory-recall`.
- `string: When a character runs up a new garment with the wardrobe tools, or alters one&apos;s look, send it round to the artist for a portrait. Each sitting is a paid commission, which is why the door stays shut until you open it.` — the same words; the record, `wardrobe-images`.
- `string: When a character&apos;s reply rests on their recollections or a lookup (a web search, a peek back through the conversation, or a document read), a swift second reader checks the reply for contradictions before it lands. Should something ring false, the character is asked to stand by their words or amend them — and every checked reply wears a small mark you can hover for the particulars. This adds a round-trip or two per qualifying turn, so it arrives switched off; enable it here, or for a particular project or chat.` — the same words; the record, `answer-confirmation`.
- `string: When the parlour falls quiet at the close of a reply, this whisks you down to the very last word. Left unchecked (the default), the Salon holds its position so a lengthy soliloquy can&apos;t spirit your place away mid-read; a discreet &ldquo;jump to latest&rdquo; button appears whenever you&apos;ve wandered up the page. Sending a message of your own, and first opening a chat, always settle you at the bottom regardless.` — the same words; the record, `auto-scroll`.
- `string: When you have taken a character&apos;s seat with the Impersonate button, your draft may be handed first to that character — their own model, their own voice — and returned for your inspection before a syllable reaches the room. Nothing posts until you say so. Speaking as yourself is untouched, as are sends that carry only attachments or tool results.` — the same words; the record, `composer-spellcheck`.
- `string: Which artist draws the garments. Pick a desk that will not balk at the odd corset; the Concierge&apos;s uncensored desk stands in if it does.` — the same words; the record, `wardrobe-images`.
- `string: Wipes every memory linked to a conversation and re-runs the current extraction pipeline against the chat history. Manual memories that aren&rsquo;t tied to a chat are left alone. Memories whose chat has already been deleted are removed too. The work runs in the background; close this tab and come back whenever.` — the same words; the record, `memory-regenerate`.
- `string: and at least two letters to search emoji by name. The toolbar&apos;s emoji button works either way.` — the same words; the record, `composer-spellcheck`.
- `string: and he consults the ledgers on whichever engine is named here. A project may name an engine of its own on its Prospero page, which takes precedence within that project&rsquo;s chats; should the chosen profile be dismissed from service, Brahma quietly falls back on your default.` — the same words; the record, `brahma-console`.
- `string: chat &rarr; character &rarr; global` — the same words; the record, `core-whisper`.
- `string: have a profile take their understudy from that profile&rsquo;s own Fallback section instead.` — the same words; the record, `cheap-llm`.
- `string: honors a room&rsquo;s explicit pre-authorization.` — the same words; the record, `autonomous-rooms`.
- `string: stays as you typed it. The toolbar&apos;s` — the same words; the record, `composer-spellcheck`.
- `string: tool alone. A connection profile set to use its provider&rsquo;s own native web search goes by that road instead and pays this setting no mind.` — the same words; the record, `web-search`.
- `string: tool, some wire service must carry the query out into the world. Name the one you favour here. A project may name another for its own chats, and a chat for itself &mdash; the nearer choice wins. Should the chosen service be missing its key or come back empty-handed, Quilltap quietly tries the next in line rather than leave the character in the lurch.` — the same words; the record, `web-search`.

## Pieces the census cannot see

Slots, each empty until its lane fills it by adding a row to `SETTINGS_CARD_PARTS` (`web/src/app/surfaces/settings-cards/settings-card-parts.ts`). Until then a dialog’s button says that it has not been ported, and a field says so in its place.

- `maintenanceDialog` on the Maintenance card (“Run maintenance…”) — lane L7.
- `logViewer` on the LLM Logs card — lane L7.
- `stateEditor` on the General State card — lane L6.
- Help buttons beside each card’s title — lane L31, as L21 records.
- The formatting toolbar, the source view and the typeaheads of the Markdown field (the Default Aesthetics card, a roleplay template’s prompt, a prompt’s content) — lanes L3 and L8. The record leaves the toolbar out.

## Different on purpose

- The date-and-time card’s radio buttons have a name of their own per card. React gives every one the same, so two on a page would answer for each other.
- **Typing through a save.** A card disables its fields while it saves, and the browser takes the focus from a field that is disabled. React therefore loses what is typed in the next field while the last is being saved. In Angular a field that is saved when it is left (`qtCommit`, `shared/controlled.ts`) stays open while it has the focus, and its own save waits for the one before it. Angular draws a disabled field a frame after the save starts, so it could lose an entry already under way as well. `web/e2e/l23/typing-through-a-save.spec.ts`.
