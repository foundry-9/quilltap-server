# L6 — The Salon's tools: what the census still lists, where Angular differs from React, and what waits for other lanes

The specs are in `web/src/app/surfaces/salon-tools/` and `web/e2e/l6/`.

## Census lines

Each line is one the census prints for L6 (`npx tsx scripts/port-census.ts L6`), with its reason (spec 2 §5.9).

Asked or drawn by another file of the port, outside the lane's directory:

- `api: /api/v1/chats/[id]?action=update-tool-settings` — asked through `SalonSession.change`, so that a read of the chat which overlaps it does not undo it (L4). `web/e2e/l6/settings.spec.ts`, "a tool is switched off in a chat", saves one.
- `api: /api/v1/system/agent-runs` — `web/src/app/data/agent-runs.ts` asks it. `agent-run-log.spec.ts` sees the request.
- `key: read agentRuns.scope` — `web/src/app/data/agent-runs.ts` reads it. `agent-run-log.spec.ts` sees the answer drawn.
- `string: Came to nothing` — `web/src/app/ui/agent-run-progress.ts` (L15), which the run log draws its calls with.
- `string: Done` — `web/src/app/ui/agent-run-progress.ts` (L15).
- `string: Image generation complete!` — `web/src/app/surfaces/salon/live-tools.ts` (L3), which follows the turn's frames.
- `string: Image generation failed:` — `web/src/app/surfaces/salon/live-tools.ts` (L3).
- `string: generated.` — `web/src/app/surfaces/salon/live-tools.ts` (L3).

Never drawn in React:

- `string: RNG` — the caption of the dice button's `palette` form. Nothing mounts it: `ComposerGutterTools` asks for `variant="gutter"`.
- `string: Tools` — the caption of the custom-tools button's `palette` form, which nothing mounts either.

The same words, put together differently:

- `string: Default tool settings saved` — the project's dialog hands its words to the shared one. `web/e2e/l6/settings.spec.ts`, "a project’s new chats start without a tool that was switched off", reads it.
- `string: Tool settings saved` — the chat's dialog does the same. `tool-settings.spec.ts`, "save both lists, and the chat has them at once", reads it.
- `string: Request copied to clipboard` — `tool-message.spec.ts`, "opens its request and its response, as they were sent, and copies each", reads it.
- `string: Response copied to clipboard` — the same test reads it.

The same on screen, where one source spells a character as an entity and the census reads the other with it already turned:

- `string: &mdash; any presets kept there are missing from this list.` — `custom-tool-run-dialog.spec.ts`, "are dealt back where the tool still has the parameter; the rest keep theirs", reads it.
- `string: A hand you set aside earlier, dealt back on request. They are kept wherever the tool itself might be: the character&rsquo;s vault, their groups&rsquo; stores, the project&rsquo;s, or Quilltap General &mdash; and the nearest one of a name wins. Saving under an existing name in the same store replaces it.` — `custom-tool-run-dialog.spec.ts`, "are filed in the character’s own vault, or the store chosen, under a name that can be a file’s", reads it.
- `string: Consulting Pascal&rsquo;s ledger&hellip;` — `custom-tool-run-dialog.spec.ts`, "says it is reading while the roster is out", reads it.
- `string: Excluded from every character&apos;s context — the run stays between you and Prospero, and remains in your own view of the salon.` — `run-tool-dialog.spec.ts`, "runs the tool with what was set, reads the chat again and closes", reads it.
- `string: New contrivance&hellip;` — `custom-tool-run-dialog.spec.ts`, "deals the roster, then the chosen tool’s form, and back", finds the button by it.
- `string: Pascal substitutes these when he writes the outcome. They belong to the tool&rsquo;s own messages, which its author places on` — `custom-tool-run-dialog.spec.ts`, "names what the tool quotes, reads and writes", reads it.
- `string: Pascal&rsquo;s Workbench` — the end of that sentence, read by the same test.
- `string: The current connection profile has &ldquo;Allow tool use&rdquo; turned off. No tools will be sent to the LLM regardless of the settings below. To re-enable tools, edit the connection profile in The Forge.` — `tool-settings.spec.ts`, "warn when a character’s profile refuses tools altogether", reads it.
- `string: The outcome is whispered to you alone. No character sees it, and it stays out of every character&rsquo;s context.` — `custom-tool-run-dialog.spec.ts`, "a whispering tool starts private, and one with nothing to set says so", reads it.
- `string: groups apply — group state is not merged here. Edit each group&rsquo;s state from its own page.` — `state-editor.spec.ts`, "says what it inherits", reads it.

