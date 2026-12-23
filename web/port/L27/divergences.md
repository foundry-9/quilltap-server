# L27 — Pascal's Workbench: what the census still lists, where Angular differs from React, and what waits for other lanes

The specs are in `web/src/app/surfaces/custom-tools/` and `web/e2e/l27/`.

## Census lines

Each line is one the census prints for L27 (`npx tsx scripts/port-census.ts L27`), with its reason (spec 2 §5.9).

Never drawn in React:

- `string: Setting up the bench…` — shown when there is nothing to load and nothing loaded. A new definition starts loaded, a copied one is loaded while the editor first renders, and a file shows "Fetching the card from its store…" until it is read.

The same words, handed on under another name (an input called `hint` or `label`, which becomes the `title` or `aria-label` on screen):

- `string: Operand parameter` — `conditions.spec.ts`, "compares with a parameter that will do", finds the list by it.
- `string: This condition is richer than the form authors. Edit it in the raw JSON.` — `side-effects-section.spec.ts`, "shows a condition it does not write, and leaves it", draws the badge.
- `string: This field draws from an object the rolling character carries. Edit $inventory references in the raw JSON, or swap to a literal.` — `number-or-param-field.ts` gives it to the badge. `builder-form.spec.ts` draws the same badge.
- `string: This field draws from persistent state. Edit $state references in the raw JSON, or swap to a literal.` — the same.
- `string: This operand draws from an object the rolling character carries. Edit $inventory references in the raw JSON.` — `condition-chip.ts` gives it to the badge.
- `string: This operand draws from persistent state. Edit $state references in the raw JSON.` — the same.
- `string: Matches only when the stored value is a number — anything else fails the test, fail-soft, never an error.` — `gate-section.ts` gives it to the ⓘ.
- `string: Matches only when the stored value is text — anything else fails the test, fail-soft, never an error.` — the same.

The same words, put together differently:

- `string: Plain prose, a template like an outcome message:` — the log line's hint is one string in `side-effects-section.ts`; the side-by-side screenshots read the same.
- `string: {{state.path}}` — part of that hint.
- `string: and friends are filled in when the deal is done. The line is entered in the ledger against this chat and the rolling character, where the log_grep and log_read tools may find it again.` — part of that hint.
- `string: &rdquo; covers` — `side-effects-section.spec.ts`, "warns when the slot is not one the piece covers", reads the whole line.
- `string: ⚠ &ldquo;` — the start of that line.

The same on screen, where one source spells a character as an entity and the census reads the other with it already turned:

- `string: &apos;broken pick&apos;` — `side-effects-section.ts`, the hint under the effects.
- `string: &ldquo;` — `workbench-library.spec.ts`, "lists every tier, and refuses a store that has the name".
- `string: &rdquo; is already on the table in` — `workbench-editor.spec.ts`, "offers the one already there".
- `string: &rsquo;s` — `side-effects-section.spec.ts`, "asks whose wardrobe to browse", reads the vantage's lines.
- `string: &rsquo;s groups, and` — the same.
- `string: &rsquo;s own` — the same.
- `string: &rsquo;s store;` — `wardrobe-vantage-select.ts`, the line about the project the file lives in.
- `string: A custom tool is a small JSON file in any document store&rsquo;s` — `workbench-library.spec.ts`, "deletes one only when told to", draws the empty library.
- `string: A key the character lacks never matches. So an &ldquo;only show if&rdquo; withholds the tool from a character with no sheet at all, while a &ldquo;do not show if&rdquo; still offers it to them.` — `conditions.spec.ts`, the gate's tests draw it.
- `string: Carries keys this build doesn&rsquo;t know:` — `workbench-editor.spec.ts`, "names what this build does not know", reads it.
- `string: — they&rsquo;ll be kept as-is.` — the end of that line.
- `string: Consulting Pascal&rsquo;s ledger&hellip;` — `workbench-library.spec.ts` waits for it to go.
- `string: Dice notation like &ldquo;3d6+2&rdquo; or &ldquo;1d20&rdquo; (` — `builder-form.spec.ts`, "reads dice as they are typed", reads it.
- `string: Metadata tests read the invoking character&rsquo;s` — `proving-bench.ts`, the fact sheet's hint.
- `string: None declared. An effect lets a roll record its consequences — tick a counter in the story&rsquo;s state, note a fact on the rolling character&rsquo;s sheet, put a garment on them or take one off, hand them an object or take one away, file a document — applied server-side as part of the deal, beyond any model&rsquo;s power to fudge.` — `side-effects-section.spec.ts`, "begins with a prefix", reads its start.
- `string: Optional. When no row tests the consult&rsquo;s answer, the table is dealt first and the model is simply told this, rather than asked to work the verdict out for itself.` — `conditions.spec.ts`, "offers a brief once a model is consulted", draws it.
- `string: Rolls the dice an object the rolling character carries names in its metadata — a sword whose metadata.damage reads &ldquo;2d6&rdquo; rolls 2d6. The object is found by id, title or name; when it is absent, or its value is not dice notation, the fallback is rolled instead.` — `builder-form.spec.ts`, "may be the dice an object names", draws it.
- `string: Tested before the deal, against the invoking character&rsquo;s` — `gate-section.ts`, the gate's hint.
- `string: What Save would write — the form&rsquo;s teaching surface.` — `proving-bench.spec.ts`, "shows the file as it would be saved", draws it.
- `string: a single chat&rsquo;s roster seats; the surplus is left off the table at deal time.` — `workbench-library.spec.ts`, "or a store holds more than a chat can seat", reads it.
- `string: files the oracle&rsquo;s answer. The house names the file itself, from the date and the title, and never overwrites a thing.` — `file-effect-fields.ts`, the hint under a filing.
- `string: references against. A path that is absent or the wrong type falls back to the reference&rsquo;s own fallback.` — `proving-bench.ts`, the mock state's hint.
- `string: — it may be unreachable, reachable only with other parameter values, or gated on metadata this sheet doesn&rsquo;t carry.` — `proving-bench.spec.ts`, "says where ten thousand hands fell", reads its start.

