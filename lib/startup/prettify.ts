/**
 * Pretty-label table for the startup loading screen.
 *
 * Maps raw labels (migration IDs, subsystem milestones) to human-friendly
 * strings in the project's voice (steampunk + Roaring Twenties + Wodehouse).
 * Unknown labels fall back to a humanized form of the raw id.
 *
 * **Every new migration MUST be added here.** The commit skill enforces this.
 * Without an entry, the loading screen renders the raw migration ID, which
 * leaks an internal name to users.
 */

/**
 * Known pretty labels. Keep entries in steampunk/Wodehouse voice — terse,
 * faintly archaic, oriented around what's happening *to the user's data*
 * rather than the implementation detail.
 *
 * Group entries by subsystem:
 *   - subsystem milestones use the prefix `subsystem:`
 *   - migrations use their migration id (e.g. `add-foo-field-v1`)
 */
const PRETTY_LABELS: Record<string, string> = {
  // ------------------------------------------------------------------------
  // Subsystem milestones (emitted by the start-up phases and friends)
  // ------------------------------------------------------------------------
  'subsystem:booting': 'Stoking the boilers',
  'subsystem:locked': 'Awaiting your passphrase',
  'subsystem:unlocking': 'Receiving the passphrase',
  'subsystem:db-optimize:start': 'Giving the ledgers their morning dusting',
  'subsystem:db-optimize:complete': 'Ledgers dusted and squared away',
  'subsystem:migrations:start': 'Bringing the records up to date',
  'subsystem:migrations:complete': 'Records brought up to date',
  'subsystem:migrations:bootstrap': 'Laying the foundations of a new establishment',
  'subsystem:seeding': 'Setting out the initial furnishings',
  'subsystem:plugin-updates:start': 'Polishing the plugin brass',
  'subsystem:plugins:start': 'Mustering the plugins',
  'subsystem:plugins:complete': 'Plugins on duty',
  'subsystem:file-storage:start': 'Reconciling the file ledger',
  'subsystem:file-storage:complete': 'File ledger reconciled',
  'subsystem:mount-index:start': 'Re-indexing the document stores',
  'subsystem:mount-index:complete': 'Document stores indexed',
  'subsystem:vault-backfill:start': 'Tidying the character vaults',
  'subsystem:vault-backfill:complete': 'Character vaults in good order',
  'subsystem:embeddings-backfill:start': 'Brewing fresh embeddings',
  'subsystem:embeddings-backfill:complete': 'Embeddings brewed',
  'subsystem:embedding-repair:start': 'Recasting embeddings into their proper form',
  'subsystem:embedding-repair:complete': 'Embeddings recast',
  'subsystem:ready': 'At your service',
  'subsystem:errored': 'A spanner has been thrown in the works',

  // ------------------------------------------------------------------------
  // Migrations — every migration registered in migrations/scripts/ must
  // have an entry here. The commit skill enforces this rule.
  //
  // Voice: present continuous, terse, faintly archaic. Describe what's
  // happening to the user's data, not the implementation.
  // ------------------------------------------------------------------------

  // Initial schemas and bulk infrastructure
  'sqlite-initial-schema-v1': 'Laying the foundation stones',
  'create-mount-points-v1': 'Setting up the document stores',
  'create-folder-entities-v1': 'Filing the folders',
  'create-embedding-tables-v1': 'Preparing the embedding cabinets',
  'create-wardrobe-items-table-v1': 'Hanging the wardrobe racks',
  'create-instance-settings-table-v1': 'Opening the instance ledger',
  'create-conversation-tables-v1': 'Setting up the conversation registry',
  'create-help-docs-table-v1': 'Stocking the help library',
  'create-help-doc-chunks-table-v1': 'Slipping bookmarks between the chapters of the help library',
  'create-character-plugin-data-table-v1': 'Filing per-plugin character notes',
  'create-outfit-presets-and-archive-v1': 'Cataloguing the outfit presets',
  'add-llm-logs-collection-v1': 'Opening the LLM logbook',
  'add-terminal-sessions-table-v1': 'Wiring up the terminal cabinet',

  // Centralized data + plugins
  'migrate-to-centralized-data-dir-v1': 'Consolidating the data dossier',
  'migrate-user-plugins-to-site-v1': 'Relocating user plugins to the site',
  'migrate-site-plugins-to-data-dir-v1': 'Moving plugins into the data dir',
  'remove-auth-tables-v1': 'Dismantling old auth scaffolding',
  'reencrypt-api-keys-v1': 'Re-encrypting the API keys',
  'decrypt-api-key-values-v1': 'Decrypting stray API key values',
  'drop-api-key-encryption-columns-v1': 'Retiring old API-key columns',

  // 4.6 character vault cutover
  'cutover-characters-to-vault-v1': "Settling every character into their vault for keeps",
  // 4.7 project store cutover
  'cutover-projects-to-store-v1': 'Folding each project into its own document store for good',
  'drop-character-scenario-column-v1': 'Sweeping out a disused scenario drawer',
  // Groups
  'create-groups-table-v1': 'Laying out the ledger for your circles of characters',
  'create-group-join-tables-v1': 'Stitching characters and stores into their groups',

  // Per-character fields
  'add-default-image-profile-field-v1': 'Adding default image profile to characters',
  'add-character-aliases-field-v1': 'Adding aliases to characters',
  'add-character-pronouns-field-v1': 'Adding pronouns to characters',
  'add-character-clothing-records-field-v1': 'Recording wardrobe history on characters',
  'add-character-timestamp-config-field-v1': 'Adding timestamp preferences to characters',
  'add-character-default-ids-fields-v1': 'Wiring character defaults for scenarios + system prompts',
  'add-character-document-mount-point-field-v1': 'Pointing characters at their vaults',
  'add-read-properties-from-document-store-field-v1': 'Letting characters read from their vaults',
  'add-character-wardrobe-flags-v1': 'Adding wardrobe permissions to characters',
  'add-character-system-transparency-field-v1': 'Adding system transparency to characters',
  'add-character-identity-field-v1': 'Adding the identity field to characters',
  'add-character-manifesto-field-v1': 'Adding the manifesto field to characters',
  'add-character-archive-fields-v1': 'Preparing archive tombstones for your characters',
  'add-help-tools-field-v1': 'Granting characters help-tool access',
  'add-character-avatars-fields-v1': 'Adding per-character avatar fields to chats',
  'add-project-avatar-generation-default-v1': 'Adding avatar-generation default to projects',

  // Chat fields
  'add-chat-tool-settings-fields-v1': 'Adding tool settings to chats',
  'add-chat-image-profile-field-v1': 'Moving the image profile onto each chat',
  'add-chat-message-missing-columns-v1': 'Filling in missing chat-message columns',
  'add-chat-message-reasoning-columns-v1': "Setting aside room for each thinker's reasoning",
  'add-thinking-display-fields-v1': 'Wiring up the thinking-visibility switches',
  'add-answer-confirmation-columns-v2': "Vetting the cast's claims against the record",
  'add-chat-scenario-text-field-v1': 'Recording scenario text on each chat',
  'add-chat-type-field-v1': 'Adding chat type field',
  'add-chat-danger-classification-fields-v1': "Adding the Concierge's classification fields",
  'add-chat-concierge-override-v1': "Adding the Concierge's per-chat off-duty switch",
  'widen-concierge-override-domain-v1': "Teaching the Concierge's switch its two new positions",
  'add-chat-refusal-ledger-v1': "Opening the Concierge's ledger of refusals",
  'add-chat-concierge-mode-v1': "Re-lettering the Concierge's three positions on every chat",
  'add-concierge-settings-v1': "Moving the Concierge's papers into his own office",
  'drop-chat-concierge-override-v1': "Retiring the Concierge's old brass switch",
  'add-chat-cross-character-vault-reads-field-v1': 'Adding cross-character vault permission to chats',
  'add-whisper-target-field-v1': 'Adding whisper targets to chat messages',
  'add-turn-queue-field-v1': 'Adding the turn queue to chats',
  'migrate-participant-status-field-v1': 'Noting which guests are present, which stepped out, and which were shown the door',
  'add-scene-state-field-v1': 'Adding scene state tracking to chats',
  'add-silent-message-field-v1': 'Adding silent-message marker to messages',
  'add-established-fact-field-v1': 'Fitting the Salon with a seal for things that are simply so',
  'add-profile-max-images-per-request-v1': 'Teaching each connection how many photographs it may be handed at once',
  'add-profile-tool-result-verbatim-turns-v1': 'Asking each connection how long it cares to keep its errand-reports in full',
  'add-rendered-markdown-field-v1': 'Adding rendered markdown to chats',
  'add-system-sender-field-v1': 'Adding the system-sender field to messages',
  'add-system-kind-field-v1': 'Adding the system-kind label to messages',
  'add-host-event-field-v1': "Adding the Host's event field to messages",
  'add-custom-announcer-field-v1': "Preparing the announcer's lectern",
  'add-opaque-content-field-v1': 'Translating Staff dispatches for closed company',
  'add-compiled-identity-stacks-field-v1': 'Compiling identity stacks onto chats',
  'add-equipped-outfit-field-v1': 'Adding equipped-outfit tracking to chats',
  'add-pending-outfit-notifications-field-v1': 'Queuing outfit notifications on chats',
  'add-summarization-gate-fields-v1': 'Adding summarization-gate tracking to chats',
  'add-summary-anchor-field-v1': 'Adding summary anchors to messages',
  'add-summary-anchor-message-ids-field-v1': 'Tracking summary anchor IDs on chats',
  'add-terminal-mode-fields-v1': 'Adding terminal mode fields to chats',
  'add-document-mode-fields-v1': 'Adding document mode fields to chats',
  'add-composition-mode-default-field-v1': 'Adding composition-mode default to chat settings',
  'add-composer-spellcheck-field-v1': 'Teaching the composer to flag misspellings',
  'add-composer-emoji-field-v1': 'Cataloguing the little faces',
  'add-composer-unicode-field-v1': 'Teaching the machine its Greek',
  'add-composer-slash-commands-field-v1': 'Fitting the composer with a speaking-tube to the tool room',
  'add-composer-doc-references-field-v1': 'Running a bell-pull from the composer to the Scriptorium shelves',
  'add-impersonation-voice-rewrite-field-v1': "Fitting the prompter's box beneath the stage, so a borrowed voice may be rehearsed before it carries…",
  'impersonation-voice-mode-v1': "Teaching the prompter to wait until called upon, rather than whispering every line unbidden…",
  'add-smart-typography-settings-field-v1': 'Teaching the quotation marks to curtsey',
  'add-text-replacement-rules-table-v1': 'Building the autocorrect ledger',
  'add-chat-informs-table-v1': 'Laying out a tray for the notes you slip the cast',
  'add-chat-informs-permanent-v1': 'Pinning a place on the tray for the notes meant to stay put',
  'add-history-and-scene-close-tables-v1': 'Binding a fresh chronicle and a ledger for scenes brought to a close',
  'reembed-whisper-conversation-chunks-v1': 'Seeing that the index cards forget every whisper, though the transcript keeps it…',
  'add-wardrobe-wear-stats-table-v1': 'Ruling a ledger for who has worn what',
  'seed-wardrobe-wear-stats-v1': 'Taking stock of what the cast is wearing this minute',
  'add-chat-wardrobe-history-table-v1': 'Binding a ledger of every change of clothes',
  'add-chat-avatar-timeline-table-v1': 'Pressing each portrait into the scrapbook at the hour it was taken',
  'add-chat-disguise-timeline-table-v1': 'Opening a discreet ledger of false moustaches, borrowed names and who wore them when',
  'add-held-mail-table-v1': 'Fitting a pigeonhole for letters addressed to persons not presently anybody',
  'add-chat-disguise-timeline-character-index-v1': 'Cross-indexing the ledger of false moustaches by the chin beneath each one',
  'add-chat-opening-state-v1': 'Chalking on every call-sheet whether the curtain has yet gone up',
  'rekey-built-in-roleplay-templates-v1': 'Engraving the house styles with names that travel well',
  'backfill-dead-job-completed-at-v1': 'Dating the death certificates of errands long abandoned',
  'symmetrize-memory-links-v1': 'Seeing that every cross-reference in the Commonplace Book points both ways…',
  'add-console-writing-assistant-fields-v1': 'Fitting the Console with a writing desk and a shelf for its references…',
  'add-file-generation-moderation-column-v1': 'Ruling a column in the picture ledger for which studio — the respectable or the other sort — did the painting…',
  'add-dynamic-backgrounds-settings-field-v1': 'Hanging the picture rail for dynamic backgrounds…',
  'add-calliope-theme-draft-field-v1': 'Setting aside a chair for the Muse beside each theme upon the easel…',
  'repair-files-mime-and-size-from-mount-blob-v2': "Correcting the labels on pictures that were re-framed in lighter WebP but still claim to be PNGs…",
  'seed-chat-wardrobe-history-v1': 'Noting down what everyone has on at the moment',
  'add-chat-wardrobe-history-tool-name-v1': 'Ruling a column for the contraption that did the dressing',
  'add-chat-equipped-inventory-v1': "Fitting each chat with a croupier's ledger of what everyone is carrying",
  'add-character-inventory-flag-v1': 'Granting characters leave to rummage through their own bags',
  'add-terminal-session-geometry-v1': "Measuring each of Ariel's terminal windows, the better to read them back",
  'add-memory-keystone-v1': 'Setting keystones in the Commonplace Book, that certain facts never slip',
  'add-storyteller-mode-v1': "Clearing a dais in the Salon for the Storyteller, and a slate on which the company may bid",
  'add-llm-logs-storyteller-round-id-column-v1': 'Teaching the wire ledger to bundle each storyteller round under one ribbon…',
  'add-wardrobe-image-settings-field-v1': 'Engaging a portraitist for the wardrobe',
  'add-memory-tiers-v1': 'Fitting the Commonplace Book with a cellar…',
  'add-memory-superseded-at-v1': 'Chalking a date on every bottle laid down in the cellar…',
  'recompute-reinforced-importance-v1': 'Re-weighing every remembrance on an honest scale…',
  'rezone-legacy-memory-occurred-at-v1': 'Resetting the older diary dates to the household clock…',
  'repair-memory-occurred-at-from-source-v1': 'Re-dating the remembrances that were filed by the day they were written down…',
  'move-memory-maintenance-settings-v1': 'Moving the Commonplace Book’s tidying orders to the household ledger…',
  'add-memories-superseded-by-index-v1': 'Cross-indexing the cellar, so every bottle may be traced to its vintage…',
  'retire-memory-vector-entries-v1': 'Retiring the duplicate ledger of recollections, now that each one keeps its own…',
  'add-memory-extraction-cursors-v1': 'Gathering every chronicle’s bookmarks into one drawer…',
  'drop-inter-character-memory-jobs-v1': 'Dismissing a clerk who had nothing left to file…',
  'add-tfidf-text-shape-version-v1': 'Noting which edition of the word-ledger each index was drawn from…',
  'drop-housekeeping-consolidation-jobs-v1': 'Retiring two charwomen in favour of one capable housekeeper…',
  'add-chat-scenario-source-v1': "Noting where each chat's scene was found",
  'add-episode-extraction-watermark-v1': 'Slipping a bookmark into each chronicle, lest old chapters be retold…',
  'add-text-replacements-enabled-field-v1': 'Wiring the autocorrect master switch',
  'add-auto-scroll-on-response-complete-field-v1': 'Deciding whether the Salon should chase each reply to its end',
  'add-autonomous-rooms-fields-v1': 'Preparing the autonomous salon quarters',
  'add-autonomous-run-paused-at-v1': 'Noting when the salon paused for breath',
  'add-autonomous-run-paused-accum-v1': 'Tallying the salon’s quiet interludes',
  'add-autonomous-budget-cache-mode-v1': 'Reckoning which tokens the salon’s purse shall count',
  'add-autonomous-run-milestones-v1': 'Teaching the Host to call the hour as the salon winds down',
  'add-carina-flag-v1': 'Preparing the reference desk…',
  'add-carina-message-meta-v1': "Filing the reference desk's correspondence…",
  'add-pascal-message-meta-v1': 'Chalking the odds at Pascal’s table…',
  'add-spoken-this-cycle-field-v1': 'Tallying who has held forth in this rotation',
  'add-auto-housekeeping-settings-field-v1': 'Adding auto-housekeeping settings to chats',
  'add-auto-lock-settings-field-v1': 'Adding auto-lock settings to chats',
  'add-auto-detect-rng-field-v1': 'Adding auto-detect-RNG flag to chats',
  'add-custom-tools-field-v1': 'Laying your own contrivances out upon Pascal’s baize',
  'add-custom-tool-triggers-field-v1': 'Teaching Pascal which words to listen for',
  'add-custom-tool-intervention-field-v1': 'Teaching Pascal to wait for your nod',
  'add-memory-extraction-limits-field-v1': 'Adding memory-extraction limits to chats',
  'add-memory-extraction-concurrency-field-v1': 'Adding memory-extraction concurrency to chats',
  'add-memory-gate-fields-v1': 'Adding memory gate fields',
  'add-compression-cache-field-v1': 'Adding the compression cache to chats',

  // Project fields
  'add-project-tool-settings-fields-v1': 'Adding tool settings to projects',
  'add-project-default-image-profile-v1': 'Adding default image profile to projects',
  'add-project-official-mount-point-v1': 'Pointing each project at its official store',
  'add-state-fields-v1': 'Adding state fields to chats and projects',
  'add-agent-mode-fields-v1': 'Adding agent-mode fields to chats and projects',
  'add-story-backgrounds-fields-v1': "Adding the Lantern's background fields",
  'add-lantern-image-alert-fields-v1': "Adding the Lantern's image-alert fields",
  'add-dangerous-content-fields-v1': "Adding the Concierge's dangerous-content fields",

  // Connection profiles
  'add-profile-allow-tool-use-field-v1': 'Adding tool-use flag to connection profiles',
  'add-pseudo-tool-mode-field-v1': 'Choosing the proper instrument for tool conversation',
  'add-profile-multi-character-prefill-field-v1': 'Deciding who is announced at the door',
  'retire-prefill-on-thinking-profiles-v1': 'Excusing the doorman where the guest prefers to announce themselves',
  'retire-prefill-on-gateway-claude-profiles-v1': 'Excusing the doorman wherever Claude is the guest, by whichever door',
  'add-character-memory-edit-flag-v1': 'Lending characters a pencil for the margins of their own Commonplace Book',
  'add-chat-settings-timezone-v1': 'Hanging a proper clock in the hall, set to the hour you keep',
  'add-chat-web-search-provider-v1': 'Letting each conversation name its own newsboy for the wire',
  'reset-default-multi-character-prefill-v1': 'Sending the doorman home where nobody actually hired him',
  'repair-duplicate-default-profiles-v1': 'Seeing that each kind of profile has but one favorite, and that it is the one already in the chair',
  'delete-context-summary-rows-v1': 'Clearing away the carbon copies of summaries that nobody ever read',
  'drop-character-default-roleplay-template-v1': "Retiring a character's template preference that nobody consulted",
  'drop-chat-show-system-events-override-v1': 'Taking down a switch by every conversation that was never wired to anything',
  'drop-users-auth-columns-v1': 'Clearing the old lock and key from the front hall',
  'rehome-retired-user-rows-v1': 'Bringing stray belongings home to the household',
  'add-profile-unique-name-indexes-v1': 'Seeing that no two image or embedding profiles answer to the same name, and numbering the latecomers politely…',
  'drop-legacy-folders-table-v1': 'Clearing out the old card index nobody has consulted since the move…',
  'retarget-file-references-to-links-v1': 'Re-addressing every portrait and parcel to the shelf where it actually sits…',
  'convert-held-avatar-jobs-to-held-status-v1': 'Seating the portraits that await the next act in their own waiting room, rather than booking them for the year 9999…',
  'fold-chat-settings-into-instance-settings-v1': 'Gathering the household’s standing orders into one ledger…',
  'drop-chat-settings-table-v1': 'Clearing out the old orders-book now the ledger holds everything',
  'copy-file-metadata-beside-links-v1': 'Pinning each picture’s provenance to the picture itself…',
  'move-file-row-facts-onto-links-v1': 'Tucking each old parcel’s label, project and pigeonhole into the parcel itself…',
  'drop-files-table-v1': 'Retiring the old parcel ledger, every entry now kept on the shelf beside its parcel…',
  'add-autonomous-run-spend-v1': 'Handing the Host a ledger, that the purse may be minded as well as the clock',
  'drop-chat-settings-sidebar-width-v1': 'Retiring a measuring tape that never measured anything',
  'split-profile-usage-counters-v1': 'Opening two ledgers for every connection — one for conversation, one for the errands run behind the curtain…',
  'add-profile-fallback-fields-v1': 'Teaching each connection the name of its understudy',
  'add-profile-capability-fields-v1': 'Asking each connection how strong an arm it has, and re-measuring those fitted for a hat by the tailor…',
  'add-courier-pending-delivery-field-v1': 'Furnishing the Courier with a ledger of confidences and letters yet to be signed for…',
  'add-wardrobe-wear-stats-created-at-index-v1': 'Slipping a dated ribbon into the ledger of who has worn what…',
  'add-annotation-participant-id-v1': 'Noting beside each marginal remark whose hand it is in, lest two gentlemen of one name quarrel over it…',
  'close-held-markdown-by-frontmatter-v1': 'Turning the key on such papers as had asked, quite politely, to be kept private…',
  'close-other-text-by-frontmatter-v1': 'Seeing that the plainer papers marked private are locked away with the rest…',
  'add-created-at-indexes-v1': 'Threading a dated ribbon through every ledger that had been waiting for one…',
  'repair-doc-mount-missing-folder-refs-v1': 'Finding new pigeonholes for papers whose old ones were carried off with the furniture…',
  'date-imported-chat-seats-v1': 'Assuring the company of every imported conversation that they were, in fact, present for it…',
  'add-drew-on-closed-file-field-v1': 'Issuing each remark a small seal, for such as were made over papers of a private nature…',
  'recompute-chat-last-message-at-v1': 'Re-reading each conversation to find when a soul last actually spoke in it…',
  'collapse-duplicate-folders-v1': 'Sweeping up the duplicate folders that crept into the filing cabinet…',
  'collapse-duplicate-provider-models-v1': 'Striking the twice-printed names from the catalogue of models, each to its proper address…',
  'collapse-duplicate-chat-documents-v1': 'Returning the second copies of each open manuscript to the stacks, one to a chat…',
  'add-files-mount-link-id-v1': 'Tying a numbered tag to each parcel, so that clearing one away never sweeps its twin off the shelf…',
  'realign-file-entry-sha256-v1': 'Matching each picture to its fingerprint, so nothing goes missing on the shelves…',
  'realign-file-entry-sha256-v2': 'Taking fresh fingerprints of the conjured portraits, lest a cherished likeness be swept out with the rubbish…',
  'add-route-trail-message-column-v1': 'Pinning the call sheet to every reply, so you may see who was asked…',
  'add-cycle-order-column-v1': 'Drawing up the running order, so your cast knows who follows whom…',
  'add-transcript-version-column-v1': 'Fitting each conversation with a bell-pull, so every open window hears when a new line is set down…',
  'add-file-generation-key-column-v1': 'Ruling a fresh column in the portrait ledger, one line per costume…',
  'collapse-duplicate-avatar-rolls-v1': 'Hanging one definitive likeness per outfit and clearing the rest of the sittings from the attic…',
  'rekey-avatar-rolls-prompt-only-v1': 'Re-labelling every portrait in the gallery by its sitter\'s attire alone, never mind which painter held the brush…',
  'clear-generated-image-placeholder-descriptions-v1': 'Peeling the placeholder labels off your pictures, so they may be looked at properly…',
  'clear-scenario-seeded-chat-summaries-v1': 'Separating the scene that was set from the tale that was told, so nobody greets you from the wrong room…',
  'recompress-oversized-mount-blobs-v1': 'Re-mounting the oversized plates in lighter frames, the pictures unchanged…',
  'compress-llm-log-payloads-v1': 'Folding the correspondence with the machines into smaller envelopes…',
  'add-profile-supports-image-upload-field-v1': 'Adding image-upload support to connection profiles',
  'compress-conversation-chunk-content-v1': 'Pressing the rendered transcripts into thinner folios…',
  'drop-chat-rendered-markdown-v1': 'Clearing the duplicate transcripts from the shelves…',
  'create-chat-message-fts-v1': 'Cataloguing every line ever spoken, so the search bar can find it in a blink…',
  'reindex-chat-message-fts-character-only-v1': "Striking the Staff's private asides from the catalogue of things said…",
  'compress-chat-message-text-v1': 'Pressing the transcripts into smaller trunks…',
  'add-connection-profile-model-class-field-v1': 'Adding model-class to connection profiles',
  'add-connection-profile-max-tokens-field-v1': 'Adding max-tokens to connection profiles',
  'add-connection-profile-sort-index-v1': 'Adding sort order to connection profiles',
  'add-courier-transport-fields-v1': "Dispatching the Courier's carriage",
  'add-courier-delta-fields-v1': "Teaching the Courier to travel light",
  'add-commonplace-scene-cache-v1': "Marking the Commonplace Book's bookmarks",
  'add-core-whisper-fields-v1': "Fitting Aurora's workshop with a plumb line",
  'add-core-whisper-settings-field-v1': "Hanging Aurora's plumb line from the rafters",
  'add-turn-skipping-field-v1': "Granting the company leave to hold their peace",

  // Embedding + vector
  'normalize-vector-storage-v1': 'Normalising vector storage to Float32 BLOBs',
  'fix-text-embeddings-after-update-v1': 'Mending embeddings that were stored as text',
  'normalize-embeddings-unit-vectors-v1': 'Normalising embeddings to unit length',
  'add-embedding-profile-truncation-fields-v1': 'Adding Matryoshka truncation fields to embedding profiles',
  'apply-embedding-profile-truncation-v1': 'Applying Matryoshka truncation to stored vectors',

  // Wardrobe + outfits
  'migrate-clothing-records-to-wardrobe-v1': 'Moving clothing records into the wardrobe',
  'add-wardrobe-component-item-ids-v1': 'Adding composite-component links to wardrobe items',
  'migrate-outfit-presets-to-composites-v1': 'Folding outfit presets into composite items',
  'convert-equipped-outfit-to-arrays-v1': 'Converting equipped-outfit slots to arrays',
  'drop-outfit-presets-table-v1': 'Retiring the outfit-presets table',
  'drop-wardrobe-items-table-v1': 'Clearing out the old wardrobe ledger',
  'remove-outfit-presets-snapshot-v1': 'Burning the spare copy of the outfit-presets ledger, which had been left lying about…',
  'drop-resurrected-wardrobe-items-table-v1': 'Showing the door to a wardrobe ledger that crept back in after hours',
  'drop-resurrected-columns-v1': 'Evicting a few empty pigeonholes that crept back into the character and chat ledgers',
  'rebuild-group-join-tables-not-null-id-v1': 'Rebinding the group rosters so that every entry must sign its name',
  'normalize-upgraded-schema-v1': 'Refitting the older ledgers to the pattern of the newest, page by careful page',
  'remove-wardrobe-items-snapshot-v1': 'Seeing whether the spare wardrobe ledger may safely go on the fire…',

  // Files + storage
  'fix-missing-storage-keys-v1': 'Mending missing storage keys',
  'cleanup-orphan-file-records-v1': 'Sweeping out orphan file records',
  'add-file-status-field-v1': 'Adding file-status to records',
  'restructure-file-storage-v1': 'Restructuring the file storage layout',
  'restructure-file-storage-cleanup-v1': 'Cleaning up after the file-storage restructure',
  'migrate-legacy-jsonl-files-v1': 'Moving legacy JSONL file entries into SQLite',
  'convert-images-to-webp-v1': 'Converting images to WebP',
  'rename-persona-columns-v1': 'Renaming persona columns on memories',

  // Mount points / Scriptorium / project files
  'per-project-mount-points-v1': 'Setting up per-project mount points',
  'drop-mount-points-v1': 'Retiring the old mount-points system',
  'convert-project-files-to-document-stores-v1': "Moving each project's files into a document store",
  'reabsorb-leftover-project-files-v1': "Re-absorbing leftover project files",
  'relink-files-to-mount-blobs-v1': 'Re-linking files to their mount-blob shims',
  'repair-files-mime-and-size-from-mount-blob-v1': "Squaring each file's stated format with the bytes resting on its shelf",
  'repair-mount-blob-sha256-from-bytes-v1': "Reconciling each file's fingerprint with the bytes on record",
  'add-doc-mount-file-links-v1': 'Reorganising the document index so a single file may inhabit several shelves at once',
  'repair-doc-mount-file-link-folderids-v1': 'Restoring each filed document to its proper drawer',
  'add-uncensored-image-description-profile-field-v1': 'Making room for a more candid set of eyes when describing photographs',
  'migrate-character-photos-to-vault-v1': "Hanging each character's photographs in their own vault",
  'provision-lantern-backgrounds-mount-v1': "Provisioning the Lantern's backgrounds mount",
  'migrate-general-story-backgrounds-to-mount-v1': "Moving story backgrounds into the Lantern's gallery",
  'migrate-character-avatars-to-vaults-v1': "Moving character avatars into each character's vault",
  'provision-user-uploads-mount-v1': 'Provisioning the Quilltap Uploads mount',
  'migrate-remaining-general-to-uploads-v1': 'Sweeping leftover uploads into the Quilltap Uploads mount',
  'provision-general-mount-v1': 'Provisioning the Quilltap General mount',
  'convert-svg-blobs-to-documents-v1': 'Unrolling the drawings kept in the stores so that the characters may take up the pen and amend them…',
  'move-general-doc-files-to-store-v1': 'Gathering the loose papers off the general desk and filing them in the Quilltap General store, the originals boxed up for safekeeping…',

  // Memory backfills
  'fix-memory-timestamps-from-source-v1': 'Mending memory timestamps from their source messages',
  'align-about-character-id-v1': 'Aligning memory authorship by name presence',
  'align-about-character-id-v2': 'Aligning memory authorship with the holder-dominance rule',
  'add-memories-reinforced-importance-index-v1': 'Sharpening the memory ranking so the salient ones float to the top',
  'repair-dangling-related-memory-edges-v1': 'Pruning phantom links from the memory graph',

  // Logs
  'move-llm-logs-to-separate-db-v1': 'Relocating LLM logs to their own dossier',
  'add-llm-logs-request-hashes-column-v1': 'Adding request hashes to the LLM logbook',
  'add-llm-logs-raw-provider-usage-column-v1': 'Snapshotting raw provider usage in the LLM logbook',
  'add-llm-logs-autonomous-run-id-column-v1': 'Tagging the LLM logbook with autonomous-run marks',

  // Templates + dangerous content
  'add-narration-delimiters-field-v1': 'Adding narration delimiters to templates',
  'migrate-plugin-templates-to-native-v1': 'Moving plugin templates into native templates',
  'rp-delimiter-kinds-v1': 'Sorting your formatting marks into their proper kinds',
  'add-roleplay-template-unmarked-fields-v1': 'Setting aside a shelf for the unadorned novel',
  'strip-anthropic-sampling-parameters-v1': 'Removing the thermostat the Anthropic household no longer heeds',
  'add-console-connection-profile-field-v1': "Wiring the Brahma Console's dial to its chosen engine…",
  'add-connection-profile-unique-name-index-v1': 'Ensuring each connection profile answers to but a single name…',
  'add-doc-mount-file-policy-flags-v1': 'Noting which manuscripts wish to remain unread, unwritten, or unindexed…',
  'add-commonplace-recall-history-v1': 'Teaching the Commonplace Book not to repeat itself…',
  'migrate-extraction-knobs-to-instance-settings-v1': 'Moving extraction knobs into instance settings',
  'quantize-embeddings-v1': 'Compacting the memory-vaults so they take up less room on the shelf…',
  'add-episodic-memory-fields-v1': 'Dating and placing your memories — the when and the where, properly filed…',
  'anchor-fictional-clock-base-v1': 'Winding the story-clocks, which had been standing at one hour rather too long…',
  'add-doc-mount-link-groups-v1': 'Teaching a document kept on two shelves to remember it is one document, and sweeping up the pages nobody claims…',
  'add-llm-logs-profile-columns-v1': 'Noting, against each wire record, precisely which correspondent was engaged to send it…',

  // Misc / fixes
  'add-use-native-web-search-field-v1': 'Adding native-web-search flag',
  'fix-orphan-persona-participants-v1': 'Mending orphan persona participants',
  'fix-chat-message-counts': 'Recomputing chat message counts',
  'fix-chat-updated-at-timestamps-v2': 'Mending stale chat updatedAt stamps',
  'drop-sync-tables-v1': 'Retiring the sync tables',
  'drop-pepper-vault-v1': 'Retiring the pepper-vault table',
  'drop-file-permissions-v1': 'Retiring the file-permissions table',
  'convert-scenario-to-scenarios-v1': "Converting character's scenario into scenarios",
};

