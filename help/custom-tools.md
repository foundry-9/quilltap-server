---
url: /settings?section=custom-tools
---

# Custom Tools

> **[Open this page in Quilltap](/settings?section=custom-tools)**

A custom tool is a small action you define yourself, with a chance roll and a table that says what each result means. Examples are "pick the lock", "check the detector" or "draw a card". Characters (the AI models playing them) can use these tools, and so can you. The roll happens on the server, and Pascal the Croupier, Quilltap's dice and game-tools helper, announces the result in his own message. A character cannot write that message, so a model cannot decide that its own lockpicking succeeded. Regenerating a reply does not roll again.

Use custom tools when you want the outcome of something in a story to be settled by chance, by a character's recorded stats, or by what a character is carrying, instead of by whoever writes the next message.

A "tool" in this sense is something a model can call during a chat. A model decides to call it, Quilltap runs it, and the result goes back into the conversation.

## Quick start

1. Open the **Salon** (Quilltap's chat screen) and choose a chat.
2. Open the Scriptorium (Quilltap's document stores) and pick a store the character can reach, such as the project's store or the character's own vault (the document store Quilltap keeps for that character). See [The Scriptorium](mount-points.md).
3. Create a folder named `Tools` at the top of the store.
4. Inside it, create a file named `unlock.tool.json` with the example under "A first tool" below.
5. Return to the chat. The tool is available at once; there is nothing to restart.

You do not have to write the JSON by hand. [Pascal's Workbench](pascals-workbench.md) is a visual editor (at `/custom-tools`) with a library of every tool, a form that cannot produce an invalid file, a proving bench for dry runs and a ten-thousand-roll audit, and a repair mode for files that would not load. Its live JSON preview is also a good way to learn the format. Open it with the **Open Pascal's Workbench** button on the **Custom Tools** settings card.

## Where tool files live

Quilltap looks for a folder called `Tools` at the top of any document store and reads every file in it whose name ends in `.tool.json`. Each file holds one tool.

- Quilltap does not create the `Tools` folder for you. Create it when you want your first tool.
- The file name does not matter. A tool's identity is the `name` inside the file, so `lockpicking.tool.json` can contain a tool named `unlock`.
- A tool file can only be directly inside `Tools`. A subfolder is not read.

## A first tool

Copy this into `Tools/unlock.tool.json`:

```json
{
  "$schema": "/schemas/qtap-custom-tool.schema.json",
  "name": "unlock",
  "description": "Attempt to pick the lock.",
  "parameters": {
    "bonus": {
      "type": "number",
      "default": 0,
      "description": "Skill bonus added to the roll.",
      "min": 0,
      "max": 10
    }
  },
  "roll": { "min": 0, "max": 1, "offset": { "$param": "bonus" } },
  "outcomes": [
    { "when": { "gt": 0.60 }, "message": "The lock clicks open.",   "state": "success" },
    { "when": { "lt": 0.30 }, "message": "Still locked.",            "state": "failure" },
    { "when": true,           "message": "The lock is giving way…",  "state": "partial"  }
  ]
}
```

The `$schema` line is optional at run time. Keep it: a good text editor uses it to complete field names and flag mistakes before Quilltap does. Quilltap ignores an unknown key at the top level of the file, but it refuses a misspelled key anywhere deeper (inside a `when`, an outcome, an effect and so on).

If you would rather see every key at once, the repository has two complete examples, `docs/developer/CUSTOM_TOOL_SPEC.json` and a dice version, `docs/developer/CUSTOM_TOOL_SPEC_DICE.json`. Both are valid and can be copied.

## Name, title and description

**`name`** is the tool's identity and the string characters use to call the tool. It must start with a lowercase letter, and the rest can be lowercase letters, digits, underscores and hyphens, up to 64 characters in all. Parameter names follow the same rule.

**`title`** is optional display text. Pascal's announcement and the chip above the message use it. If you leave it out, Quilltap builds one from the name by turning underscores and hyphens into spaces and capitalizing each word. Write a title when that is not what you would have said: `saving_throw` might be "Save vs. the House". Characters never see the title; they know the tool only by its name.

**`description`** is how a character decides whether this is the tool it wants. Describe what the tool does in the story ("Attempt to pick the lock"), not what it does with numbers ("rolls 0 to 1 against thresholds"). A story-style description gets more natural play from the model.

## Parameters

A tool can have up to eight parameters. Each one has a name, a `type` (`number`, `integer`, `string` or `boolean`), and a `default`. The default is required, so a character that calls the tool without filling everything in still gets a sensible roll instead of an error. A `description` (up to 500 characters) tells the character what the parameter means. A default can also be a `$state` or `$inventory` reference, described below.

On number and integer parameters you can set `min` and `max`. They are enforced: any value that arrives is clamped into the range first. A `bonus` of 900 on a parameter with `max` 10 becomes 10. An `integer` parameter also rounds what it receives to a whole number, and a number that arrives as text (for example `"3"`) is accepted. Setting `min` or `max` on a string or boolean parameter is refused when the file loads.

## The roll

A tool rolls in one of two ways.

**A range.** Quilltap draws a number evenly from `min` up to, but not including, `max` (0 and 1 if you leave them out), then applies the same steps in the same order every time. If `min` ends up above `max` when the tool runs, the run fails with an error:

```
value = raw × multiplier
value = value + offset
if round: value = the nearest whole number
```

Each of `min`, `max`, `multiplier` and `offset` can be a plain number, a reference such as `{ "$param": "bonus" }` to one of your number parameters, or a reference such as `{ "$state": "path", "fallback": 0 }` to persistent state (explained below). Rolls and comparisons allow only these references. They have no formulas, and nothing in them is evaluated. This is deliberate, because it lets Quilltap catch a typo when the file loads instead of hours into a scene. The one place a small arithmetic grammar exists is the `value` of a side effect, described later.

**Dice.** Write dice notation as a string:

```json
{ "roll": "1d20" }
```

`3d6+2`, `2d10-1` and `d20` all work. A die can have 2 to 1000 sides, you can roll up to 100 of them, and the flat modifier can be up to 1000 either way. With dice, the value your outcomes test is the total including the modifier. Dice are written out literally; a `$param` cannot go inside the notation.

If you leave `roll` out entirely, the tool rolls a plain number between 0 and 1.

## Outcomes

`outcomes` is an ordered table. Quilltap reads it from the top and uses the first row that matches. A tool can have up to 32 outcomes. Each row has a `when`, a `message` and a `state`.

The last row must have `"when": true`, which matches anything. Quilltap refuses to load a tool that does not end this way, because a gap in the table could produce a roll that matches nothing. For the same reason, a `true` anywhere except the last row is also refused, since every row below it would be unreachable.

`state` is one of `success`, `partial`, `failure` or `info`. It tints Pascal's announcement: the bar above the message and the mark beside Pascal's name use the same colored edge, so you can see how a roll went without reading it. The Workbench uses the same colors. You never write any styling.

### Writing a `when`

A `when` is either `true` or an object of comparisons. The comparisons are `gt`, `gte`, `lt`, `lte`, `eq`, `neq`, and, for text, `contains` and `ncontains`. If one object holds several comparisons, all of them must hold. A middle band looks like this:

```json
{ "when": { "gte": 0.30, "lte": 0.60 }, "message": "…", "state": "partial" }
```

For "or", write the `when` as a list of such objects. The row matches if any one object matches:

```json
{ "when": [ { "gte": 0.90 }, { "inventory": { "lucky charm": { "eq": "equipped" } } } ],
  "message": "Fortune smiles, whether by the dice or by the charm.", "state": "success" }
```

Inside each object the tests are ANDed, so AND binds tighter than OR: `[ {A, B}, {A, C} ]` means "A and B, or A and C". There is one level only. You cannot nest lists or use parentheses, and a list can hold at most eight objects. To write "(B or C) and A", write `[ {A, B}, {A, C} ]`.

Misspelled keys are refused. A `when` containing `gt3` is rejected when the file loads rather than quietly ignored.

### What a `when` can ask about

Bare comparisons test the rolled value. You can also test other things in the same object, and everything you name must hold.

| Key | What it tests |
|---|---|
| bare `gt`, `gte`, and so on | the final value, after the transformation |
| `roll` | the raw number, before the transformation |
| `params` | what the tool was actually called with, by parameter name |
| `metadata` | values on the rolling character's fact sheet |
| `progress` | how far along one of that character's timed progressions is |
| `inventory`, `inventoryCount`, `inventoryAggregate` | what that character carries |
| `llm` | what the tool's consulted oracle answered, if it keeps one |

For example, "the value exceeded 1 and the scale was set past 12":

```json
{ "when": { "gt": 1, "params": { "scale": { "gt": 12 } } }, "message": "…", "state": "success" }
```

Use `roll` when a multiplier or offset has moved the value far from what the dice did. A raw draw in the bottom fiftieth is a fumble however much you later multiplied it, and only `roll` can say so.

`params` compares numbers with the four ordering comparisons, and strings or booleans with `eq` and `neq`. Asking whether the string `"brass"` is greater than 1 is refused when the file loads.

`contains` and `ncontains` ask whether a text value holds a substring. `{ "params": { "cargo": { "contains": "opium" } } }` matches `"silk, opium, brandy"`. The substring must not be empty, and you cannot use it on a number parameter. Both rules are checked when the file loads. On `params` and `metadata` the search is exact and case-sensitive.

You can compare against another parameter instead of a fixed number by writing `{ "$param": "difficulty" }` where the number would go. This is an opposed check:

```json
{ "when": { "gte": { "$param": "difficulty" } }, "message": "Beaten, by exactly enough.", "state": "success" }
```

The same works for a substring: `{ "contains": { "$param": "searchTerm" } }`.

## Using a character's fact sheet: `metadata`

A character's fact sheet is the `metadata.json` file at the root of their character vault. It holds whatever keys you chose to write there. See [Editing Characters](character-editing.md). A `metadata` test lets one table treat different characters differently:

```json
{ "when": { "gt": 0.60, "metadata": { "hasAnsibleAccess": { "eq": true } } },
  "message": "The ansible flickers to life.", "state": "success" }
```

The comparisons are the same as above, including `contains`, `ncontains` and `{ "$param": "…" }` operands. For example, `{ "metadata": { "clearanceLevel": { "gte": { "$param": "required" } } } }` compares what the character has with what the caller asked for.

### When a character does not have the key

A test that cannot be answered simply does not match. There is no error and no message in the chat. The row is skipped, and the table keeps reading until it reaches a row that matches, usually your final `true` row. Metadata keys are yours to invent per character, so a tool file cannot know which characters have which keys. A table that branches on a key must therefore still say, in its last row, what happens to everyone else.

The same quiet non-match applies in these cases:

- **The key is missing.** This includes `neq` and `ncontains`: a character with no `faction` key does not match `{ "faction": { "neq": "Ordo Ferrum" } }`, because having no entry is not the same as having a different one.
- **The key holds a list.** Lists are compared entry by entry. `eq` holds when any entry equals the value, `neq` when no entry does, `contains` when any entry contains the text, and `ncontains` when none does. Matching is exact and case-sensitive. A list cannot be ordered, so `gt` and its relatives never match. An empty list is a real value: `neq` and `ncontains` hold against it, and `eq` and `contains` do not.
- **The key holds an object**, or a list with anything other than plain values inside. Nothing can be compared, so nothing matches.
- **The key holds the wrong type.** Ordering a string, searching a number with `contains`, or testing a number for `eq` against a string does not match. The same mistake on `params` is refused when the file loads, because a tool declares its own parameters. A fact sheet is not known when the file loads. (A `neq` against a value of a different type does match, since the two really are not equal.)
- **`null` cannot be tested.** There is no way to write `{ "eq": null }`.

Because a metadata row only wins when its tests held, a metadata branch gives no sign of why a character fell through. If a table is not behaving, check the character's sheet first, not the tool.

## What a character is carrying: `inventory`

Where `metadata` asks what a character is, `inventory` asks what they have. It looks at the objects in [the Inventory](inventory.md) that the character carries or can reach in this chat. The key is the object's id, title or name, without regard to case, and the test asks which of four states the object is in:

| State | Meaning |
|---|---|
| `equipped` | on their person in this chat |
| `carried` | in their own vault, but not equipped here |
| `reachable` | on a shared shelf (a group's, the project's, or Quilltap General) and not equipped |
| `absent` | nowhere within their reach |

```json
{ "when": { "inventory": { "crowbar": { "eq": "equipped" } } },
  "message": "{{inventory.crowbar.title}} makes short work of it.", "state": "success" }
```

Only `eq` and `neq` are allowed, since states have no order. If several objects answer to the same name, the best state wins, in the order equipped, carried, reachable, absent.

**`inventoryCount`** counts how many objects of one kind (the same name) the character has equipped, and takes the ordinary number comparisons: `{ "inventoryCount": { "lockpick": { "gte": 2 } } }`.

The object name is a template, so `{ "inventory": { "{{params.weapon}}": { "eq": "equipped" } } }` lets whoever uses the tool say which weapon they mean.

**A run nobody made has no inventory.** When you roll from the composer without choosing a character, every `inventory` and `inventoryCount` test fails to match, including `{ "eq": "absent" }` and `{ "lt": 1 }`. Only a real character's bag can read as absent or zero.

### Everything they carry: `inventoryAggregate`

`inventory` asks about one named object. `inventoryAggregate` asks about all of them: "is anything she carries a suppressor?" or "what is the best `toolVersion` among the gadgets in her hand?" Its key is written `<scope>.<field>`.

The scope says whose objects are counted. Each scope includes the one above it:

| Scope | Objects counted |
|---|---|
| `equipped` | everything equipped in this chat |
| `owned` | everything in their own vault, equipped or not |
| `reachable` | everything they can see: their own, the group's, the project's, and Quilltap General |

Archetypes (templates for objects), archived objects and kits are never counted. An instance carries its archetype's `metadata` as though it were its own.

The field says what is read from each object:

| Field | What is compared |
|---|---|
| `count` | how many objects there are |
| `names` | a list of their names |
| `titles` | a list of their titles (or names, where there is no title) |
| `metadata.<key>` | a list of their values for that metadata key; a value that is itself a list contributes each entry |
| `metadata.<key>.min`, `.max`, `.sum` | a number folded from the numeric values |
| `metadata.<key>.count` | how many of them have a number there |

Lists are compared entry by entry, by the same rules as a list on a fact sheet, and cannot be ordered. For example:

```json
{ "inventoryAggregate": { "equipped.metadata.toolAbilities": { "contains": "suppress" } } }
{ "inventoryAggregate": { "equipped.names": { "eq": "ansible resonator" } } }
{ "inventoryAggregate": { "equipped.metadata.toolVersion.max": { "gte": 4 } } }
```

The first matches an equipped object whose `toolAbilities` is `"suppress, amplify"` or `["suppress", "amplify"]`. Each entry is searched separately, so a word cannot straddle two entries. The second is an exact match, so it does not match "ansible resonator mk2" or "Ansible Resonator". The third holds when the largest numeric `toolVersion` among equipped objects is 4 or more.

If nothing in scope has a number under that key, `.min`, `.max` and `.sum` are absent, and every test against them fails to match, including `{ "gte": 0 }` and `{ "lt": 0 }`. `.count` is always present and reads `0`. To order a list you must fold it first: `{ "equipped.names": { "gt": 1 } }` has no answer, and the Workbench says so.

A metadata key whose own name ends in `.min`, `.max`, `.sum` or `.count` is read as that fold. If your objects keep a key called `stats.max`, ask for `stats.max.max`.

The key is always literal (it names a scope and a field, never an object), but the value you compare against can be a `{ "$param": … }` reference. As with the other inventory tests, a run nobody made has no inventory, so every `inventoryAggregate` test fails to match. With a real character, an empty scope is a fact: `equipped.count` reads `0`, and `equipped.names` is an empty list.

### Reading a value out of an object: `$inventory`

A roll, a comparison or a parameter default can take a value from an object's metadata with a `$inventory` reference:

```json
{ "roll": { "$inventory": "sword.metadata.damage", "fallback": "1d4" } }
```

Write the object, then `.metadata.`, then the key. As the whole `roll`, the fallback must be dice. A sword whose metadata says `"damage": "2d6"` rolls 2d6. A character with no such sword, or a sword with no such key, rolls 1d4. Elsewhere, the fallback's type is the reference's type, as with `$state`. A `$inventory` reference cannot be used in a gate (see "Who may use a tool").

## Timed progress: `progress`

A character can carry progressions, which are named spans of time with a start and an end, such as a recharging cannon, a pregnancy or a burning fuse. Some have no end and only count up, such as a child's age. See [Character Progressions](character-progressions.md). A `progress` test asks about one, keyed `"<identifier>.<field>"`:

```json
{ "when": { "progress": { "cannon.complete": { "eq": true } } },
  "message": "The coils are full. The gun speaks.", "state": "success" }
```

Every field is worked out from the clock at the moment of the roll. Nothing is stored and nothing can go stale.

| Field | What it holds |
|---|---|
| `complete`, `started` | true or false |
| `state` | `pending`, `active` or `complete` |
| `percent` | a number, not limited to 0 to 100; a progression a fortnight overdue reads well past 100, and one that has not started reads below 0 |
| `elapsedMs`, `remainingMs` | milliseconds; `remainingMs` goes negative once the end is past |
| `startTime`, `endTime` | milliseconds since the epoch, so they compare and add like any number |
| `elapsed`, `remaining` | the same spans written as text, such as "2 minutes, 10 seconds" |
| `name` | the progression's display name |
| `quantity` | the current amount, when the progression fills one |
| `public` | true when others may know of it (the default), false when private |
| `openEnded` | true when the progression has no end and only counts up |

A progression with no end is never `complete` and has no `percent`, `remainingMs`, `endTime` or `remaining`. A test on one of those fields does not match, the same as a field that does not exist. To give it an end, write an `endTime` with a `progress.` effect.

The comparisons are the same eight, ANDed the same way, and `{ "$param": … }` operands work. As with metadata, a character who carries no such progression does not match, and neither does a field name that does not exist. Your final `true` row decides what that means.

Neither `run_custom` nor the `state` tool lets a model set a progression's due date. Progressions change when you edit them, or when a tool's own `progress.` effect writes to them on the server.

## Persistent state: `$state`

A table can read the chat's persistent state, the JSON ledger that the `state` tool keeps. It uses the same four-level lookup (chat, then project, then group, then general), resolved from the rolling character's point of view. See [Chat State](chat-state.md). Wherever a `{ "$param": "…" }` reference can go (a roll bound, a comparison operand or a parameter default), a `$state` reference can go instead:

```json
{ "$state": "weather.wind", "fallback": 0 }
```

The `fallback` is required. It sets the reference's type when the file loads (a number in a roll field, a string for a `contains` needle), so a mistyped reference is caught at load. It also guarantees the reference cannot fail at run time: if the path is missing or holds the wrong kind of value, the fallback is used instead.

Paths use the same dot-and-bracket notation as the `state` tool, for example `player.health` or `inventory[0].name`. A key that contains spaces or literal dots cannot be reached by a path, so give your state keys plain names.

You can also put state in a message with `{{state.path}}`. If the path is missing, or holds a list or an object instead of a single value, the placeholder is left as written.

In the Workbench, the proving bench has a **Mock state** field beside the fact sheet. Type a JSON object there to stand in for the state while you test. Leave it empty and every reference takes its fallback.

## Using an oracle: `llm`

Some questions are partly judgment, such as "does the forged invitation pass inspection?". For those, a tool can consult an oracle, which is a language model asked one question. Add an `llm` block beside `roll`:

```json
"llm": {
  "prompt": "A forged invitation scored {{value}} out of 10 for craftsmanship, presented by someone whose composure is {{metadata.composure}}. In one word, YES or NO: does the doorman wave it through?",
  "errorMessage": "The doorman squints at the card, and the moment stretches on unresolved."
}
```

A run then pauses after the roll and sends the filled-in `prompt` to your instance's cheap utility model, the same small model that titles chats and files memories. You choose it in your cheap-model settings. If you have not marked one, Quilltap uses your first connection profile. In a chat the Concierge has flagged for the uncensored route, the consult goes to the uncensored profile instead. The prompt accepts every placeholder a message does except `{{llm}}` itself. Ask for the shape of answer your table will test: a single word, a number, or a sentence.

Each consult is one extra model call per run. On a paid provider that costs money, usually a small amount, but more if you raise `maxOutput` and the model uses the room. A run whose result would not use the answer does not ask at all (see "When the oracle is not asked" below).

The oracle described here is asked one question and knows nothing but your prompt. For an oracle that reads your stores before it answers, see "An oracle that looks things up" further down.

Characters playing in the scene are told only that the tool consults an oracle. They never see the prompt.

### Testing the oracle's answer

The answer, plus whether the oracle answered at all, can be tested with the `llm` subject:

```json
{ "when": { "llm": { "ok": false } },  "message": "{{llm}}",                       "state": "failure" },
{ "when": { "llm": { "eq": "YES" } },  "message": "The rope lifts. \"{{llm}},\" says the doorman.", "state": "success" },
{ "when": true,                        "message": "The doorman is unmoved.",       "state": "partial" }
```

The comparisons are forgiving, as an oracle needs:

- `eq` and `neq` ignore case and surrounding spaces and forgive a trailing full stop. A model that says `yes.` still matches `YES`.
- `contains` and `ncontains` search for a piece of the answer, also ignoring case. `{ "llm": { "contains": "west door" } }` matches "You will find the West Door unbarred".
- `gt`, `gte`, `lt` and `lte` work when the answer reads as a number. Ask the oracle to rate the attempt from 1 to 10 and band the table on the rating. If the answer is not a number, those rows simply do not match.
- `{ "ok": true }` holds only when the consult produced an answer, and `{ "ok": false }` only when it did not.

### When the oracle does not answer

If the provider is down, you have no connection profile at all, the call takes longer than 60 seconds or the answer is empty, the run does not fail and no error appears in the chat. The answer becomes your `errorMessage`, word for word, with `ok` set to false, and the table continues as normal. The technical reason is kept in the roll record and the logs. Decide what silence means for each tool that uses an oracle: put an `ok: false` row near the top, or rely on the final catch-all row.

### Answer length

By default the answer is cut to 8,000 characters. To change that, set `maxOutput` in the block, from 1 up to 100,000. The token budget for the call scales with it. Your `errorMessage` is never cut.

### When the oracle is not asked

Quilltap does not call the oracle when nothing would read its answer. This saves a model call, and it matters most for a researched oracle, which is slow and costs more.

The rule depends on the outcome table:

- If any outcome tests `llm`, the oracle is always asked, because the table needs the answer to choose a row.
- Otherwise the table is dealt first, and the oracle is asked only if something will use the answer: the winning row's `message` contains `{{llm}}`, the `chipLabel` contains `{{llm}}`, or an effect that could still fire tests `llm` or uses `{{llm}}`.

So a table can have a row that never calls a model:

```json
"outcomes": [
  { "when": { "gt": 2 }, "message": "{{llm}}", "state": "success" },
  { "when": true, "message": "ACCESS DENIED. The terminal locks for the night.", "state": "failure" }
]
```

On a roll of 2 or less the second row wins, its message does not use the answer, and no model is called. The roll record for that run has no oracle entry.

### A narrator: let the table decide, then have the model describe it

The doorman is a judgment: the model's answer is the verdict. There is a second use, a narrator, where the roll and table decide what happened and the model only writes it up. A scanner reports "entanglement confirmed" or "not found", and the number has already settled which.

For a narrator, do not write a prompt such as "if {{roll}} is at least {{params.layers}}, report success, otherwise failure". That asks a small model to redo arithmetic the engine already finished, and it will sometimes pick the wrong report. Let the table decide and tell the model the result. Give each outcome a `brief`:

```json
"llm": {
  "prompt": "Write a short scan report for {{params.scan_target}}, in the technical register of the near future. The conclusion you must reach: {{outcome.brief}}. Do not mention that this is fiction or that dice were rolled.",
  "errorMessage": "The ansible link falters."
},
"outcomes": [
  { "when": { "gte": { "$param": "layers" } }, "state": "success",
    "brief": "Report that entanglement with {{params.partner}} is definitively confirmed, at very high confidence.",
    "message": "{{llm}}" },
  { "when": true, "state": "failure",
    "brief": "Report that entanglement was not definitively found, leaving room for observer interference.",
    "message": "{{llm}}" }
]
```

In this arrangement the table is dealt first, the winning row's `brief` is filled in, and only then is the oracle asked. The prompt can quote these:

| Placeholder | Meaning |
|---|---|
| `{{outcome.brief}}` | the winning row's `brief`, with its own placeholders filled in |
| `{{outcome.state}}` | the winning row's state: `success`, `partial`, `failure` or `info` |
| `{{outcome.index}}` | the winning row's position, counting from 0 (the number the roll record keeps) |

The same three placeholders also work in outcome messages, the chip label and effects, where the table has already been dealt. A few rules apply:

- If any outcome tests `llm` (the answer or its `ok`), the oracle has to be asked first, so it cannot see the verdict. A prompt that quotes `{{outcome.…}}` is then refused when the file loads. Choose one: either the oracle judges or the table does.
- A `brief` is written before the oracle speaks, so it cannot quote `{{llm}}` or `{{outcome.…}}`. A `brief` is only used if the tool has an `llm` block.
- A row without a `brief` is allowed. If the prompt reads `{{outcome.brief}}` and that row wins, the placeholder reaches the model as written. The Workbench warns about every such row, and its audit names any that actually fired.
- For wording you need exactly, skip the model and write the conclusion into the row's `message` after `{{llm}}`.

## An oracle that looks things up: `research`

The ordinary oracle knows only what your prompt tells it. That is enough for a verdict or a line of description. It is not enough for a tool that is supposed to know things about your story: an archive terminal, a ship's computer, a records clerk, an informant a character can ask anything.

Add `research` to the `llm` block and the oracle researches before it answers. It reads the recent conversation to work out what is being asked, searches your document stores for what is already established, and then writes the reply your prompt describes. Where your stores have the facts, it uses them. Where they are silent, it invents details that fit.

```json
"llm": {
  "research": "chat",
  "prompt": "You are the Meridian Archive terminal. {{character}} typed: {{params.query}}\n\nReply as the terminal would, in under 200 words.",
  "errorMessage": "The terminal hums, then shows only static.",
  "maxOutput": 1500
}
```

`research` is either `"chat"` or `"instance"`. This is called the reach, and there is no default: you must choose one. Leave `research` out for the ordinary oracle.

Everything else about the oracle works as before: `{{llm}}`, the `llm` subject in a `when`, `errorMessage`, `maxOutput`, and the hold dialog.

### What each reach can read

**`"chat"`** reads only document stores that the character who ran the tool can already read with their own document tools:

- the character's own vault;
- the vaults of the other characters present, if the chat has **Shared Vaults** on;
- the stores of the groups the character belongs to;
- the project's stores, if the character is on the project's roster (see [Project Characters](project-characters.md));
- Quilltap General.

A Markdown file marked `character_read: false` is left out. For a character with System Transparency off, which is the default, no character vault is read, including their own. See [System Transparency](character-system-transparency.md).

If nobody in particular ran the tool, for example you ran it yourself with no character chosen, the reach is that of the whole cast: the vaults and group stores of every character present, the project's stores and Quilltap General.

**`"instance"`** reads everything: every document store and every character's vault, other conversations, characters, memories, groups and projects, and it can run read-only database queries. It ignores `character_read: false`.

An `"instance"` consult runs only when you start the tool yourself: from Run Tool, the tool popup in the chat, or the bench. When a character runs the tool, or a trigger phrase sets it off, the consult does not run, and the tool's `errorMessage` is used instead. For a tool that characters run, use `"chat"`.

Choose `"instance"` with care. Anyone who can run the tool can ask it about anything in your instance, and the answer is posted into the chat where every character present reads it. A secret kept in another character's vault, or in a different story, can come out this way. Use `"chat"` unless the tool really needs more.

### What the researcher is shown

Besides your prompt, the researcher is given the title of the chat, the tool's name, who ran it, and the recent conversation: up to the last 30 messages, and no more than about 12,000 characters. This is how it can answer a question like "and who was her father?" that only makes sense in context.

It sees the conversation as the character who ran the tool sees it. Whispers that character sent or received are included. Whispers between other people are not. If the character joined the chat without **Include chat history in context**, the researcher reads it only from when they joined, apart from established facts. If no character ran the tool, only public messages are included. Tool calls and model reasoning are never included.

Of the Staff's posts, only the ones that are part of the scene are included: the Host's scene-setting and any change to it, established facts, Pascal's earlier results, answers to inline `@Name` questions, and announcements you wrote yourself. The Staff's background notes are left out: project and store information, recalled memories, identity and outfit notes, document notices and the like. They are not conversation, and they would use up the allowance.

The researcher only reads. It cannot write to a store, change state, run another custom tool or search the web. To keep an answer, use a `file` effect (see "Filing a document" under Side effects).

### Which model researches, and how long it takes

A researched oracle does not use the cheap utility model. It uses the engine chosen for `@Brahma` in the Salon: the project's **Inline Brahma Engine** if it has one, then **Engine for @Brahma in the Salon** in Settings (**Games & Tools**, **Brahma Console** card), then your default connection profile. A profile with **Allow tool use** unticked is passed over at each step. Pick a capable model. See [The Brahma Console](brahma-console.md). In a chat set to Unmoderated, the Concierge sends the research to the uncensored profile, as it does for a reply.

Research takes several steps, and each step is a model call. One run can make up to 12 model calls, or fewer if **Let the Console take up to N turns** is set lower. On a paid provider this costs noticeably more than an ordinary oracle.

A researched run usually takes from several seconds to a couple of minutes. The limit is 5 minutes. The chat waits while it works, and the character's reply continues when the answer arrives. Pressing **Stop** ends the research.

### Watching the research

While the researcher works, a progress panel shows what it is doing. It names the tool ("Pascal is making enquiries for …") and adds one line for each step: a search of your document stores, a document it reads, a record lookup, or a database query, which shows the start of its SQL. A line shows a moving quill while the step runs, a check mark when it finishes, and an ✕ if it failed. If the model reasons before it answers, its reasoning appears in a **Thinking** block as it is written.

The panel appears wherever the run was started from:

- in the Salon, just above the composer (the box where you type), when a character runs the tool, a trigger phrase sets it off, or you run it from the `/` menu;
- in the run dialog, when you run the tool yourself;
- in the hold dialog, while a **Re-ask** is out;
- on the proving bench in Pascal's Workbench, when the oracle is set to **Ask it live**.

The panel disappears when the research ends. It is for you only: nothing in it is saved, no character sees it, and it is not sent to a model.

If research fails, runs out of time or steps, comes back empty, or the provider ends the answer without saying why, the result is the same as for any oracle: the answer becomes your `errorMessage` and the run continues. An answer that ended without a reason may be cut short, so Quilltap does not post it or file it.

## Message placeholders

These can be placed in a `message`:

| Placeholder | Meaning |
|---|---|
| `{{value}}` | the final number, after the transformation |
| `{{roll}}` | the raw number, before it |
| `{{dice}}` | the dice breakdown, such as `3d6+2: [4, 2, 6] + 2 = 14` (empty if you are not rolling dice) |
| `{{character}}` | the name of the character who rolled |
| `{{params.bonus}}` | a parameter as used, after defaulting and clamping |
| `{{metadata.faction}}` | a key from the roller's fact sheet |
| `{{state.weather.wind}}` | a path into persistent state |
| `{{progress.cannon.percent}}` | a field of one of the roller's progressions |
| `{{inventory.sword.title}}` | an object the roller carries or can reach: `.title` (or its name when there is no title), `.name`, `.description`, `.state`, or `.metadata.<key>` |
| `{{now}}` | the moment the run began, in milliseconds since the epoch |
| `{{llm}}` | the oracle's answer, or after a failed consult, your `errorMessage` |
| `{{outcome.state}}`, `{{outcome.index}}`, `{{outcome.brief}}` | the winning row's state, position and `brief` |

Anything else in double braces is left exactly as typed. So is a placeholder that cannot be filled in: an `{{inventory.…}}` for an object the roller cannot reach (its `.state` still says `absent`), a `{{metadata.…}}` for a key the character does not have or one that holds a list or object, a `{{progress.…}}` for a progression they do not carry, and a `{{character}}` on a roll nobody in particular made. The visible placeholder tells you which key is missing. If a message depends on `{{metadata.faction}}`, gate its row on `faction` and let the catch-all cover characters without one.

`{{character}}` is the roller and nobody else: the character who called the tool, who said the trigger phrase, or in whose name you ran it. It works in the chip label, the oracle prompt, an effect's expression and a wardrobe item name, so `"{{character}}'s armour"` dresses each roller in their own.

`{{now}}` is fixed for the whole run, so two effects that both use it agree to the millisecond. That is what makes `{{now}} + 600000` a reliable way to say "ten minutes from now".

### Two more examples

A tool that reports a random reading:

```json
{
  "$schema": "/schemas/qtap-custom-tool.schema.json",
  "name": "measure_hawking_radiation",
  "description": "Take a Hawking-radiation reading from the detector.",
  "parameters": {
    "baseline": { "type": "number", "default": 0,       "description": "Lowest plausible reading." },
    "ceiling":  { "type": "number", "default": 1000000, "description": "Highest plausible reading." }
  },
  "roll": { "min": { "$param": "baseline" }, "max": { "$param": "ceiling" }, "round": true },
  "outcomes": [
    { "when": true, "message": "The detector reads {{value}} µK.", "state": "info" }
  ]
}
```

A tool that rolls honest dice:

```json
{
  "$schema": "/schemas/qtap-custom-tool.schema.json",
  "name": "saving_throw",
  "description": "Roll a d20 saving throw against DC 12.",
  "roll": "1d20",
  "outcomes": [
    { "when": { "gte": 12 }, "message": "Saved! ({{dice}})",  "state": "success" },
    { "when": true,          "message": "Failed. ({{dice}})", "state": "failure" }
  ]
}
```

## Naming each run: `chipLabel`

The Salon labels every outcome with the tool that produced it. The chip above the message shows the tool's title, and so does the bold heading of Pascal's announcement. A tool that does many different things per run, such as a dispatcher or a generator, may want each run named for what it did.

Give it a `chipLabel`, a template filled in after the outcome is chosen, which accepts every placeholder a message does:

```json
{ "chipLabel": "Agent lambda — {{params.label}}" }
```

One string labels both the chip and the announcement heading, so they cannot disagree. If you leave it out, or it renders blank, the title is used.

Characters never see the template; like `title`, it is display text. To let the model name the run, declare a string parameter whose description asks for a short label, then quote it:

```json
{
  "parameters": {
    "label": { "type": "string", "default": "", "description": "A short human label for this run — who or what it concerns." }
  },
  "chipLabel": "Agent lambda — {{params.label}}"
}
```

## Trigger phrases

A dice roll typed into a chat is thrown at once. Custom tools can do the same when a certain phrase is said. "I draw my sword" could roll initiative, "Abracadabra" could start a transformation, and "Let us see what the oracle says" could consult the oracle. Add a list of phrases to listen for:

```json
{ "triggers": ["abracadabra", "open sesame"] }
```

A tool can have up to eight phrases, each three to eighty characters long. When a message in the chat contains one, Pascal runs the tool and announces the outcome as he would for any other run.

**This is off by default.** Turn on **Auto-Run Custom Tools on Trigger Phrases** under Settings, in **Games & Tools**, in the **Automation** card. It does nothing while the **Custom Tools** setting is off. Models are never shown the phrases; `run_custom` remains a character's own way to call a tool.

### What counts as a match

A phrase matches when it appears anywhere in the message, in any mixture of capitals. There are no wildcards and no word boundaries. `"fire"` fires on "warm by the fireplace" as readily as on "Fire!". Use a longer phrase if you need precision. A phrase cannot begin or end with a space, and two phrases of one tool cannot differ only in capitals.

### Who can set one off

Everyone who speaks can set one off: you, a character you play (some apps call this a persona), and every character a model plays, including in autonomous rooms. The tool runs as the speaker, using their fact sheet, their groups and their version of the tool if it is defined differently per character. A tool that is gated away from a character cannot be triggered by that character either. When you speak as nobody in particular, the tool rolls as nobody: every metadata test fails to match, and effects that need a character are skipped.

### What is never listened to

Pascal never listens to his own announcements, to answers from Carina, or to remarks from the rest of the staff (the Host, the Lantern, Aurora, Prospero and the Post Office). A Carina question line (`@Name: …`) is also ignored, because it is addressed to the reference desk and not spoken in the scene. See [Carina](carina.md). A character's thinking is ignored too: only what the character says counts, not the reasoning a thinking model writes before its reply, including reasoning that some models write into the reply between `<think>` tags. A regenerated reply fires nothing, just as dice in a regenerated reply are not rolled again.

### How a triggered run behaves

- Every parameter takes its default, since nobody is there to fill in a form.
- Visibility follows the tool's `defaultVisibility`. A tool set to whisper whispers to whoever said the words.
- The announcement lands after the message that caused it.
- A tool runs once per message, however many of its phrases appear. At most four tools run per message. If a sentence contains the phrases of six tools, the first four to appear run and the rest are noted in the logs.
- In [Storyteller Mode](storyteller-mode.md), a character's trigger phrases are held to the tier of the bid you chose. A tool with side effects (a write) needs an Act bid. A tool without them (a read) needs at least Lookup. A phrase above the allowed tier is not heard: nothing runs and nothing is posted. Your own messages, and every turn outside storyteller mode, are unaffected.

### Echoes

Pascal never hears himself, but a character who repeats Pascal's announcement in its own reply says whatever words the announcement contains. If those include the tool's own trigger phrase, the tool runs again on that reply, and possibly on the next. The Workbench warns you when an outcome message, the chip label or an oracle prompt quotes one of the tool's own phrases. Take the warning seriously.

## Side effects: `effects`

A roll can leave a mark. A tool can have an `effects` array of up to 16 entries, applied in order after the table has been dealt. Each effect writes one value into the story's persistent state, or onto the rolling character's fact sheet, or it changes what that character is wearing, carrying or has written in the Log, or it files a document into a store. Because the write happens on the server as part of the roll, a model cannot skip it or fudge it. For example, every failed lockpick can be counted, and a bad enough failure can break the pick, without anyone asking the model to record it:

```json
"effects": [
  { "when": { "outcome": { "eq": "failure" } }, "target": "state.lockpicking.failures",
    "value": "{{state.lockpicking.failures}} + 1" },
  { "when": { "outcome": { "eq": "failure" }, "lt": 0.1 }, "target": "metadata.lockpick",
    "value": "'broken pick'" }
]
```

Every effect's `when` is decided from the roll itself, before any effect writes anything, so one effect cannot change what a later effect's `when` sees. The counter in the first effect must already exist (set it once with the `state` tool; see [Chat State](chat-state.md)). If `state.lockpicking.failures` is missing, the placeholder has no value, so that effect is skipped.

A value-writing effect has three parts.

- **`when`** is optional. If you omit it, the effect fires on every run. It accepts everything an outcome's `when` does, plus one subject only effects can use: `outcome`, the winning row's state. `{ "outcome": { "eq": "failure" } }` fires only on a failure, and `{ "neq": "success" }` fires on anything short of a success.
- **`target`** says where to write. `state.<path>` writes into persistent state, at the level where the key already lives (a counter kept in project state stays in project state), and defaults to the chat for a key found nowhere. If a level's state cannot be read (for example because its `state.json` is not valid JSON), an effect whose key might live there is skipped, so that the value is not saved in the wrong place. `metadata.<key>` writes onto the rolling character's `metadata.json`; everything after `metadata.` is taken as the key, dots included. If that file cannot be read (for example because a trailing comma makes it invalid JSON), effects on the fact sheet are skipped, `progress` effects included. The file is left as it is, and the roll and its other effects still happen. `progress.<id>.<field>` adjusts one of their progressions. Keys beginning with an underscore are reserved, and no tool can write them. See [Chat State](chat-state.md).
- **`value`** is what to write. A JSON number or `true`/`false` is stored as it is. A JSON string is always an expression: a small closed arithmetic with `+`, `-`, `*`, `/`, parentheses, quoted text and the same `{{…}}` placeholders a message takes, such as `"{{value}} * 2"` or `"'rolled ' + {{dice}}"`. Adding a number to text joins them as text. An expression can be up to 500 characters, 64 tokens (numbers, operators, quoted pieces and placeholders) and 8 levels of parentheses.

**Quote literal text inside the expression.** This is the most common mistake:

```json
{ "target": "metadata.lockpick", "value": "'broken pick'" }     ✓
{ "target": "metadata.lockpick", "value": "broken pick" }       ✗ refused when the file loads
```

The unquoted form is two words where the grammar expects an expression, so the file is refused when it loads.

Effects fail softly. An expression that cannot be evaluated at run time (a division by zero, or a `{{metadata.key}}` the roller does not have) skips that one effect and does not cancel the roll. If the store that an effect would write to is frozen in the Scriptorium or being converted, the effect does not happen. The roll still counts, Pascal's message names the kind of change that did not take place, and the character reads the same. A run with no character attached skips `metadata.` writes, including an unattributed roll from the composer. Everything that was written, with its previous value, is kept in the roll's permanent record. The oracle's answer can be written with `"value": "{{llm}}"`, but it is never treated as a number. Route numeric judgments through the outcome table instead.

### Adjusting a progression

`progress.<identifier>.<field>` lets a tool re-arm a countdown. For a cannon that has just fired:

```json
"effects": [
  { "when": { "outcome": { "eq": "success" } },
    "target": "progress.cannon.startTime", "value": "{{now}}" },
  { "when": { "outcome": { "eq": "success" } },
    "target": "progress.cannon.endTime",   "value": "{{now}} + 600000" }
]
```

Combined with an `availableWhen` gate (see "Who may use a tool"), the tool disappears from the list the moment it fires and comes back ten minutes later.

The fields you may write are `name`, `description`, `startTime`, `endTime`, `timeIncrement`, `percentageReport`, `reportFrequency`, `onComplete`, `reportTemplate`, `public`, `quantity.total`, `quantity.unit` and `quantity.precision`. The extra field `remove`, set to `true`, deletes the progression. Any other field, such as `percent` (which is calculated, not stored), is refused when the file loads, with the list of fields you can write.

- **Times take either form.** A number is read as milliseconds since the epoch, which is what `{{now}} + 600000` produces. A string is read as an ISO date and time. Both are stored as ISO.
- **Writing to an identifier nobody created makes it.** The new progression is named for its identifier, starts now, ends an hour later, and is described in a unit chosen from how long the span turns out to be. A tool can therefore start a countdown no human wrote in advance.
- **Effects see each other.** They apply in file order against one working copy, so writing `endTime` before `startTime` is fine.
- **The character is told at once.** Every progression a run touches is marked as freshly changed, so the character's next turn reports it regardless of its normal reporting cadence.

If the writes leave a progression in a state the format cannot accept, such as an end before its start, the writes to that progression are dropped and its previous state is restored. The roll still stands and Pascal still announces it.

Writing to `metadata.progressions` is refused when the file loads. An effect value is always a single plain value, so such a write would replace every progression the character has with one string. `metadata.progressions.cannon` is refused as well, because metadata keys are taken whole and that would create a key literally named `progressions.cannon` and leave the cannon alone. Use `progress.<id>.<field>` instead.

### Dressing and undressing

An effect can change the rolling character's outfit. Give it a `wardrobe` key instead of `target` and `value`. You cannot give both. The change goes through the same code as the `wardrobe_wear` and `wardrobe_take_off` tools, so a model cannot forget it or apply it to the wrong garment. See [Wardrobe](wardrobe.md).

```json
"effects": [
  { "when": { "outcome": { "eq": "success" } },
    "wardrobe": { "action": "wear", "items": ["Cloak of Night", "{{params.garment}}"] } },
  { "when": { "outcome": { "eq": "failure" } },
    "wardrobe": { "action": "take_off", "items": ["Sundress"] } },
  { "wardrobe": { "action": "clear_slot", "slot": "hair" } }
]
```

There are three actions:

- **`wear`** puts the listed `items` on, in order. The optional `mode` means what it does for `wardrobe_wear`: `wear` (the default, which follows each item's own replace setting), `replace` (a decisive swap), or `add_to_slot` (add the item to one named `slot`; that mode requires `slot` and no other mode accepts it).
- **`take_off`** takes the listed `items` off and leaves every other layer in place. Name a `slot` to take an item out of that slot only. Without one, the item comes off everywhere it covers. `mode` is not allowed here.
- **`clear_slot`** empties one `slot`, which is `top`, `bottom`, `footwear`, `accessories` or `hair`. It takes neither `items` nor `mode`.

A file that sets a field its action does not use is refused when it loads, with the reason beside the line.

Items are named by title or id, and found the way a character's own wardrobe tools find them: id first, then title, without regard to case, among everything the rolling character may wear (their own wardrobe, their groups', the project's and Quilltap General). An item is a template, not an expression: placeholders are filled in before the lookup, so `"{{params.garment}}"` lets the person rolling choose, and `"{{metadata.favouriteHat}}"` lets the character's sheet choose. There is no arithmetic and no quoting rule here. In the Workbench, the **Choose…** picker fills these in and shows what each name reaches.

- **Outfits go on and come off whole.** A composite outfit goes on like any garment, and when removed, every piece of it the character has on comes off, whichever slots they landed in.
- **Only the rolling character is affected.** A wardrobe effect dresses whoever the tool was run as. A tool one character runs cannot undress another, and a run nobody made dresses nobody.
- **A missing garment does not stop the rest.** An item that cannot be found, has been archived (for wearing; an archived garment can still be taken off), or does not cover the `add_to_slot` slot is skipped, and the rest of the list continues.

Afterward Aurora announces the new outfit in the usual way, once per turn, even if a character's own `wardrobe_wear` call and a tool's wardrobe effect both landed in the same reply. The character's per-chat portrait is redrawn if the chat is set to do that. The roll's record notes what went on, what came off, and the outfit before and after.

### A tool that only dresses someone

A tool can also simply be a button that dresses a character. This one has one possible roll and one outcome:

```json
{
  "name": "wear_regalia",
  "title": "Don the Regalia",
  "description": "Put on the full ceremonial regalia, for an investiture or a very good dinner.",
  "roll": { "min": 1, "max": 1 },
  "effects": [
    { "wardrobe": { "action": "wear", "items": ["Regalia"], "mode": "replace" } }
  ],
  "outcomes": [
    { "when": true, "message": "The regalia goes on, and the room rises.", "state": "success" }
  ]
}
```

Run it from the composer as a character and the regalia goes on. A character can also run it. A matching `take_off` tool makes the opposite button.

Characters are told that a tool records side effects and where it writes (the targets are part of its vocabulary), but never the values or the conditions. Under `revealOdds: false` they are not told even the targets. A wardrobe effect is described in similar terms, for example "wears Cloak of Night, Boots", naming what may be worn but not which roll wears it. The run dialog lists them under **What this tool can quote**. On the Workbench's proving bench, every would-be write appears as a dry run, such as `→ state.lockpicking.failures = 3 (would write)`, and nothing is applied. A wardrobe effect appears as `→ wardrobe: wear “Cloak of Night” (would attempt)`. It says "attempt" because the bench has no character and cannot know whether anyone owns the garment.

### Equipping, setting down and picking up

An effect can change what the rolling character carries. Give it an `inventory` key instead of `target`/`value` (an effect has exactly one of `target`/`value`, `wardrobe`, `inventory` or `log`):

```json
"effects": [
  { "when": { "outcome": { "eq": "success" } },
    "inventory": { "action": "pick_up", "items": ["{{params.loot}}"] } },
  { "when": { "outcome": { "eq": "failure" } },
    "inventory": { "action": "unequip", "items": ["lantern"] } }
]
```

- **`equip`** takes up the listed objects or kits.
- **`unequip`** sets them down. A kit sets down every member it holds.
- **`pick_up`** names archetypes and creates an instance of each in the rolling character's own vault, equipped unless you add `"equip": false`. The `equip` field means nothing for the other two actions, and a file that sets it there is refused.

Objects are found the way a character's own `inventory_*` tools find them: by id, then title, then name. Each is a template, so `"{{params.loot}}"` lets the roller choose. The effect goes through the same machinery as the **Carrying now** pane, so the same limits apply. If picking up a magic bow would put one bow too many in the character's hands, that action is skipped entirely and no bow is made, while the roll's other effects and Pascal's announcement carry on. An object that cannot be found is skipped. A character's own `inventory_*` calls and a tool's inventory effects in one reply produce one summary line from Pascal at the end of the reply.

The roll's record notes each object picked up, set down or taken up, and what the character carried before and after. A run nobody made carries nothing.

### Writing to the Log

An effect can write a line to [the Log](the-log.md), the instance-wide book every character can search. Give it a `log` key instead of `target`/`value`:

```json
"effects": [
  { "when": { "outcome": { "eq": "failure" } },
    "log": "{{character}} failed the lock at {{params.door}} (rolled {{roll}})." }
]
```

The value is a template like an outcome message: plain prose with placeholders such as `{{value}}`, `{{roll}}`, `{{dice}}`, `{{character}}`, `{{params.x}}`, `{{metadata.key}}`, `{{state.path}}` and `{{llm}}`, and no inner quoting. It can be up to 1,000 characters. Log effects are applied after all the others, and the line is recorded against the chat and the rolling character. A line that renders empty is skipped. Characters are told only that the tool writes to the log, never what it writes.

### Filing a document: `file`

An effect can write a document into a document store. Give it a `file` key instead of `target`/`value`:

```json
"effects": [
  { "when": { "outcome": { "eq": "success" }, "llm": { "ok": true } },
    "file": { "store": "project", "folder": "Archive Answers",
              "title": "{{params.query}}", "content": "{{llm}}" } }
]
```

- **`store`** is where the document goes: `project` (the chat's project), `character` (the rolling character's vault) or `general` (Quilltap General).
- **`folder`** is a folder inside that store, written out exactly, such as `Archive Answers` or `Records/Archive`. It cannot use placeholders, start or end with a slash, or contain `..`. Quilltap creates the folder if it is missing.
- **`title`** and **`content`** are templates like a log line, each up to 1,000 characters before placeholders are filled in. `{{llm}}` in `content` files the oracle's answer, however long it is.

Quilltap names the file itself: the date, the title with punctuation removed (up to 80 characters), and four random characters, for example `Archive Answers/2026-11-30 Who signed the charter 3fa9.md`. Because of the random part, a filing never overwrites an existing file, and two runs with the same title make two files.

The document starts with a block of front matter that records where it came from (`source: custom-tool`, the tool, the chat, the character and the time), then the title as a heading, then the content. It is an ordinary document: characters who can reach the store can find and read it, and it is searched like any other.

A filing is skipped, and the roll still stands, when `store` is `project` and the chat has no project, when `store` is `character` and no character ran the tool or the character is archived, or when the content comes out empty. The project's roster does not stop a filing. Filings are applied last, after log lines. Each one is listed in the roll's record with the address of the new file.

A tool with a `file` effect counts as a tool that changes things, like any tool with effects. Characters are not told that a tool files anything, or where, unless the filing could not be made; then whoever read the roll is told that, without the title or the place.

### Keeping an oracle's answers consistent

A researched oracle invents what your stores do not say. Asked the same question next week, it might invent something different. Filing its answers fixes that: the next run finds the filed answer and treats it as established fact.

For this to work, the filed document must be somewhere the next run can read:

- With `"research": "instance"`, any store works.
- With `"research": "chat"`, file to `project` or `general`. A character on the project's roster finds project filings in every chat of that project. Do not rely on `character`: a character with System Transparency off cannot have their own vault read by a researched tool.

Use a `when` such as `{ "llm": { "ok": true } }` so that a failed consult does not file your `errorMessage` as if it were an answer. You decide which runs become part of the record by which outcomes you attach the effect to.

To remove an invention you do not want, delete its file from the store. The front matter's `tool` line tells you which tool filed it.

## Which version of a tool is used

The same tool name can exist in several stores. Quilltap uses the one nearest the character:

**their own vault, then a group store, then a project store, then Quilltap General**

An `unlock` in a character's own vault replaces the project's `unlock` for that character only. This is how you give a locksmith better odds than everyone else.

**A character's vault is private.** Tools in a character's own `Tools` folder are available to that character only. A shared room does not give other characters those tools, and a `disabled` entry in a character's vault does not switch off anybody else's tool. The group level works the same way: a character gets the stores of the groups they belong to, never a companion's. A tool meant for the whole table belongs in a group, project or General store.

To switch off an inherited tool instead of replacing it, define it nearer and mark it `"disabled": true`:

```json
{ "name": "unlock", "description": "Not for this one.", "disabled": true,
  "outcomes": [{ "when": true, "message": "-", "state": "info" }] }
```

The name is then suppressed at that level and every level beyond it.

If two stores at the same distance both define a name, seniority decides. Among a character's groups, the group they joined first is used. Within a project, its own official store outranks stores merely linked to it. Quilltap still notes the collision, since you probably did not intend it and should tidy it up.

## Who may use a tool

A level decides which `unlock` a character gets. Sometimes the earlier question is whether the character should be offered the tool at all. A robot with a programming port can reprogram things, and a parlourmaid cannot, so she should not be offered the option and then refused.

Two optional keys settle it. A file may have only one of them:

```json
{
  "name": "reprogram",
  "description": "Rewrite the instructions of a mechanism you can reach.",
  "availableWhen": { "metadata": { "toolAbilities": { "contains": "programmable" } } },
  "outcomes": [ … ]
}
```

- **`availableWhen`** offers the tool only to a character whose sheet passes every test in it.
- **`withheldWhen`** keeps the tool from a character whose sheet passes every test in it.

The tests are written like an outcome's `metadata` clause, and several tests are ANDed. The difference is when they are asked: before the roll, before any parameters, before any oracle answer. So a gate can use only `metadata`, `progress`, `inventory`, `inventoryCount` and `inventoryAggregate`, and the values it compares against must be plain literals, not `$param`, `$state` or `$inventory` references. For the same reason an `inventory` key in a gate must name its object literally. `{{params.weapon}}` there would never mean anything, and the file is refused.

An inventory gate looks like this:

```json
{ "availableWhen": { "inventory": { "sword": { "eq": "equipped" } } } }
```

A character with a sword in hand is offered `swing_sword`, and one without is not. A roll made as nobody from the composer is not offered it either, because a gate with nothing to read does not pass.

The Salon keeps up with the gate as the scene changes. Give her the sword (from the Inventory dialog, by a character's own tool call, or by a Pascal effect) and `swing_sword` appears in the list and the `/` commands at once. Take it away and it disappears just as promptly. You do not need to reopen the chat.

An aggregate gate checks the whole bag. This offers `jam_signal` to anyone with something equipped that can suppress:

```json
{ "availableWhen": { "inventoryAggregate": { "equipped.metadata.toolAbilities": { "contains": "suppress" } } } }
```

A progress gate can run a recharging weapon on its own. While the coils fill, `fire_cannon` is not offered at all, and once they are full it is:

```json
{ "availableWhen": { "progress": { "cannon.complete": { "eq": true } } } }
```

### OR in a gate

Write either clause as a list of objects, and it holds when any one of them does. This is the same rule, with the same single level, as an outcome's `when`:

```json
{ "availableWhen": [
    { "metadata": { "toolAbilities": { "contains": "programmable" } } },
    { "inventoryAggregate": { "equipped.names": { "eq": "ansible resonator" } } }
] }
```

The robot with a port is offered `reprogram`, and so is the parlourmaid who has equipped an ansible resonator.

### A withheld tool is absent

A withheld tool is not greyed out; it is not there. The model is never told it exists, the composer's run dialog does not list it, and `run_custom` will not run it even if the model asks for it by name. A tool that is withheld from your character but offered to another still appears in your own dialog, labeled with the character it would run as. See "Rolling a tool yourself" below.

A key the character lacks never matches, which is the same rule the outcome table follows. Read through a gate, this works in opposite directions for the two clauses:

| The character's sheet | `availableWhen` | `withheldWhen` |
| --- | --- | --- |
| passes the test | offered | withheld |
| fails the test | withheld | offered |
| has no such key at all | withheld | offered |
| has no sheet at all | withheld | offered |

So `availableWhen` is the cautious key, since a stranger with no fact sheet gets nothing. `withheldWhen` is the permissive one, since it excludes only characters you have positively identified.

### A gated-out tool does not claim its name

Suppose a character's own vault holds a clever `unlock` gated to characters who carry a picklock, and Quilltap General holds a plain `unlock` gated to nobody. The picklock carrier gets the clever one, and everyone else falls through to the plain one: same name, same call, different tool. `disabled` is different, because it suppresses a name outright at its level and beyond. You can combine them. A `disabled` definition with a `withheldWhen` only suppresses the name for the characters the gate names.

You do not have to write any of this by hand. The Workbench puts it at the top of the recipe as **Who may reach for it**, with the options **Anyone**, **Only show if…** and **Do not show if…**, and an **AND / OR** toggle between tests. Its proving bench says whether the fact sheet on the bench would have been offered the tool at all, and by which line.

## Rolling in secret

Set `"defaultVisibility": "whisper"` and Pascal whispers the outcome to the character who rolled, and to nobody else. The other characters' contexts do not contain it. A character can also whisper a single roll by asking privately. You can tick **Roll privately** in the run dialog, which hides the outcome from every character at once. The default is `"public"`.

You always see whisper results, whoever they are for.

## Letting the character announce it: `announceAsCharacter`

By default Pascal announces every outcome under his own name. Set `"announceAsCharacter": true` and the character who rolled delivers the outcome instead, with their own portrait and name on the message, and the other characters hear it as that character's line. This suits an outcome that is something the roller does, such as suiting up, drawing a blade or reciting an incantation, and it pairs well with `{{character}}` in the message.

Nothing else changes. It is still a real roll that Pascal records. The chip, the colored edge for success or failure, and the full record are all there, and a whispered tool still whispers. If nobody in particular rolled (you, from the run dialog, as no one), there is no character to speak, and Pascal announces it as usual.

## Stepping in on a roll: `intervention`

Sometimes you want to adjust a roll before the result is announced. Mark a tool intervenable and Pascal deals each run as usual (parameters, roll, oracle, outcome, effects), then holds it and opens a dialog for you alone. Nothing is announced and nothing is changed until you decide.

```json
"intervention": { "enabled": true }
```

In the Workbench this is the **Let me take a hand in each roll** tick. It is off for every new tool.

### What you can change

You can change any part of the run that could differ between two rolls of the same tool: the parameters the character passed, the raw roll (or each die), the value after modifiers, the oracle's prompt and answer, which outcome row wins, the message, the state, each effect (leave it to its own condition, force it on, or switch it off, and edit what it writes), whether the result is whispered, who announces it, and its title and chip label.

A document an effect would file is shown with its store, folder, title and content. You can edit the title and content, or switch the effect off to keep an invented answer off the record. If the run did not ask the oracle because nothing used the answer, the dialog says so, and **Re-ask** asks it.

Change an early item and every later item you have not pinned is recalculated. If you nudge a parameter, the same stroke of luck is applied to the new range, so a draw in the top tenth stays in the top tenth. The oracle is never asked again on its own. A change upstream only marks its answer out of date, and a **Re-ask** button lets you ask again. A preview of the message as it will appear is at the bottom.

Under the roll and value, the dialog notes what the roll could have produced with the parameters as they now stand, for example "the table draws 0 up to (not including) 10", "3d6+2 can come to 5 to 20, each die 1 to 6", or "after the modifiers, it comes to 5 to 45". The note updates as you change parameters. You may still enter a figure outside these bounds, but the dialog tells you that no honest roll could have produced it.

### Three ways to finish

- **Deal it** announces the run as you have arranged it.
- **As rolled** lets the original result stand unchanged.
- **Set the table aside** (after a confirmation) vetoes the run. Nothing is announced, no effects apply, and nothing appears in the transcript.

You can edit state or the character's fact sheet while a roll is held, and your edits are kept. The roll is still worked out from the values it started with, and if you edit the same key that the roll writes, the roll's value replaces yours.

### What the character sees

The character is never told. It sees only the final run, in the same words it would have had if the dice had simply fallen that way. A vetoed call is answered, for an ordinary character, with only "the tool did not run". A character granted system transparency, or a seat you are playing yourself, is told that the table is closed for the moment. Every change applies to that one run only. Nothing is written back to the file. A roll you adjusted shows a small hand icon beside its chip. Hover over it to see what changed, such as "roll 0.12 → 0.81; outcome row 2 → 1". That detail is for you only and never reaches any model.

### Choosing which fields appear

Once a tool is intervenable, every part is shown unless you hide it. In the Workbench, each field has a small hand toggle. In the file, a parameter or an effect can carry `"intervene": false`, and the parts of a run that are not objects in the file are hidden in the block:

```json
"intervention": { "enabled": true, "fields": { "roll": false, "llmPrompt": false } }
```

The keys are `roll`, `value`, `llmPrompt`, `llmAnswer`, `outcome`, `message`, `state`, `chipLabel`, `title`, `visibility` and `announcer`. A hidden field is left out of the dialog and also cannot be changed. One exception: since the oracle's prompt may quote things you change (the winning row's `brief` or a parameter), the dialog keeps a small **The oracle** section with a **Re-ask** button, and tells you when your changes have left its answer replying to a question that is no longer being asked. Re-ask uses the prompt exactly as the run now renders it, and never lets you rewrite a prompt the author hid. Switching intervention off in the file keeps your choices for when you switch it on again.

### When a run is held

A run is held when a character's `run_custom` call or a trigger phrase starts it. Your own runs from the composer's dialog are not held, because you set those figures yourself. Runs in autonomous rooms are not held either, since nobody is watching.

A held roll waits for you indefinitely. There is no timeout, so the turn stays open until you answer. Be careful about leaving a chat unattended. If you reload the page or open a second tab, the dialog reappears. Several held rolls are shown one at a time, oldest first. Pressing **Stop** sets a held roll aside.

To let every roll go ahead without editing files, turn off **Hold intervenable rolls for me** under Settings, in **Games & Tools**, in the **Automation** card. It is on by default.

The `intervention` block does not hide anything from a character who can read the store the file lives in, because the file is an ordinary document. Such a character can learn that a tool is intervenable, but never what you did with a particular roll.

## Keeping the odds secret: `revealOdds`

Set `"revealOdds": false` and a character is told only the tool's name, its description and its parameters. The roll definition and the outcome table are withheld. The character knows it can attempt the lock but not what it takes. The default is `true`.

Fact sheets are never listed to anyone, whatever `revealOdds` says. A character is told in general terms that a table may consult its metadata. It is never given a list of keys, its own or anyone else's, nor any values. With `revealOdds` left at `true`, however, the table's `when` clauses are shown, including metadata clauses. A character reading "your hasAnsibleAccess = true → success" learns what the lock wants, though not whether it has it. If the condition itself is a secret, set `revealOdds` to `false`.

`revealOdds` hides the odds from the tool listing only. It does not make the file secret. A `.tool.json` file is an ordinary document in an ordinary store, and a character with read access to that store can open it and read the odds. If the odds must be secret, put the file in a store the character cannot read. Quilltap's per-document and per-store permissions do that properly, and `revealOdds` is not a lock.

## Rolling a tool yourself

When a scene has any custom tools, a button appears in the composer's left-hand gutter. It opens a dialog titled **Pascal's Table**. You can close it with Escape, by clicking the backdrop, or with **Cancel**. It does not close by itself.

The dialog has two stages. First is a list of every tool available to this scene, with its description and the file it came from, and a search box once there are more than a handful. Choose a tool and the dialog changes its title to **Run** and the tool's title, and shows that tool's form: its parameters with their descriptions and declared bounds, a **Roll privately** tick, and a button labeled **Run** followed by the tool's title. **Choose another tool** takes you back to the list.

The dialog remembers your last tool and the figures you set. If you close it and reopen it, you are back on the same tool with the same values.

There are shortcuts in the composer. Type `/pascal` at the start of a word to open the dialog, or `/` and a tool's name, such as `/unlock`, to go straight to that tool's form with your remembered values. A tool with no parameters is run the moment you choose it, using its own definition's default for public or private. To whisper a roll that would otherwise be public, use the dialog. See [Slash Commands](chat-settings-composer.md).

### Presets

If you run a tool with the same few sets of figures often, use presets. Under a tool's parameters (if it has any) are a dropdown of saved presets, a box for naming a new one, **Save preset**, **Reset to defaults**, and a **Save into** selector naming the store the next preset will be saved in.

**Save preset** saves the current figures under the name you give, as a small JSON file named `Tools/{tool}.{preset}.settings.json`, next to the tool definitions. **Save into** offers every store on the running character's list: their vault, their groups' stores, the project's store and Quilltap General. It starts on the character's own vault unless you change it. A preset saved in a group or project store is available to everyone at that table. A preset saved in the vault belongs to that character and travels with the vault. It is an ordinary file, so you can read, edit or delete it in [The Scriptorium](mount-points.md). Saving under a name already used in the same store replaces the earlier preset.

The dropdown looks for presets in the same order as tools: the character's vault, then their groups' stores, then the project's, then Quilltap General. Each entry names its store. If two stores hold a preset with the same name, the nearer one is used, so a personal `aggressive` in the vault outranks the shared `aggressive` without changing it. Hover over the entry to see which one it outranks. A character with no vault still sees the shared presets, and the nearest shared store becomes the default place to save.

A preset name can contain only lowercase letters, digits, hyphens and underscores, must start with a letter or digit, and can be up to 64 characters. The box does not accept anything else.

Choosing a preset puts its values back into the form. Each entry in the file goes into the parameter of the same name. Entries that name no current parameter are ignored, and parameters the file does not mention keep their current values, so a preset saved against an older version of a tool still loads. **Reset to defaults** returns every box to the values in the tool's definition.

### What this tool can quote

At the bottom of the dialog is **What this tool can quote**. It lists the placeholders this particular tool actually uses when Pascal writes the outcome. Nothing is listed just because the format allows it. A tool that rolls dice but never writes `{{dice}}` is not offered `{{dice}}`, and a parameter appears only if some message or prompt quotes it. You get one entry for each of `{{value}}`, `{{roll}}`, `{{dice}}` and `{{llm}}` that the tool really writes, one for each parameter it really quotes, and one for every metadata key and state path the tool really reads. The Inventory has its own lines: which objects the tool reads the inventory for, which aggregates it takes stock of (such as `equipped.names`), and which objects it can equip, unequip or pick up for the running character. If a table branches on `hasAnsibleAccess`, the dialog says so, and you do not need to open the file to find out what it wants to know about your character. A tool that quotes nothing gets no panel.

These placeholders belong to the tool's own outcome messages and oracle prompt, which are written in the Workbench. What you type into the form is sent exactly as written, braces included. `{{metadata.rank}}` in a parameter box is the literal text `{{metadata.rank}}` and is not replaced.

The wrench beside any tool opens it in the Workbench.

### What a manual roll posts

Rolling this way posts only the outcome, exactly as it would have appeared if a character had rolled it. Nothing records that it was you. If you adjust a parameter before rolling, that is not noted in the transcript, and no character can read what you did. They see only what happened.

### Whose fact sheet applies

If a tool is defined differently for different characters, or lives in one character's vault so that only they have it, each version is listed with the character's name beside it. Running it rolls that character's version, with that character's fact sheet, as though they had called it themselves.

If a tool resolves to the same file for everyone, it is listed once. Running it still rolls as somebody, and that somebody is you: the character you are playing in this scene, or the one you are typing as when you play several. Your sheet is tested, and your character's groups are used to resolve `$state` references.

When it cannot be you, the row says so. This happens in a room where you are playing nobody, and for a tool whose gate the character you play did not pass. The listing then shows another participant's name beside the tool, such as "as Friday", the same way as for a tool defined differently per character. You cannot choose a different character there, but you can see whose roll it will be before you commit. If it matters, have that character call the tool in the story instead.

## Letting a character write a tool: `edit_custom_tool`

A character can draw up a tool of its own, or fix one, with the `edit_custom_tool` tool. It is available wherever Custom Tools is on, even if the scene has no tools yet, which is when the first one needs writing.

The character names a store (`self` for its own vault) and a file. The file can be written in full (`unlock.tool.json`) or by name alone (`unlock`), and it always goes directly inside that store's top-level `Tools` folder. A subfolder, or any other folder, is declined.

Every save is checked first. The definition must pass the same checks as a file loading, and a tool that would appear under **Would not read** is not saved at all. The character is told what is wrong and can try again. A second file in the same store with the same `name` is refused as well. A tool that passes is saved like any other document: the Librarian (the author of document-editing notices) announces it, and the store's own permissions apply.

Called with no content, it writes nothing. It reads the file as it stands and reports whether it would load. Use that after editing a definition by other means, such as a `doc_str_replace` or a hand edit, when you want to hear about a stray comma now and not when someone rolls.

Called with `action: "schema"`, it touches no store and returns the whole definition format: the JSON Schema every file is checked against, with every field and comparison described, plus two worked examples that between them use every feature of the format. A character asked to invent a tool from nothing can read the rules first, write its definition, and save it.

You can switch it off like any other tool, under **Pascal's Custom Tools** in the chat's tool settings, alongside `run_custom`.

## If a tool does not work

A tool that cannot be loaded is left out of the list. It appears under **Would not read** at the bottom of the run dialog's list, with a badge giving the reason. Click the badge to open the file in the Workbench in repair mode. A tool is never half-loaded or guessed at.

Common causes of a tool not loading:

- The JSON does not parse (a missing comma or quote).
- The last outcome is not `"when": true`, or a `true` row appears before the end.
- A `$param` names a parameter that does not exist, or one that is not a number.
- An outcome asks about a parameter you never declared, or asks whether a string is greater than a number.
- The dice notation has a typo.
- Two files in the same store use the same `name`.
- An effect `value` string has unquoted text.
- A `when` has a misspelled key such as `gt3`. Misspelled keys are refused, not ignored.

If a roll fails while it is running (a bound ended up above its own ceiling, for example), Prospero (Quilltap's tool and agent system) reports the error, not Pascal. Pascal announces outcomes only, and a roll that did not happen has no outcome.

Other common problems:

- **The tool does not appear for a character.** Check the `Tools` folder is directly in a store that character can reach, and check for an `availableWhen` or `withheldWhen` gate, a `disabled` tombstone nearer the character, and a missing fact-sheet key (a missing key counts as not matching). Also check that Custom Tools is on.
- **A character used the tool but the result was not what the model wanted.** That is by design. The result is the roll's result.
- **A trigger phrase does nothing.** Turn on **Auto-Run Custom Tools on Trigger Phrases**, make sure Custom Tools is on, and check that the phrase is in a message from you or a character (not from Pascal, Carina or other staff), and that it is not on a `Carina` question line. In Storyteller Mode, check the bid tier.
- **A tool is the wrong version for a character.** Check the nearest store: the character's own vault wins over groups, projects and General.
- **A roll is stuck waiting.** An intervenable tool is holding it for you. Look for the dialog, or turn off **Hold intervenable rolls for me**.
- **A researched tool always gives its error line.** The technical reason is kept in the roll's record and in the logs. Common causes: the engine for `@Brahma` has no API key or cannot use tools, the research passed the 5-minute limit, it used all its steps without writing an answer, or the provider ended the answer without saying why (see [Connection Profiles](connection-profiles.md)). Try a more capable model, or a simpler prompt.
- **A researched tool is slow or expensive.** Each run makes several model calls. Lower **Let the Console take up to N turns**, choose a faster engine for `@Brahma`, or keep `research` for the tools that need it.
- **A researched tool does not know something that is in a store.** With `"research": "chat"`, check that the character who ran it can read that store (see "What each reach can read"). Remember that a character with System Transparency off has no vaults read.
- **A researched tool gives a different answer each time.** It invents what your stores do not say. File its answers with a `file` effect so later runs find them.
- **A filing did not appear.** A `project` filing needs the chat to be in a project, and a `character` filing needs a character to have run the tool. Check the effect's `when` as well: it may not have fired on that outcome. If Pascal says that the filing did not take place, the store is frozen or being converted, or other files already had every name that was tried; the message says which. A filed document's name starts with the date, inside the folder you named.
- **A character in Storyteller Mode cannot use a tool that files.** A tool with any effect needs an Act bid.

## Limits

- 64 tools per scene. If a scene somehow exceeds this, the extra tools are dropped and Quilltap says so.
- 8 parameters and 32 outcomes per tool.
- 16 effects per tool.
- 8 trigger phrases per tool, each 3 to 80 characters, and 4 triggered tools per message.
- 1,000 characters per message, 500 per description, 80 per title, 160 per `chipLabel`.
- Up to 8 tests in a `when` or gate list written as "or".
- Up to 8 items in one wardrobe or inventory effect, each up to 200 characters. A log line is up to 1,000 characters.
- An effect expression is up to 500 characters, 64 tokens and 8 levels of parentheses.
- Tool names and parameter names: lowercase, start with a letter, 1 to 64 characters. Preset names: 1 to 64 characters.
- An oracle prompt can be 4,000 characters, and its error line 1,000. Its answer is cut to 8,000 characters unless `maxOutput` says otherwise (1 to 100,000).
- An ordinary oracle is given 60 seconds. A researched oracle is given 5 minutes and up to 12 model calls, and reads up to the last 30 messages of the chat (about 12,000 characters).
- A filing's folder is up to 200 characters, and its title and content templates up to 1,000 each. The title part of the file name is cut to 80 characters.
- Dice: 2 to 1,000 sides, up to 100 dice.

## Turning custom tools off

To find it, open **Settings** and go to the **Games & Tools** group. The **Custom Tools** card there controls the whole feature. It is on by default. Turn it off and neither `run_custom` nor `edit_custom_tool` is offered to any model, the button in the composer's gutter goes away, and no trigger phrase is listened for. Your files stay where they are.

Two related switches are in the **Automation** card of the same group:

- **Auto-Run Custom Tools on Trigger Phrases** is off unless you turn it on.
- **Hold intervenable rolls for me** is on unless you turn it off. When it is off, every intervenable tool deals as rolled and no dialog opens.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this setting:

`help_navigate(url: "/settings?section=custom-tools")`

## Related Pages

- [Pascal's Workbench](pascals-workbench.md) — the visual editor, library and proving bench at `/custom-tools`.
- [Chat State](chat-state.md) — the persistent state that `$state` and `state.` effects use.
- [Inventory](inventory.md) — the objects that `inventory` tests and effects work on.
- [Character Progressions](character-progressions.md) — the timed spans that `progress` tests and effects use.
- [Wardrobe](wardrobe.md) — the outfits that wardrobe effects change.
- [The Log](the-log.md) — where log effects write.
- [The Brahma Console](brahma-console.md) — where you choose the model a researched oracle uses.
- [System Transparency](character-system-transparency.md) — why a character's vault may be left out of a `chat` reach.
- [Project Characters](project-characters.md) — the roster that decides whether a character reaches a project's stores.
- [Random Number Generation](rng-tool.md) — automatic dice detection under Settings, Games & Tools, Automation.
- [The Scriptorium](mount-points.md) — the document stores your `Tools` folders live in, which a researched oracle reads and a `file` effect writes to.
