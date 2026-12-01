# Field-Aware Guidance for In-Chat Writes to Managed Fields

**Status:** complete. Implemented 2026-11-29 (4.15-dev) and closed the same day by the operator; see §7 for what was built and the operator's decisions. Not yet checked in a running instance: §5 step 1 was settled by reading the code and by unit tests, not on V4test. Written 2026-08-22; rewritten 2026-11-29 against the code as it stood. Split out of [prompt-person-consistency](prompt-person-consistency.md) §4.3 and §10.5, which name the gap and deliberately leave it.

## 1. The gap

A character can change a file that Quilltap reads back as one of its own fields, or as a project's or group's standing instructions, through the ordinary doc tools (`doc_write_file`, `doc_str_replace`, `doc_insert_text`, `doc_update_frontmatter`, `doc_update_heading`). The write lands on the live record as soon as the tool call runs. The AI Wizard, Summon From Lore and the Optimizer each give the model the fields' vantage-point and grammatical-person rules from `lib/services/character-field-semantics.ts`. At the moment of the write, the doc tools give none of it.

So a character can rewrite a field in the wrong person or from the wrong vantage point (a `manifesto.md` in third person, an `identity.md` full of inner motive), and every later turn reads it back that way.

## 2. What has changed since the first draft (verified 2026-11-29)

- **Opaque characters cannot reach their own core files.** The own-vault core guard (`lib/characters/vault/core-guard.ts`, enforced in `lib/doc-edit/path-resolver.ts` and `lib/tools/handlers/doc-edit/shared.ts`; added 2026-11-09 in `2f0a033ca`) keeps a character without `systemTransparency` from reading or changing her vault's root-level files and core folders (`CHARACTER_VAULT_CORE_FOLDERS`: `Prompts`, `Wardrobe`, `Outfits`, `Inventory`, `Atlas`, `Mail`, `images`). Peer vaults are hidden from her entirely. The first draft's worst case, a character silently rewriting her own prompt, is closed for opaque characters.
- **Every content write is announced.** All five content-writing tools post a Librarian announcement to the chat, with a unified diff for an edit or the full text for a new file (`postLibrarianWriteAnnouncement`, from `text-handlers.ts` and `markdown-handlers.ts`). The operator sees a self-edit when it happens. That answers the first draft's open question 1 (should there be a review affordance): there is one. Moves, copies and deletes (`file-management-handlers.ts`) post no announcement.
- **A character can already look up what each core file is for.** `self_inventory` returns `vault.coreFiles` with a one-line summary per file from `CORE_VAULT_FILE_SUMMARIES` (`character-field-semantics.ts`). This is the right source for this spec's guidance. Today the character sees it only if she happens to call `self_inventory` first.
- **Per-document policy exists.** `character_write: false` in a document's frontmatter (`lib/doc-edit/document-policy.ts`) blocks every doc-tool write to it. The default is `true`, and nothing sets it on any managed file.

## 3. What is still open

1. **Transparent characters write their own fields unguided.** A character with `systemTransparency` passes the core guard and can rewrite her own `manifesto.md`, `personality.md`, `identity.md`, `description.md`, `physical-description.md`, `Prompts/*.md` and the JSON files, and a peer's when that vault is in reach, with no field guidance.
2. **`Scenarios/*.md` is open to every character.** `Scenarios` is not a core folder, so even an opaque character may rewrite her own scenarios, and nothing tells her what a scenario file is for.
3. **Project and group standing instructions are writable, with no guard found.** A project's and a group's `instructions` live as `instructions.md` in the entity's official document store, behind the document-store overlay (`lib/database/document-store-overlay.ts`; `PROJECT_INSTRUCTIONS_MD_PATH`, `GROUP_INSTRUCTIONS_MD_PATH`). The standing-instructions section of every in-scope character's system prompt is built from them (`lib/chat/context/standing-instructions.ts`). No path guard in `lib/doc-edit/` or `lib/tools/handlers/doc-edit/`, no `character_write` default in `lib/projects/` or `lib/groups/`, and no overlay-file check was found. A character who can reach a project's or group's official store can therefore rewrite the operator's instructions for every character in it. This was the first draft's open question 2. It was settled by reading the code, not by a live test; confirm it on V4test before designing the fix (§5, step 1).

## 4. Constraints on the fix