## What a person has typed is not lost where React loses it

- **The form stays after a rename.** React's editor asks for its file again after every save. After a rename that file is gone, so a second or so later the form is replaced by an error and "Back to the library", with whatever was typed since. `workbench-editor.spec.ts`, "is given to the file too: the new one written, then the old one deleted, and the form stays"; `web/e2e/l27/workbench.spec.ts`, "is still there when a renamed file has been saved".
- **A tab holding unsaved work asks before it closes.** React asks only on its own Library button. "Open the existing one instead", in the save dialog, asks too. `workbench-editor.spec.ts`, "asks before unsaved work goes"; e2e, "is asked about before its tab is closed".
- **What is typed during a save is still unsaved after it.** React shuts the form's fields for the save, which takes the caret away, but not the JSON box: what is typed there meanwhile is marked as saved. `workbench-editor.spec.ts`, "leaves the field being typed in open".
- **A parameter's references survive its name being cleared.** React carries the new name to everything that used the old one each time the field is left. Left empty, or holding another parameter's name for a moment, every reference is rewritten to that, and cannot be told apart afterwards. `builder-form.spec.ts`, "keep what refers to them when a name is cleared" and "do not take over another’s references"; e2e, "is not made over by a parameter’s name left empty for a moment".
- **The bench keeps what was typed on it** when it is hidden, when the JSON is shown, and when the sheet's or the oracle's mode is changed and changed back. React forgets it. `workbench-editor.spec.ts`, "keeps the bench as it was left behind it"; `proving-bench.spec.ts`, "keeps what was typed when the mode is changed and changed back"; e2e, "on the bench is there when the bench is shown again".
- **A character whose vault the file lives in does not push aside a sheet being typed.** The list of stores may land after typing has begun. `proving-bench.spec.ts`, "is not pushed aside by a character the editor opens on late".
- **A reference stays a text box until it is left.** React turns it into a chip as soon as what is typed so far names something, so "Linen Coat" cannot be typed where there is a "Linen". `side-effects-section.spec.ts`, "keeps the box a longer name is being typed in".
- **A refused save says why.** In React any 409 opens "The file has moved under your hand": for a new file it shows nothing at all, and for a copy its "Overwrite with mine" writes over the original instead. Angular asks only when the file it was opened from has changed. `workbench-editor.spec.ts`, "is not taken for a changed file" and "never writes over one that is there".
- **A rename whose old file cannot be deleted leaves the editor on the new one.** React stays on the old one, unsaved. `workbench-editor.spec.ts`, "is saved, and says so, though the old file would not go".

## Other differences

- **A condition on something no longer on offer names it.** With the consult switched off, or the parameter deleted, React's list shows "Value". `conditions.spec.ts`, "names a subject that is no longer on offer".
- **A default drawn from an object is shown as a badge.** React shows `[object Object]` in a box. `builder-form.spec.ts`, "show a default drawn from state or an object".
- **"New contrivance…" from a chat opens a new definition when the Workbench is already open.** React brings the tab forward and leaves it as it was. `workbench-library.spec.ts`, "turns to a new definition when it is asked for one while open".
- **A lock is said plainly.** The server's word is "Locked". `proving-bench.spec.ts`, "says plainly that the house is locked".
- **A fault in a parameter's Max is written out under it.** React marks the box and says nothing.
- **"The exact bytes" can be scrolled from the keyboard.** `web/e2e/l27/workbench.a11y.ts` lists React's.
- **There is a space in "from Thornfield’s wardrobe".** React's line reads "Thornfield’swardrobe".

## React's faults, ported as they are

- Changing an effect's value from an expression to a number clears what was typed.
- The repair notice stays after a mended file is saved, until the form is chosen.
- "New contrivance…" asked for a second time in a tab that already opened on a new definition only brings the tab forward: the workspace sees the same request.
- The raised hands beside "Title" and "Chip label" are under 24 pixels (axe `target-size`). `web/e2e/l27/workbench.a11y.ts` lists it for both UIs.

## Waiting for another lane

Nothing.
