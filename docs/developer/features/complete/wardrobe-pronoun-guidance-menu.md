# Feature: Pronoun guidance from the Wardrobe row menu

**Status:** Implemented 2026-12-02 in 4.16-dev, as designed. The [open questions](#open-questions) at the end were each settled as proposed. Two details differ from the sketch below: the pure helpers and the `PronounGuidanceChange` type live in client-safe modules (`lib/wardrobe/pronoun-guidance.ts`, `lib/schemas/wardrobe.types.ts`), with `pronounGuidancePieces` as the one walk the client count and the server write share; and the hook's entry is `requestPronounGuidance(item, change, { pool, shows })`, answered by `answerGuidancePrompt`.

A wardrobe item's **pronoun guidance** (which characters it is offered to) can today be set only by opening the item editor. This feature adds a **Pronoun guidance** entry to the `⋮` menu on every manageable row of a Wardrobe list, so the operator can set it without leaving the list. When the row is an outfit, the operator is asked whether the same change should also be made to the pieces the outfit is made of.

Nothing about what guidance *means* changes. `lib/wardrobe/pronoun-guidance.ts` stays the one rule for who is offered what, and the item editor's field stays as it is.

## Decisions of record

### From the request (settled)

| Question | Decision |
|---|---|
| Where | The `⋮` context menu of a row in a Wardrobe list. |
| What | Assign pronoun guidance to that item directly from the menu. |
| Outfits | When the item is an outfit, prompt whether to apply the change to everything the outfit is made of. |

### Proposed (stand unless an answer says otherwise)

| Question | Proposal | See |
|---|---|---|
| Shape of the control | A drill-in submenu of five entries: **Everyone** and the four standard sets, each set a ticked/unticked toggle. One click, one write. | [The menu](#the-menu), Q1 |
| What "that change" means for the pieces | The same tick or untick, applied to each piece. A piece's other guidance is left alone. Not "overwrite each piece with the outfit's list". | [What is written](#what-is-written), Q2 |
| Which pieces | Every component in the outfit's own wardrobe, transitively (an outfit inside the outfit, and its pieces). Components that live in another wardrobe are left alone and the prompt says how many. | [Which pieces](#which-pieces), Q3 |
| When the prompt is skipped | When no piece would change. | [The prompt](#the-prompt) |
| Where the write happens | One new collection action, `?action=pronoun-guidance`, backed by one new function in `item-mutations.ts`. The change is sent as a delta and computed on the server. | [Server](#server) |

## Known state (surveyed 2026-12-02)

From a read of `main` at `6c880cb32`. Re-check before relying on a line number.

- **The row menu** is built inline in `components/wardrobe/wardrobe-item-row.tsx` (the `ItemActionMenu` at about line 319). Entries are gated on `manageable` (`canManage(item)`, or character-owned by default). A borrowed row keeps only the two transfer entries. The menu is disabled in select mode.
- **Nested component rows** (an expanded outfit) are the same `WardrobeItemRow`, rendered recursively with a subset of the handlers (`onEdit`, `onDuplicate`, `onMove`, `onCopy`, `onDelete`, `onGenerateImage`, `onToggleDefault`). They have a `⋮` of their own.
- **`ItemActionMenu`** (`components/item-browser/ItemActionMenu.tsx`) already supports a submenu: an entry with `children` is drilled into in place, with a *Back* entry. Choosing a leaf entry closes the menu. It has no notion of a ticked entry. It is shared with the Inventory and the Scriptorium.
- **Row actions** live in `components/wardrobe/hooks/useWardrobeItemActions.ts`. Each goes through one `useMutation` (`send`), addresses the item with `addressOf` (so a borrowed item is reached through its own wardrobe), and on success invalidates `queryKeys.wardrobe.lists`, `folderLists` and, in a chat, the chat's outfit.
- **The single-item `PUT`** already accepts `pronounGuidance` (`wardrobeItemFieldsSchema`) and writes it through `updateItem`.
- **A batch write precedent** exists: `updateItemImagePrompts` in `lib/wardrobe/item-mutations.ts` reads the tier once (`location.readItems(true)`) and writes with `location.updateMany`, reached from `POST …/wardrobe?action=apply-image-prompts`.
- **Gathering an outfit's same-wardrobe components** is `collectContainerComponents` (`lib/wardrobe/expand-composites.ts`): transitive, cycle-safe, and it ignores ids that are not in the list it is given. The folder move/copy and the cross-wardrobe transfer both use it.
- **Stored form:** guidance is normalised by `normalizePronounGuidance` (known subjects, de-duplicated, picker order). The vault parser omits the key when the list is empty.
- **All four tiers' routes** are one factory, `lib/wardrobe/routes/wardrobe-route-factory.ts`. A collection `POST` dispatches `?action=` through `withActionDispatch`.

## The menu

A manageable row gains one entry, **Pronoun guidance**, placed after the default-outfit star entry and before **Duplicate**. It is a submenu. Its children:

| Key | Label | State | Effect |
|---|---|---|---|
| `pronouns-everyone` | Everyone | Ticked when the item has no guidance. Disabled when ticked. | Clears the item's guidance. |
| `pronouns-he` | He/Him/His | Ticked when the list includes `he`. | Toggles `he`. |
| `pronouns-she` | She/Her/Her | Ticked when the list includes `she`. | Toggles `she`. |
| `pronouns-they` | They/Them/Their | Ticked when the list includes `they`. | Toggles `they`. |
| `pronouns-it` | It/It/Its | Ticked when the list includes `it`. | Toggles `it`. |

Rules:

- The set labels come from `STANDARD_PRONOUNS` (`lib/characters/pronoun-presets.ts`), in picker order. No label is typed out a second time.
- The entry is offered on every manageable row: leaves, outfits, archived items, and nested component rows. It is not offered on a borrowed row, the same as **Edit**.
- Choosing an entry closes the menu and returns focus to the `⋮` button, as every entry does. To give an item two sets, the operator opens the submenu twice. (Q1.)
- Unticking the last set leaves the item with no guidance, which is the same state as **Everyone**.
- The entry needs no new prop threading for nested rows if the handler is passed down beside `onToggleDefault`. It must be passed down: a piece inside an expanded outfit is exactly the "piece" the request names.

### A ticked entry in `ItemActionMenu`

`MenuEntry` gains one optional field:

```ts
/** A toggle: rendered as a `menuitemcheckbox` with a tick when true. Omit for an ordinary entry. */
checked?: boolean
```

- An entry with `checked` defined renders with `role="menuitemcheckbox"` and `aria-checked`, and shows a tick glyph in a fixed-width leading column so the labels of a group line up whether ticked or not.
- Keyboard handling is unchanged. `enabledMenuItems` must select both roles (`menuitem` and `menuitemcheckbox`).
- Entries without `checked` render exactly as now. The Inventory's and the Scriptorium's menus are untouched.
- The tick is not the only signal: `aria-checked` carries it for assistive technology, and the row's existing "For …" line shows the result after the write.

## The prompt

After the operator chooses an entry on an **outfit** row, and before anything is written, the client works out which pieces the change would alter ([Which pieces](#which-pieces)). If at least one would, a dialog asks. If none would, there is no prompt and the outfit alone is written.

The dialog is a `BaseModal` (new component `components/wardrobe/PronounGuidanceScopeDialog.tsx`). It has a title, one or two sentences, and three buttons:

| Button | Action |
|---|---|
| **The outfit and its pieces** (primary, focused on open) | Write the outfit and every piece that would change. |
| **Only the outfit** | Write the outfit alone. |
| **Cancel** | Write nothing. Escape and an outside click do the same. |

`requestConfirmation` is not used: it answers yes or no, and here "no" would be ambiguous between "only the outfit" and "never mind".

Copy is user-facing, so it is in the house voice. Proposed wording, with `{title}` the outfit's title, `{set}` the set's label and `{n}` the number of pieces that would change:

| Change | Title | Body |
|---|---|---|
| Tick a set | A Matter of Tailoring | "{title}" is henceforth cut for {set}. Shall its {n} pieces be marked likewise, or is the ensemble alone to bear the label? |
| Untick a set | A Matter of Tailoring | "{title}" is no longer cut for {set}. Shall the same be struck from its {n} pieces, or only from the ensemble? |
| Everyone | A Matter of Tailoring | "{title}" is to be offered to one and all. Shall its {n} pieces be freed of their guidance as well? |

Two further lines are appended when they apply:

- When some components live in another wardrobe: "{m} of its pieces hang in another wardrobe and will be left precisely as they are."
- In a character view with **Pronoun-aware** on, when the change would hide the outfit or any piece from this character: "Be advised that some of these will retire from the present list, which is keeping to this character's pronouns."

Singular forms ("its 1 piece") go through the same `plural` helper `WardrobeBrowser` already uses.

`{n}` counts only pieces whose stored guidance would actually differ after the change. A piece already marked She/Her/Her is not counted when ticking **She/Her/Her**.

A leaf item never prompts. The write happens at once.

## What is written

The change is a **delta**, not a list:

| Chosen | Delta | Applied to one item's list |
|---|---|---|
| Tick a set | `{ op: 'add', subject }` | Add the subject if absent. |
| Untick a set | `{ op: 'remove', subject }` | Remove the subject if present. |
| Everyone | `{ op: 'clear' }` | Empty the list. |

The result is passed through `normalizePronounGuidance` before it is stored.

When the operator chooses **The outfit and its pieces**, the same delta is applied to each piece independently. A piece keeps any other sets it already had.

Worked example. Outfit *Autumn Orchard Romp* has no guidance. Its pieces: *Cropped Denim Overalls* (none), *Plaid Flannel Shirt* (`he`, `she`), *Red Bandana Headscarf* (`she`). The operator ticks **She/Her/Her** and chooses **The outfit and its pieces**:

| Item | Before | After |
|---|---|---|
| Autumn Orchard Romp | none | `she` |
| Cropped Denim Overalls | none | `she` |
| Plaid Flannel Shirt | `he`, `she` | `he`, `she` (unchanged, not counted) |
| Red Bandana Headscarf | `she` | `she` (unchanged, not counted) |

The prompt would have said "its 1 piece".

Why a delta and not "make each piece match the outfit": a piece can belong to several outfits and can be worn on its own. Overwriting the flannel shirt with `she` would silently withdraw it from every he/him character who was being offered it. The delta does only what the operator just did. (Q2.)

One consequence to state plainly in the help page: ticking a set on a piece that had **no** guidance narrows it from "everyone" to that set. That is the purpose of the feature, and it is what the item editor does too.

## Which pieces

The pieces of an outfit, for this feature, are `collectContainerComponents([outfit], itemsOfTheOutfitsWardrobe)`:

- **Transitive.** An outfit nested inside the outfit is a piece, and so are its pieces. Guidance on a nested outfit matters, because it is listed and offered in its own right.
- **Same wardrobe only.** A component that lives in another tier is not written. The request goes to one wardrobe's route, through one `WardrobeLocation`, like `move-items`. The dialog reports how many were left out.
- **Archived pieces are included.** They are still part of the outfit, and restoring one should not bring back stale guidance. The server reads with `readItems(true)`.
- **Missing ids are ignored**, as `collectContainerComponents` already does.

The client computes the same set to decide whether to prompt and to fill in `{n}` and `{m}`, from the items the row already has (`allItems`), restricted to those in the outfit's own wardrobe. The server recomputes it from its own read and is the authority. If the two disagree because the list was stale, the server's answer stands and the refreshed list shows it.

## Server

### Mutation

A new function in `lib/wardrobe/item-mutations.ts`, beside `updateItemImagePrompts`:

```ts
export type PronounGuidanceChange =
  | { op: 'add'; subject: PronounGuidance }
  | { op: 'remove'; subject: PronounGuidance }
  | { op: 'clear' };

export async function changePronounGuidance(
  location: WardrobeLocation,
  input: { itemIds: readonly string[]; change: PronounGuidanceChange; components: 'apply' | 'none' },
): Promise<{ items: WardrobeItem[]; componentsChanged: number }>
```

- One `location.readItems(true)`.
- Any id in `itemIds` that is not in this wardrobe throws `WardrobeItemNotInLocationError` (the factory's `errorResponse` already maps it). Nothing is written.
- Targets are the named items, plus, when `components` is `'apply'`, `collectContainerComponents` of those that are composites.
- The pure step "apply this change to this list" is a new exported helper in `lib/wardrobe/pronoun-guidance.ts`, `applyPronounGuidanceChange(current, change)`, so the client can use the same function to count what would change. That module stays client-safe.
- Only items whose normalised list differs are patched. One `location.updateMany`.
- An emptied list is stored the way the existing `PUT` stores one. The implementer must confirm that a patch of `pronounGuidance: []` removes the frontmatter key rather than writing an empty array, and match the `PUT` either way.
- Returns the items written and how many of them were components rather than named items.
- A `logger.debug` line in the house form: scope, mount point, requested count, written count, `op`, `components`, `context: 'wardrobe'`.

This is the only batch writer of guidance. The single-item `PUT` keeps working for the editor. Nothing else may loop over items setting `pronounGuidance`.

`itemIds` is a list although the menu sends one id. It costs nothing, matches `move-items`, and lets a later select-mode bulk action reuse the door without a second route. That bulk action is not part of this feature.

### Route

In `createWardrobeCollectionHandlers`, one more entry in the `POST` `withActionDispatch` map:

`POST …/wardrobe?action=pronoun-guidance`

```json
{
  "itemIds": ["<item id>"],
  "change": { "op": "add", "subject": "she" },
  "components": "apply"
}
```

- Body schema `changePronounGuidanceSchema` in `lib/schemas/wardrobe.types.ts`: `itemIds` 1–1000 non-empty strings; `change` a discriminated union on `op` with `subject` from `PronounGuidanceEnum`; `components` `'apply' | 'none'`, default `'none'`.
- Resolves the location with `ensure` false (the items must already exist).
- Response: `{ items, componentsChanged }`, with `items` serialised by `serializeWardrobeItems` as `move-items` does.
- An `info` log on success, in the form the neighbouring handlers use.
- Being in the factory, it exists on all four tiers at once. No per-tier code.

No schema, migration, export or backup change: no new field is stored. No tool change: `wardrobe_update` already sets guidance for a character, one item at a time, and is left alone.

### Side effects

None beyond the write. Guidance is not part of what a character wears, so `notifyWardrobeChanged`, outfit history and the Aurora announcement are not involved.

## Client

- **`useWardrobeItemActions`** gains `changePronounGuidance(item, change, components)`. It addresses the item through `addressOf`, posts to `wardrobeCollectionActionUrl(home, 'pronoun-guidance')` through the existing `send`, and so inherits the invalidation. It also owns the pending-prompt state: `guidancePrompt: { item, change, changing: number, elsewhere: number } | null`.
- **`requestPronounGuidance(item, change)`** is what the menu calls. For a leaf, or an outfit with nothing to change among its pieces, it writes at once. Otherwise it sets `guidancePrompt`.
- **`WardrobeBrowser`** renders `PronounGuidanceScopeDialog` from `guidancePrompt` beside its other overlays, and passes `onChangePronounGuidance` to `WardrobeItemRow`.
- **`WardrobeItemRow`** takes an optional `onChangePronounGuidance`. When it is absent the entry does not render, so a surface that should not offer it (the outfit composer) simply omits the prop, as with `onToggleArchived`. The prop is forwarded to nested rows.
- **Counting** uses `applyPronounGuidanceChange` and `collectContainerComponents` over the row's `allItems`, filtered to the outfit's own wardrobe by the same test `addressOf` uses. No tier merging is done in the client.
- **Toast** on success, in the house voice, saying what was marked and, when pieces were included, how many. When the Pronoun-aware filter will now hide what was just changed, the toast says so, so an item vanishing from the list is not a surprise.
- **Server state** stays in TanStack Query. No local copy of the guidance is kept; the menu's ticks read from the item in the list.

## Edge cases

| Case | Behaviour |
|---|---|
| Outfit with no components resolvable in its wardrobe | No prompt. Outfit alone is written. |
| Every piece already matches | No prompt. Outfit alone is written. |
| Outfit already matches but pieces do not (cannot arise from a toggle, which always changes the outfit; **Everyone** is disabled when the outfit is already empty) | Not reachable from the menu. To clear the pieces of an outfit that has no guidance, tick a set and then choose **Everyone**, or use the editor on each. See Q4. |
| A piece shared by two outfits | Changed like any other piece. The delta rule limits the damage; the help page says so. |
| Nested outfit as a piece | Written, and its own pieces too. |
| Component in another wardrobe | Not written. Counted in the dialog's "another wardrobe" line. |
| Archived piece | Written. |
| Select mode | The `⋮` is disabled, as now. |
| Borrowed row | No entry. |
| Pronoun-aware filter on, change hides the row | The row leaves the list on refresh. The dialog and the toast both warn. |
| Request fails | The existing `send` shows the error toast. Nothing is partly written: the mutation validates every id before its one `updateMany`. |

## Documentation

- `help/wardrobe.md`, section **Pronoun Guidance**: add the menu route beside the editor route; describe the outfit prompt and its three answers; state that a piece shared with another outfit is changed too, and that pieces in another wardrobe are not. Plain help-page voice, per [help-docs.md](../../rules/help-docs.md).
- `docs/developer/API.md`: the new action under each wardrobe collection route.
- `docs/developer/rules/item-families.md`: name `changePronounGuidance` as the batch door for guidance.
- `docs/CHANGELOG.md`.
- When done, move this file to `complete/` and update the roadmap entry.

## Tests

- **`pronoun-guidance.test.ts`**: `applyPronounGuidanceChange` for add, remove, clear, add-when-present, remove-when-absent, remove-last, and picker ordering of the result.
- **`item-mutations`**: leaf only; outfit with `components: 'none'`; outfit with `'apply'` (the worked example above, asserting the flannel shirt is not rewritten); nested outfit; archived piece included; component id missing from the wardrobe ignored; unknown `itemId` throws and writes nothing; no-op change writes nothing.
- **`wardrobe-route-factory.test.ts`**: the action dispatches, validates its body (bad `op`, bad `subject`, empty `itemIds`), and returns `componentsChanged`.
- **`item-action-menu.test.tsx`**: a `checked` entry renders `menuitemcheckbox` with the right `aria-checked`; arrow keys still traverse a list mixing both roles; entries without `checked` are unchanged.
- **Row and browser component tests**: the entry appears only on manageable rows and on nested rows; ticks reflect the item; a leaf writes without a dialog; an outfit opens the dialog with the right counts; each of the three buttons sends the right request or none; the dialog is skipped when no piece would change. Scope queries and use `{ timeout: 4000 }` on the multi-step waits.

## Out of scope

- A bulk **Pronoun guidance** action on the select bar. The route is shaped to take it later.
- Pushing guidance to components that live in another wardrobe.
- Any change to the `wardrobe_*` tools, to the item editor's field, or to what guidance filters.
- The same menu entry for the Inventory. Inventory objects have no pronoun guidance.

## Open questions

**Q1. Submenu of toggles, or a small dialog with the editor's four checkboxes?**
Proposed: the submenu. It is one click for the common case (one set), and it is "right from there". The cost is that giving an item two sets takes two trips through the menu, and an outfit would prompt twice. If two-set items turn out to be common, the alternative is a **Pronoun guidance…** entry that opens one dialog holding `WardrobePronounGuidanceField` and, for an outfit, the pieces choice as a radio group beneath it. That is one dialog for everything, at the price of a click more in the common case. A middle path, keeping the menu open after a toggle, is not proposed: it makes these entries behave unlike every other entry in the menu.

**Q2. Delta or overwrite for the pieces?**
Proposed: delta (the same tick or untick on each piece), for the shared-piece reason given under [What is written](#what-is-written). Overwrite ("make every piece match the outfit") is simpler to describe and guarantees a uniform result, but it destroys deliberate per-piece guidance.

**Q3. Should the pieces include nested outfits and their pieces?**
Proposed: yes, transitively, to match what "bring the components along" already means for move and copy.

**Q4. Should the prompt also be offered when the outfit itself would not change?**
Proposed: no. The only such case is **Everyone** on an outfit that already has no guidance, and that entry is disabled. If a "sweep the pieces" action is wanted for that case, enabling **Everyone** on outfits whenever any piece has guidance is a small addition.

**Q5. Should a borrowed outfit's row offer the entry when the operator could manage it in its own wardrobe?**
Proposed: no. It follows `canManage`, like **Edit**. The operator browses to the owning wardrobe to change it.