## What a person has written is not lost where React loses it

- **The state editor saves what was changed, not all that it shows.** React saves the whole text. In a chat the text is the merged state, so every key the chat inherits is copied into the chat's own tier, where it hides later changes to the project's, the group's or the general state. In any tier it also undoes what a character's tool wrote while the editor was open. Angular reads the tier again on Save and applies only the keys the person changed, added or took out (`applyStateEdit`). `state-editor.spec.ts`, "takes only what was changed: a key it inherits is not copied into the chat" and "keeps what is typed when the state changes meanwhile (#279), and does not undo that change"; `web/e2e/l6/settings.spec.ts`, "a state another hand is writing".
- **It does not write over a file that became unreadable meanwhile.** `state-editor.spec.ts`, "does not write over a file that has since become unreadable".
- **A half-filled form is closed only when told to.** Run Tool, the tool settings and the state editor ask before Escape, the backdrop or a Close button discards what was typed; React drops it. `run-tool-dialog.spec.ts`, "asks before it throws away what was typed"; `state-editor.spec.ts`, "asks before Escape or the backdrop discards what was typed"; `web/e2e/l6/tools.spec.ts`, "a form half filled".
- **A run that ends after its dialog was closed does not close the next one.** `run-tool-dialog.spec.ts`, "one that ends after its dialog was closed does not close the next".
- **A number or JSON field does not rewrite what is being typed.** React turns `1.0` into `1` and lays JSON out again at each key. `schema-form.spec.ts`, "a number keeps what is being typed" and "JSON is not valid until it parses".

## Other differences

- **Copying works over plain HTTP.** A tool card copies through the shared `copyText`, which has a fallback where the browser offers no clipboard.
- **The project's page follows its tool settings.** The project is read again after they are saved, so the count on the Model Behavior card is right at once.

- **The composer's command list goes away when a command opens a dialog.** In React it comes back over the dialog and stays there until something is pressed.

- **The Call Board draws an operator's run of a tool as its card.** React hands every notice to `MessageRow`, which prints the JSON the run is kept in; its chat column draws the card. `call-board.spec.ts`, "draws an operator’s run of a tool as its card, not as the JSON it is kept in"; `web/e2e/l6/tools.spec.ts`, "on the Call Board".

## React's faults, ported as they are

- Letting go of a lost picture on a tool card sends two deletes, one to `/api/v1/images/<id>` and one to `/api/v1/chat-files/<id>`; the second may fail and say so.
- A plugin's tool that carries no plugin name is given a group whose switch does nothing to it.
- "Reset State" is offered in a chat that holds no state of its own and only inherits.
- When the server refuses the list of tools, Run Tool shows an empty list and says nothing.
- A pointer at rest where the composer's command list opens lights the command under it, so Enter runs that one and not the one typed. The list is the editor's (`ui/typeahead-menu.ts`), and React's does the same.
- The dice menu is a `role="menu"` holding steppers and number fields, which that role does not allow (axe: `aria-required-children`). `web/e2e/l6/tools.a11y.ts` lists it.

## Waiting for another lane

- **L4:** Tools…, Run Tool and State… in the chat's sidebar open `SalonDialogs.open('tool-settings')`, `open('run-tool')` and `open('state-editor')`. `web/e2e/l6/settings.spec.ts`, "from the chat’s sidebar", is marked for it.
- **L27:** Pascal's Workbench. The buttons open the `custom-tools` tab, which says it is not ported.