- **No guidance inside the managed file.** A header in `manifesto.md` would round-trip into the field.
- **The guidance rides on the tool path.** When a write resolves to a managed path, the tool result (or the tool's description) carries a short field-aware note. `resolveDocEditPath` already knows the store and the relative path. The check is the one question "is this a character vault's core file, and which one", answered next to `isOwnVaultCorePath` in `core-guard.ts`, not re-derived in each handler.
- **One source for the field text.** The note is `CORE_VAULT_FILE_SUMMARIES[path]` for a core file and `PROMPT_SEMANTICS` for `Prompts/*.md`, from `character-field-semantics.ts`. A scenario summary is added there if needed. No third copy of the field definitions.
- **The guard stays the gate, and guidance stays advisory.** Guidance does not block a write; the core guard and `character_write` do that.
- **Standing instructions are a permissions question, not a guidance question.** A note telling a character how to write the operator's instructions would only make a character better at overwriting them.

## 5. Proposed work

1. **Confirm §3.3 live** on V4test: a transparent character in a project chat, `doc_write_file` to the project store's `instructions.md`, then check the next turn's system prompt. Record the result here.
2. **If it holds, close it.** Refuse doc-tool writes to an entity's overlay files (`instructions.md`, `description.md`, `properties.json`, `state.json` in a project's or group's official store) for every character, with a refusal that names the operator's own editor. Decide with the operator whether reads stay open (the instructions already reach the character through the prompt). The refusal belongs with the other policy gates in `lib/tools/handlers/doc-edit/shared.ts`.
3. **Field-aware note on core-file writes.** After a successful write to a character vault's core file or `Prompts/*.md`, append the file's summary to the tool result, so the next tool call or reply can correct course. Applies to every character who can reach the file. Opaque characters never get there.
4. **The same for `Scenarios/*.md`**, with a scenario summary added to `character-field-semantics.ts`.
5. **Announce moves and deletes of managed files.** Deleting `manifesto.md` today leaves no trace in the chat. Either announce it like a write, or refuse moves and deletes of a vault's core files for every character. Decide with the operator.

## 6. Open questions

1. Step 2: should a character be able to *read* the project or group `instructions.md`, or are those files refused outright?
2. Step 5: announce moves and deletes of core files, or refuse them?
3. Should a transparent character's write to a *peer's* core file be refused, as opposed to guided? A peer vault in reach is unusual, and a guided rewrite of someone else's personality may still be unwanted.

## 7. What was built (2026-11-29)

Operator's decisions: a character may rewrite her own scenarios; she gets field guidance when she reads or writes her own managed files; no character may write another character's core files, Shared Vaults or not.

- **Guidance (§5 steps 3 and 4).** `managedFieldNoteFor` (`lib/tools/handlers/doc-edit/shared.ts`) appends the file's rules to the tool result of `doc_read_file`, `doc_read_heading`, `doc_read_frontmatter`, `doc_write_file`, `doc_str_replace`, `doc_insert_text`, `doc_update_frontmatter` and `doc_update_heading`, when the file is one of the acting character's own managed files. "Which file is this" is `classifyVaultManagedFile` (`core-guard.ts`); the text is `managedFieldGuidance` (`character-field-semantics.ts`): `CORE_VAULT_FILE_SUMMARIES` for a core file, `PROMPT_SEMANTICS` for `Prompts/*.md`, the new `SCENARIO_FILE_SUMMARY` for `Scenarios/*.md`. Nothing is written into the file. The operator gets no note. Reads are included by the operator's decision, which goes past §5 step 3.
- **Another character's core is read-only (§6 question 3: refused).** `assertPeerVaultCoreClosedToWrites` refuses a create, edit, move, delete, folder operation or blob write on another character's root-level files, core folders and `Scenarios/`, however the vault came into reach. With Shared Vaults on, a present peer's whole vault was already left out of the write pool; this gate covers a vault reached any other way (linked to the project or a group). Her other folders keep the rules they had. `Scenarios/` is included by this implementation's reading of "core files": a scenario is read back as the owner's field.
- **Project and group settings files (§5 step 2).** `assertNotOwnerOverlayFile` refuses a write to `instructions.md`, `description.md`, `properties.json` or `state.json` at the root of a project's or group's official store, for every caller but the operator. The same file names in a linked store, or in a subfolder, are untouched. **Reads stay open** (§6 question 1): the instructions already reach the character through her prompt. This default was not put to the operator.
- **Moves and deletes (§5 step 5, §6 question 2).** §2 was wrong on this point: `doc_move_file`, `doc_copy_file`, `doc_delete_file` and the folder tools already post Librarian announcements. Nothing was added. A character may still move or delete her own managed files, and the chat shows it.
- **Not done:** §5 step 1, the live check on V4test.

Tests: `__tests__/unit/lib/tools/handlers/doc-edit-managed-field-gates.test.ts`.

## 8. Link back

Parent design and rationale: [complete/prompt-person-consistency.md](prompt-person-consistency.md) §4.3 and §10.5.