/** Whether the pretty-label table holds a curated entry for this raw label. */
export function hasPrettyLabel(rawLabel: string): boolean {
  return Object.prototype.hasOwnProperty.call(PRETTY_LABELS, rawLabel);
}

/**
 * Look up a raw label in the pretty-label table; fall back to humanize() for
 * unknown ids. Always returns a non-empty string.
 */
export function prettify(rawLabel: string): string {
  if (!rawLabel) return 'Working on something';
  const known = PRETTY_LABELS[rawLabel];
  if (known) return known;
  return humanize(rawLabel);
}

/**
 * Humanize a raw label that we don't have a curated entry for. Strips
 * trailing version suffixes (`-v1`, `-v2`, etc.), splits on hyphens, and
 * title-cases the first word.
 *
 * Examples:
 *   `add-system-kind-field-v1`              → "Add system kind field"
 *   `migrate-extraction-knobs-to-instance`  → "Migrate extraction knobs to instance"
 *   `convert-images-to-webp`                → "Convert images to webp"
 */
export function humanize(rawLabel: string): string {
  // Drop the `subsystem:` prefix if present (caller should have hit the table
  // first, but defend in case).
  const stripped = rawLabel.replace(/^subsystem:/, '').replace(/-v\d+$/i, '');
  const words = stripped.split(/[-_:]/).filter(Boolean);
  if (words.length === 0) return rawLabel;
  return words.map((word, i) =>
    i === 0
      ? word.charAt(0).toUpperCase() + word.slice(1)
      : word
  ).join(' ');
}
