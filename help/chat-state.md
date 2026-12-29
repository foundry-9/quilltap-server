---
url: /salon/:id
---

# Chat State

> **[Open this page in Quilltap](/salon)**

Chat State is a block of saved data (written as JSON, a plain-text format of named values) that stays the same from message to message. Both you and the AI characters can read and change it. Use it to keep track of things a conversation would otherwise forget or get wrong: a game score, an inventory, a character's health, the current chapter, or house rules for a whole project.

State is separate from the chat messages. Messages scroll away and get summarized. State stays exactly as it was last saved.

## How state is organized

State has four levels, called tiers. Each tier is its own block of JSON:

| Tier | Shared by | Typical use |
|---|---|---|
| **Chat** | Just that one conversation | Scores, current scene, session notes |
| **Project** | Every chat in a project | World settings shared by a story |
| **Group** | Characters in a group | A company's shared ledger |
| **General** | Every chat in your Quilltap instance | Era, currency, tone, house defaults |

When a chat reads state, Quilltap merges the tiers. If the same top-level key appears in more than one tier, the narrower tier wins: **chat** over **project** over **group** over **general**. You can set a default at a wide tier and override it for a single chat.

The merge is by top-level key. If the chat and the project both have a key called `player`, the chat's whole `player` object is used. It is not blended field by field with the project's.

### When several groups apply

The group tier joins the merged view only when exactly one group applies to the chat. If characters in the chat belong to different groups, Quilltap does not guess which group's state you mean. It leaves the group tier out of the merged view, and the State Editor says so. You can still edit each group's state from the group's own page, and a character can name the group when it uses the state tool.

## Opening the State Editor

The same editor opens for every tier. The button is in a different place for each.

### Chat state

1. Open the chat.
2. In the **Chat Sidebar** on the right, expand the **Organize** drawer.
3. Press **State…**.

The chat's editor also shows a note listing any keys inherited from the project, group or general tiers. If one of those tiers cannot be read, a warning names it. What it holds is then missing from the merged state shown, which does not mean that the tier is empty. You can still edit and save the chat's own state. To see what is wrong, open that tier's own editor.

### Project state

1. Open **Library** and choose **Projects**, then open the project.
2. Expand the **Project Settings** card.
3. Press **View/Edit** next to **Project State**.

### Group state

1. Open **Characters** (Aurora) and find the **Groups** section. Click **Edit** on the group's card.
2. On the **Edit Group** page, press **Group State**, next to **Save Changes**.

### General state

1. Open **Settings** and go to the **Games & Tools** group.
2. Find the **General State** card. It is an advanced card, so it may be hidden until you show advanced settings.
3. Press **Edit General State**.

## Using the State Editor

- The editor opens in read-only view. The JSON shows in a text box.
- Press **Edit** to change it. Type or paste JSON.
- If the JSON is invalid, an error message appears under the box and **Save** is disabled until you fix it. The top level must be an object, written `{ ... }`. A list or a bare value passes the check, but **Save** then refuses with "State must be a JSON object".
- Press **Save** to store your changes. Press **Cancel** to discard them.
- If the state cannot be loaded, the editor shows an error with a **Retry** button in place of the text. **Edit** and **Reset State** are not offered until it loads, so nothing stored is overwritten.
- Press **Reset State** to empty the tier. Quilltap asks first; press **Reset state** in the confirmation. Resetting removes everything in that tier, and it cannot be undone. **Reset State** appears only when the tier has some data.
- A project, group or general state is stored as a `state.json` file, which can be edited by hand in the Scriptorium or written by a character with a document tool. If that file is not valid JSON (for example `{ lanternOil: 12 }`, where the key has no quotes), or is valid JSON but not an object, the editor shows a warning that the file cannot be read, with the reason underneath, and shows the file's text exactly as it is. Until the file is fixed, the merged view treats that tier as empty. A character that reads or changes that tier by name gets an error instead, so the file is not overwritten. [Custom tools](custom-tools.md) do not change a key that might be stored in it. Press **Edit**, correct the text (here, `{ "lanternOil": 12 }`) and press **Save**. **Save** stays disabled until you change the text, so the file cannot be overwritten by accident.

State is saved immediately when you press **Save**. You do not need to reload the chat.

## How characters use state

Characters use state through a tool called **State Manager** (its internal name is `state`). A tool is something a model can choose to call, like a function. The State Manager can do three things:

- **fetch** reads a value, or everything.
- **set** writes a value.
- **delete** removes a value. This cannot be undone, so it counts as a destructive use: it is refused in an autonomous room that does not allow destructive tools (see [Autonomous Rooms](autonomous-rooms.md)), and in Storyteller mode unless the character's bid was Destroy (see [Storyteller Mode](storyteller-mode.md)). In an ordinary chat it works as before.

Each use appears in the chat as a tool message. Reading or writing state costs nothing by itself, but a character only does it as part of a reply, which is a paid model call.

The tool has to be available in the chat for a character to use it. You can check this in the chat's **Chat** drawer under **Tools…**.

By default, a fetch with no tier named returns the merged view. A set or delete with no tier named changes the **chat** tier. A character can aim at a particular tier by naming it: `chat`, `project`, `group` or `general`. For the group tier, Quilltap uses the groups the responding character belongs to. If that character belongs to more than one group, it also has to say which group it means (by name or ID). The `project` tier works only in a chat that belongs to a project, and the tool reports an error otherwise.

If a tier's saved state cannot be read, for example because its `state.json` has a typing error in it, the tool refuses to fetch, set or delete anything in that tier. It tells the character which tier is affected, and nothing in the file changes. The other tiers keep working. If one of the character's groups cannot be read, the character has to say which group it means.

### Examples of what happens

```
You: "I pick up the golden key."
The character sets "inventory.goldenKey" to true
The character: "You pocket the golden key. It might come in handy."
```

```
The character fetches "player.health" and gets 85
The character: "You look weary. Want to rest?"
```

### Keys the AI cannot change

A top-level key that starts with an underscore (`_`) belongs to you alone. A character cannot change or delete it, even if you ask, at any tier. This covers a path that begins with such a key, such as `_notes.draft`. Use this for private notes or settings you want to protect, such as `_notes`.

### Custom tools

A custom tool (see [Custom Tools](custom-tools.md)) can write to state as a side effect of a roll or action. The write goes to the tier where that key already exists, and to the chat tier if the key is new. Underscore keys are protected from custom tools too.

## Paths

Where a path is needed, state uses dot notation and square brackets:

- `player.health` is the `health` value inside `player`.
- `inventory[0]` is the first item of the `inventory` list.
- `inventory[0].name` is the `name` of that first item.

An empty path means the whole state object.

## Examples

A game:

```json
{
  "currentPlayer": "Alice",
  "round": 3,
  "scores": { "Alice": 145, "Bob": 132 },
  "dice": [3, 3, 3, 5, 6],
  "rollsRemaining": 2
}
```

A role-playing inventory:

```json
{
  "player": { "name": "Elara", "health": 85, "maxHealth": 100, "gold": 250 },
  "inventory": [
    { "name": "Iron Sword", "damage": 15 },
    { "name": "Health Potion", "healing": 25 }
  ],
  "quests": { "findTheLostAmulet": { "status": "active", "progress": 2 } }
}
```

A writing session:

```json
{
  "currentChapter": 3,
  "wordCount": 12450,
  "plotPoints": { "introduced": ["the artifact"], "resolved": ["Maya's backstory"] },
  "_notes": "Add more tension in chapter 4"
}
```

## Tips

1. Start with a few simple keys and add structure as you need it.
2. Use clear names. `player.health` is easier for a model to use than `ph`.
3. Group related values in nested objects.
4. For games, let the character update state as events happen, and fix mistakes in the editor.
5. For a story that spans several chats, put the shared facts in project state.
6. Keep anything you want to protect under an underscore key.

## Common questions

**The character does not update state.** The State Manager tool may be turned off for the chat or the project. Open the chat's **Chat** drawer, press **Tools…**, and check it. Smaller models also forget to use tools. Remind the character, or edit the state yourself.

**I saved and the chat shows something else.** The merged view uses the narrower tier first. If the same key exists in the chat tier, it hides the project, group and general values. Check the chat's own state.

**Save is greyed out.** The JSON is invalid. Look for a missing comma, a missing quote or a trailing comma. If Save works but a message says "State must be a JSON object", the top level is a list or a plain value. Wrap it in `{ ... }`.

**The editor says the state file cannot be read.** The tier's `state.json` was edited by hand or by a character and is not strict JSON. Common causes are keys without quotes, single quotes, a trailing comma or a comment. Fix the text in the editor and save. Until then the merged view treats that tier as empty, a character's attempt to read or change that tier by name is refused, and a custom tool's change to a key that might be stored there is skipped.

**Why is there no project state in my chat?** A chat that does not belong to a project has no project tier.

**Did Reset State delete my chat?** No. It only empties the state of that one tier. Messages, memories and other settings are not touched.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/salon/:id")`

## Related Pages

- [Tools](tools.md) — Tools available in chats
- [Projects](projects.md) — Organize related chats and share project state
- [Custom Tools](custom-tools.md) — Tools that can write to state
- [Chats](chats.md) — The Salon and its sidebar
