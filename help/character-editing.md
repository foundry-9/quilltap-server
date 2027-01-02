---
url: /aurora/:id
---

# Editing Characters

> **[Open this page in Quilltap](/aurora)** — then choose a character

Each character has one page in Aurora (Quilltap's character area). You view and edit everything about the character there: their facts, prompts, appearance, abilities, chat defaults, and history. There is no separate view mode or edit mode and no **Save** button for the page as a whole. Changes save automatically as you make them.

This page explains the layout, how saving works, and what each field is for.

## Open a character's page

- In **Aurora**, click a character's card or row.
- From anywhere else that mentions a character (a group, the home page, a search result), click the link.

Old bookmarks to a character's separate view or edit pages still work. They redirect to the matching section of the one page.

## The header

The header stays at the top as you scroll. It shows:

- **← Back to Characters**, which returns to the Aurora list.
- **The avatar.** Click it for a menu: **Choose from photos…** (opens the **Select Avatar** window over the character's **Photo Album**, **Avatar Rolls** and **All photos**), **Upload…** (files the picture in the album, then opens that window), or **Generate portrait…** (opens the [Wardrobe](wardrobe.md) dialog, where portraits are painted in whatever the character is wearing). A generated portrait is filed with the character's photos. To make it the avatar, choose it with **Choose from photos…**.
- **The name**, then the **title**, **pronouns**, **age** (only if you set a birthday), and a **Roleplay** or **Assistant** badge. Extra badges appear for **NPC**, **Played by you**, **Carina**, and **Archived** when they apply.
- **Alias and group chips.** Group membership is changed on the group's own page (see [Groups](groups.md)). Hover a group chip to see its **Manage ↗** link.
- **A line of counts:** memories, conversations, wardrobe items, inventory objects (and how many are carried by default), archetypes, kits, photos, scenarios, knowledge, core, and character files. Each count is a link to the place where those things live.
- **Start Chat**, the main button. It begins a new chat with this character.
- **Generate ▾**, a menu of three actions that use an AI model to write into the character: **AI Wizard…**, **Refine from memories & instructions…** (see [Character Optimizer](character-optimizer.md)), and **Non-Quilltap prompt…** (see [Non-Quilltap Prompt Generator](character-external-prompt.md)). These calls go to your connected provider and may cost money.
- **⋯**, a menu with **Export SillyTavern JSON**, **Export SillyTavern PNG card**, **Convert to NPC** (or **Convert to character**), **Archive…**, and **Delete…**.
- **The star** marks the character as a favorite in lists.
- **The save chip.** It shows whether your edits are saved. See the next section.

An archived character's page is read-only. **Rehydrate** replaces **Start Chat**. Click it to restore the character from the archive before you change anything.

## The six sections

Below the header are six sections, shown as tabs. Each has its own address, such as `/aurora/<id>?section=details`, so you can bookmark or share a link to it.

| Section | What it covers |
|---|---|
| **Details** | Facts, Dossier (the character's main text fields), Progressions, Vault, Metadata |
| **Prompts** | System prompts, Subprompts, Scenarios |
| **Appearance** | Photos, Physical description, Depiction guidelines, Wardrobe, Inventory, Atlas, Disguises |
| **Abilities** | Trust and perception, Tools and talents, Wardrobe and inventory permissions, Control |
| **Chat Defaults** | What a new chat with this character starts with |
| **History** | Conversations, Memories, Bulk edits, LLM logs |

## How saving works

A control saves itself, and only a dialog has a **Save** button.

- **Dropdowns, checkboxes, stars, and tag chips** save the moment you change them.
- **Short text** (name, title, an alias, pronouns, birthday) saves when you click out of the field or press **Enter**.
- **Long text** (the Dossier fields and physical description) saves after about a second and a half without typing, and again when you click out of the field. It does not save on every keystroke.
- **Anything still waiting** is sent when you switch sections or leave the page.
- **Dialogs** (a system prompt, subprompt, scenario, progression, memory, or `metadata.json`) have their own **Save** button.

The save chip in the header tells you what is happening:

- **All changes saved**: everything is stored.
- **Editing — saved when you leave the field**: you are mid-edit, and nothing is lost.
- **Saving…**: a save is in progress.
- **Could not save *Field* — Retry**: something failed. Your text stays in the field, the field is outlined, and **Retry** sends it again. Quilltap does not throw your text away.
- ***Field* not saved — it wants mending first**: everything else is stored, but this field holds something Quilltap cannot save.

**A field that cannot be saved waits alone.** The field shows the reason below it, and every other field still saves. It is saved as soon as you correct it. If you leave the page first, the change to that one field is lost. This happens with an empty name, a name over 100 characters, custom pronouns with a part left empty or over 20 characters, a birthday that is not a real date, and an image prompt over its limit.

### Undo and version history

While you are still in a field, your browser's normal undo (Cmd+Z on Mac, Ctrl+Z on Windows and Linux) works. After a change is saved, Quilltap keeps no version history. Before a big rewrite, copy the old text somewhere safe. Every field is also a file in the character's vault, so you can also keep a copy of the vault files yourself (see the Vault section below).

## Who each field is written to

Every field is read by someone, and it works best when you write to that reader. The wrong voice is a common reason a character behaves oddly.

- **Fields only the character reads** (Manifesto, Personality, System Prompts, Subprompts) are written to the character, as "you." Example: "You do not lie to Charlie, not even kindly."
- **Fields other characters read** (Identity and Description) are written about the character, as an observer would. Example: "Ariadne is a research librarian at the Athenaeum, known for finding what others gave up on."
- **Physical Descriptions** are plain descriptive phrases with no "you" and no full sentences, because the same text goes to image generators. Example: "auburn hair cut short; grey eyes; a scar across the left knuckle".
- **Scenarios** are scene text, addressed to no one. Example: "The reading room is empty at this hour, rain against the high windows."
- **Example Dialogues** use `{{char}}:` and `{{user}}:` lines, and that format sets the voice by itself.

An empty field shows a hint and a worked example as placeholder text, so the reminder is right where you write.

## Details: the Facts card

**Name** is required. It is used everywhere the character is named. To rename the character across their memories and old chats too, use **Rename / Replace** on **History** (see below).

**Title** is your private label for the character, such as "the protagonist" or "the rival." It is optional and is not shown to other characters.

**Aliases** are other names the character answers to. Type one and press **Enter**. Aliases appear under the name in the header. An alias may be the same as another character's name or alias, or part of it; [Characters Named but Not Present](salon-host-introductions.md) explains how Quilltap tells the two apart in a chat.

**Pronouns** can be a preset (**He/Him/His**, **She/Her/Her**, **They/Them/Their**, **It/It/Its**), **Custom** (three boxes for subject, object, and possessive), or **Not set**. When set, pronouns are put into the character's prompts so the model uses them correctly.

**Birthday** is optional. Choose a real date with the date picker (a future date is not allowed). Once set:

- The character has a definite age, recalculated every day. It goes up a year on each birthday with no further editing.
- The age appears in the header and beside the picker.
- Wherever other characters are given this character's identity, Quilltap states the age first, so you do not need to write an age in the Identity text.
- The age is based on the real calendar, not on a chat's story date, so a birthday means the same thing in every chat. A person born on 29 February turns a year older on 1 March in years that have no 29 February.

Leave the birthday empty and the character's age is whatever your text says. Click **Clear** to remove a birthday.

**Kind of character** has two choices:

- **Roleplay character** (the default) is a person inside the story, with their own stakes. They react to events and act on them.
- **Assistant** is a helper whose job is doing work for you, such as research, drafting, or bookkeeping.

The choice affects how the character is played, not what they are in the story. A ship's computer who lives in the scene is still a roleplay character. With [Agent Mode](agent-mode.md) on, a roleplay character uses tools as actions in the scene and still answers in story prose. An assistant researches, verifies, and delivers a finished report.

A roleplay character also gets a short standing note on each turn about how to play a person in a story: the character may supply plausible small details where nothing on record contradicts them, is played as written (flaws included), and brings their own troubles into the room. What you narrate, the conversation, the character's memories, and real tool results all outrank the character's inventions. Their system prompt outranks the note. An assistant gets no such note and is instructed to say plainly when it does not know. Every character is a roleplay character until you change it. See [Sample Prompts](prompts.md) for details.

**Tags** are chips you add or remove; each change saves at once. See [Tags](tags.md).

## Details: the Dossier card

The Dossier has six Markdown text fields. In them, `{{char}}` and `{{user}}` placeholders (and the character's own name and default partner's name) are highlighted so you can see where they are. The formatting toolbar sticks to the top as you scroll through a long field.

**Identity** is what a stranger could know on sight or by reputation: name, station, occupation, public reputation. Keep out private habits and inner motives. Quilltap puts the character's age (if you set a birthday), public progressions, and pronouns ahead of this text wherever other characters are told who someone is, such as the Host's introduction when a character joins a room, a card for someone mentioned but absent, and Carina's answerer. Do not repeat those facts here.

**Description** is how acquaintances perceive the character: behavior, mannerisms, speech habits. It is not for physical looks (use **Appearance → Physical description**) and not for inner thoughts (use Personality). It can run to several paragraphs.

**Manifesto** holds the basic truths the character is built on. Every other field should agree with it. Only the character reads it, so address them directly: "You believe the strong protect the weak. You have never broken a promise." It is saved in the vault as `manifesto.md`.

**Personality** is what the character knows about themselves, the inner drivers of how they speak and act. Other characters do not see it unless the character reveals it. Address the character directly.

**First Message** is the character's opening line in a new chat. Write it in their voice, and keep it short (one or two sentences) unless the story needs more.

**Example Dialogues** are sample exchanges in `{{char}}:` and `{{user}}:` form. Add examples that show the voice you want, and remove ones that no longer fit. An empty field is valid and means "no examples."

## Details: template tools

Quilltap understands two placeholders. `{{char}}` stands for whichever character is speaking, and `{{user}}` stands for the person they are talking to. If you write a character with placeholders instead of fixed names, you can use that character with a different conversation partner and they will address the new person correctly.

The Dossier card has a **Template tools** bar. A button appears only when it has something to do, and shows the number of occurrences in parentheses:

- **Name → `{{char}}`** replaces the character's own name with the placeholder. The button shows the character's actual name, such as "Ariadne → `{{char}}`".
- **Partner → `{{user}}`** does the same for the character's default conversation partner, and shows that partner's name. It only appears if you picked a partner on **Chat Defaults**.
- **`{{char}}` → Name** puts the character's name back in place of the placeholder.
- **`{{user}}` → name…** opens a dialog with a list of the characters you play (some apps call these personas). Choose one and every `{{user}}` becomes that character's name. The character you are editing is not on the list, and the button does not appear if you play no other character.

Each tool changes the whole character: Dossier text, every scenario, the first message, example dialogues, every system prompt, and the physical description text and image prompts. The change is saved immediately. If nothing needs replacing, you see "No replacements needed."

## Details: progressions, vault, and metadata

**Progressions** are timed spans a character carries, such as a pregnancy, a recharging weapon, or a sentence being served. See [Progressions](character-progressions.md).

**The Vault card** is read-only. It names the character's vault (the document store Quilltap keeps for that character), links to it in the Scriptorium, and shows counts for the **Core**, **Knowledge**, **Scenarios**, **Subprompts**, and **Mail** folders. It also says how many of the character's managed files are present and lists any that are missing. A missing file is written again the next time its field is saved.

**The Metadata card** lists the keys in the character's `metadata.json` fact sheet and has an **Edit metadata.json…** button. The button opens the file as JSON in a dialog with its own **Save**. The content must be a JSON object (`{ … }`). Anything else is refused with a reason and nothing is saved. The `progressions` key is reserved: a file that contains it is refused, because progressions are edited on the Progressions card, and the editor leaves that key alone when you save. The button is greyed out until the character has a vault.

## The character's vault

Each character has a private vault in the Scriptorium (see [The Scriptorium](mount-points.md)). A vault is a small document store that holds files mirroring the fields on the character's page. The page and the vault are the same data: every save on the page updates the matching file, and edits you make to a file in the Scriptorium show up on the page.

| Vault file | What it holds |
|---|---|
| `properties.json` | Pronouns, birthday, aliases, title, first message, kind (`roleplay` or `assistant`), and other settings |
| `metadata.json` | The fact sheet (see below) |
| `identity.md`, `description.md`, `manifesto.md`, `personality.md` | The matching Dossier fields |
| `example-dialogues.md` | Example Dialogues |
| `physical-description.md` | The Full Description |
| `physical-prompts.json` | The shorter physical prompts, plus the **Humanoid** setting |
| `Prompts/*.md` | System prompts, one file each |
| `Scenarios/*.md` | Scenarios, one file each |
| `Subprompts/*.md` | Subprompts, one file each (see [Character Subprompts](character-subprompts.md)) |
| `Wardrobe/*.md` | Wardrobe items, one file each |

### Prompt and scenario files

Saving a prompt or scenario changes only that file. Files you add yourself are never deleted by a save.

- A prompt file needs YAML frontmatter with an `id` and a `name`, and may add `isDefault: true`. A file without frontmatter or without a `name` is skipped, and the others still load.
- A scenario file starts with a `# Title` heading, followed by the scene text. If the heading is missing, Quilltap uses the file name as the title. Frontmatter may carry an `id`, a `description`, and `archived: true`.
- Each prompt and scenario keeps its `id`, so renaming one, on the page or in the Scriptorium, does not break a chat that uses it. A file written by hand without an `id` is given one the next time it is saved.

### Wardrobe files

Each file in `Wardrobe/` is one item. The frontmatter has a `title`, a `types` list (one or more of `top`, `bottom`, `footwear`, `accessories`, `hair`), and optional fields, such as `imagePrompt` (a short phrase sent to image generators in place of the title), `appropriateness`, and a `default` flag. The body is a free-form description. A `hair` item is a hairstyle (a braid, an updo, a wig). The hair's color and length belong in the physical description.

A composite item is an outfit that bundles other items. It adds a `componentItems` list of item slugs (the lowercase, hyphenated title, such as `blue-tweed-jacket`) and may set `replace: true`, which empties the slots it covers when worn. A bundle that contains itself is cut to avoid a loop, with a log note, and the item itself is kept. The old `Outfits/` folder is no longer read. To add an item by hand, drop a `.md` file into `Wardrobe/` with `title:` and `types:`. Quilltap fills in the `id` and timestamps. Items with `archived: true` are hidden from the usual lists.

## When the vault is damaged

If a character's `properties.json` is missing, is not valid JSON, or holds a value Quilltap will not accept, the character's page shows a vault inventory instead of the character. It lists each main file, whether it exists and reads correctly, and the reason when it does not.

- **Missing files** (`properties.json` or `metadata.json`) can be recreated with the **Restore** button. It writes fresh default copies and touches nothing else. If an uploaded file that is not readable as text holds the name `properties.json`, **Restore** first renames the upload to `properties-1.json`. **Restore** does not work for an archived character, whose vault takes no new files: a character who is archived and has no `properties.json` cannot be rehydrated, and can only be deleted or restored from a [backup](system-backup-restore.md).
- **Files that exist but cannot be read** are never overwritten automatically, because they hold the only copy of the character's data. Open the vault in the [Scriptorium](mount-points.md), fix the file by hand using the reason shown, and click **Look again**. If an uploaded file that is not readable as text holds one of the other names, rename or move the upload there instead. Until you do, saving the matching field is refused with a message that names the file.

The character still appears in the Aurora list while the vault is damaged, so you can always reach the inventory. Chats the character is in still open, but the character cannot reply and has no card in the Participants drawer. The folded sidebar shows them as **Unknown**, unless they are wearing a disguise. If their turn comes, it fails with an error, which can pause the chat. No picture of a scene they are present in is made until then. Repair the vault to bring them back. At startup, Quilltap creates a missing `properties.json` or `metadata.json` but only reports a file it cannot read, in the log and in the [Almanack](the-almanack.md), and leaves it as it was.

## The metadata.json fact sheet

`metadata.json` is a place for facts about the character that no field on the page covers. Quilltap does not interpret your keys. Any JSON value is allowed, as long as the file is an object:

```json
{
  "hasAnsibleAccess": true,
  "clearanceLevel": 3,
  "faction": "Ordo Aurum",
  "knownLanguages": ["Trade Cant", "High Gothic"]
}
```

- **What it is for.** [Custom tools](custom-tools.md) can read it. For example, an outcome table can check `hasAnsibleAccess`, so the same locked door opens for one character and not for another.
- **One reserved key.** `progressions` holds the character's timed spans. Quilltap checks its shape, and the Progressions card edits it. An entry Quilltap cannot read is dropped by itself, and the rest of the file is untouched. All other keys are yours.
- **You are the only author.** No generator, including character creation and the Optimizer, writes to this file.
- **It is not part of any prompt.** The raw sheet is never sent to a model. The one exception is the derived report from `progressions` (for example, "you are 20 weeks along"). The stored timestamps are never shown.
- **It is an ordinary vault file.** A character with **System transparency** on can read and edit it with the document tools, along with other characters at the same table. A character with it off cannot see it. See [System Transparency](character-system-transparency.md).
- **A missing or unreadable file is not a fault.** A character without the file has an empty sheet. New characters start with `{}`. If the file cannot be parsed, it reads as empty and a warning goes to the log.
- **The page saves only the keys you changed.** The Metadata card and the Progressions card each save their own keys, merged on the server, so they do not overwrite each other or keys added by a tool.

## Prompts: system prompts

A system prompt tells the AI model how to play the character. A character can have several, each with a name. Add, preview, import, edit, or delete them on the **System prompts** card. The **star** beside a prompt makes it the default. Clicking another prompt's star moves the default to it. See [Character System Prompts](character-system-prompts.md).

To edit a prompt, open **Prompts**, click the prompt's pencil button, make your changes, and click **Save** in the dialog.

Tips for writing one:

- Start from the existing prompt and refine it instead of replacing it.
- Be specific about voice, values, and limits, and avoid contradicting yourself.
- Keep each prompt under about 500 words. A long, tangled prompt makes behavior less predictable.
- If the character has distinct modes ("when speaking to allies," "when alone"), give each mode its own prompt and keep the core personality the same across them. In a chat, switch prompts from the participant's card. The default is used when nobody picks.

A well-organized prompt covers identity, personality, communication style, values, constraints, and how to respond. Compare:

```
You are a detective. Act like a detective.
```

with:

```
You are Detective Sarah Chen, a 15-year veteran homicide detective.
You're analytical and detail-oriented. You speak directly, no nonsense.
You care deeply about victims but hide it behind professionalism.
You have dark humor about your work. You ask probing questions and
notice small details others miss. Stay in character as Sarah always.
```

## Prompts: subprompts and scenarios

**Subprompts** are short, optional instructions you turn on per chat. See [Character Subprompts](character-subprompts.md).

**Scenarios** are named scenes, each with a title and Markdown text. A character can have any number of them, such as one for the tavern and one for the road.

- Click **+ Add Scenario** to open a dialog with a title and a body. Both are required before you can save. The pencil on a row opens the same dialog. The bin asks first, in a small box with a **Delete scenario** button, then deletes the scenario.
- The **star** on a row makes it the default scenario, which a new chat opens on unless you pick another. Click it again to clear the default.
- **Archive** a scenario you are done with instead of deleting it. It stays on the card with an **Archived** badge and a **Restore** button, but it disappears from the starting-scenario drop-downs in chats until someone ticks **Show archived**. Existing chats that already used it are not affected.
- If you delete the default scenario, the character has no default until you star another.

## Appearance

**Photos.** The character's gallery. The **Photo Album** and **Avatar Rolls** are file browsers: upload pictures, sort them into folders, set one as the avatar from its **⋮** menu, and delete pictures. The **Photo Album**, **Avatar Rolls**, and **Wardrobe Pictures** parts start collapsed with their counts. See [Character Gallery](character-gallery.md).

**Depiction guidelines** are the character's own rules about how they may be shown in story backgrounds and other generated images. They are mandatory constraints sent to the image prompt writer whenever the character appears, but they never apply to plain avatars. The guidelines are stored as `depiction-guidelines.md` in the vault and save as you write. See [Image Aesthetics](image-aesthetics.md).

**Wardrobe.** **Open wardrobe** opens the [Wardrobe](wardrobe.md) dialog, where you make, wear, and paint items. The card shows what is within the character's reach (their own items, items from their groups, and Quilltap General items) and holds their dressing instructions. Permission to dress themselves is on **Abilities**.

**Inventory.** **Open inventory** shows the objects the character carries. The card lists what they carry when they arrive in a chat. See [Inventory](inventory.md). Permission to manage it is on **Abilities**.

**The Atlas.** **Open atlas** shows a private atlas of things only this character knows about, such as a hidden room. When one is mentioned in a chat, only this character is told what is written there. See [The Atlas](atlas.md).

**Disguises.** The card counts the disguises kept in the character's own vault. **Open disguises** opens the disguise library on that shelf, where you make and edit false faces for this character to wear in a chat. Only this character can be given the disguises kept here; their groups', the chat's project's and Quilltap General's shelves are open to them too. No character can read any of them. See [Disguises](disguises.md).

## Appearance: physical description

A character has exactly one physical description. It helps the AI keep the character's looks consistent and gives image generators something accurate to paint. The card has no **Save** button. Text fields save as the Dossier fields do, and **Humanoid** saves when you click it.

**Clear** (it asks first, in a small box with **Delete description** and **Cancel**) empties the whole description: the full text and every prompt. It leaves the **Humanoid** setting as it was.

Each prompt box shows a character counter just below it:

- **Head & Shoulders** (500 characters) is used for avatars. Describe only what a head-and-shoulders crop shows: face, hair, expression, neckline, visible upper clothing. Do not include anything below the shoulders. Describe hair color, length, and texture here. A deliberate style (a braid, an updo, a wig) belongs in the wardrobe's hair slot, so the character can change it without a rewrite.
- **Short Prompt** (350), **Medium Prompt** (500), **Long Prompt** (750), and **Complete Prompt** (1,000) are increasingly detailed versions.
- **Full Description** has no limit. It is the complete free-form account, from which you can write the shorter ones.

A prompt over its limit is not saved until you shorten it. The field says so, and the other fields still save. Keeping the Head & Shoulders prompt above the collar also helps avoid image providers refusing a portrait.

### Humanoid

The **Humanoid** checkbox is on by default. Turn it off for a character without a head, shoulders, or limbs, such as a clockwork of spheres or a drifting lattice of light. When it is off:

- Avatars show the whole form, not a head-and-shoulders crop. The image prompt says there is no head, face, neck, shoulders, torso, or limbs, and nothing should be made human. The avatar uses the Medium prompt first (then Long, Short, Complete, and Full), and ignores Head & Shoulders.
- Pronouns no longer decide the figure. A non-humanoid "he" is not painted as a man.
- Wardrobe pictures show worn items on the creature's form, not a standing figure.
- The Lantern's scenes and the image tool carry the same instruction for this character.
- In chat, the character's own appearance section reminds it that it has no humanoid body.
- The Character Optimizer will not suggest a Head & Shoulders prompt.

The setting is stored in `physical-prompts.json` as `"humanoid": false`. A file without the key counts as humanoid. Regenerating descriptions with the AI Wizard or Optimizer leaves it as it was.

## Abilities

The **Abilities** section has four cards. Every control saves when you change it. Where a drop-down offers **Inherit**, the option shows what it currently resolves to, such as "Inherit — currently enabled." The other choices are **Enabled** and **Disabled** (or the labels on that control).

**Trust & perception**

- **System transparency** controls whether the character can verify how Quilltap works. When it is off, the character cannot use the `self_inventory` tool, cannot see announcements from system staff (the Lantern, Aurora, the Librarian, and so on), and cannot reach any character vault, including their own, through the document tools. It overrides chat-level and project-level settings for those three things. When it is on, those settings apply. See [System Transparency](character-system-transparency.md).
- **Aurora's Core whisper** (**Inherit**, **Always offered**, **Never offered**) controls whether Aurora reminds the character of their own `Core/` vault folder from time to time. A chat can still turn it off for itself. See [Core Whisper](core-whisper.md).

**Tools & talents**

- **Can answer @-queries (Carina)** lets other chats call the character with `@Name` to answer a quick question using their personality and tools, without joining the conversation. See [Carina](carina.md).
- **Edits their own memories** is off by default. See the next section.
- **Draws diagrams** lets the character draw diagrams in the Salon. Its **Drawing style** is **Hand-drawn** (the default) or **Clean**, and is greyed out but remembered while drawing is off. See [Diagrams](diagrams.md).

**Wardrobe & inventory**

- **Dresses themselves**: whether the character may change their outfit mid-conversation with the wardrobe tools.
- **Creates outfits**: whether the character may make new wardrobe items mid-conversation. Requires tool use.
- **Let this character choose their opening outfit**: whether the character picks what to wear when a chat starts.
- **Manages inventory**: whether the character may see, pick up, equip, put down, make, and give away their objects with the inventory tools. Requires tool use.

**Control**

- **You play this character**: you write this character's lines, and they can be the partner in other characters' chats. Their own default partner no longer applies.
- **Non-player character**: an NPC is a supporting player. They are listed after the main characters in Aurora and are left off the home page's character shelf. Their chat behavior does not change.

### Edits their own memories

When this is on, the character gets two tools for their own Commonplace Book (the character's long-term memory; see [Episodic Memory](episodic-memory.md)): `read_memory`, which opens one memory by its id (a memory search shows each result's **Memory ID**), and `edit_memory`, which saves a revised version. The character can fix the text or summary, change keywords, raise or lower the memory's importance, say whom it is about, and link it to other memories. A revised memory is indexed again immediately, so the next search finds the new wording.

Rules that always hold:

- A character can only change their own memories.
- A **keystone** (a fact you pinned in place, see [Recall Relevance](memory-recall-relevance.md)) cannot be changed by the character. Only you can edit it.
- The setting is separate from **System transparency**.
- The connection profile must allow tool use. The setting also works in autonomous rooms.

## Chat Defaults

These settings are what the New Chat dialog fills in for this character. Each saves when you change it.

- **Connection profile**: the provider and model a new chat starts on. Choose **User Acts As Character** to play the character yourself. A chat can choose another profile.
- **Conversation partner**: the character you play who stands in for you in a new chat. It is greyed out while you play this character yourself.
- **Image generation profile**: the image profile chats with this character use. Optional.
- **Timestamps**: whether and how the current time is put into the prompt, for a new chat in which this is the only character.
- **Agent mode**: whether the model uses tools in several passes and checks its work before answering. See [Agent Mode](agent-mode.md).
- **Help tools**: whether the character can search Quilltap's own documentation and read instance settings.

The default system prompt and default scenario are not set here. Use the stars on the **Prompts** section.

## History

- **Conversations** lists every chat the character has been in. Each card shows a line on where things stand, taken from the chat's running summary. A chat too new to have a summary shows its latest line. **Refresh Conversation Archive** queues a fresh transcript and search index for every chat the character is in. The work runs in the background and shows on the **Tasks Queue** card (see [Managing Tasks](system-tasks-queue.md)). If some chats could not be queued, a message says how many. You rarely need this button, because Quilltap checks every conversation at startup and once a day.
- **Memories** is the character's Commonplace Book. You open and save each memory in its own dialog. See [Memory Maintenance](memory-maintenance.md).
- **Bulk edits** has **Search & Replace** and **Rename / Replace**.
- **LLM logs** are collapsed at the bottom until you open them. They record the model calls made for this character.

Conversations and Memories start collapsed, with counts beside the headings. Click a heading to open it. Lists are paged (10 conversations or 30 memories at a time) with **← Previous** and **Next →**. A search or filter takes you back to page one.

The **Search conversations** box on **Conversations** finds a chat by its title or by what was said in it:

- **Titles** match any part of the title. Capitals make no difference.
- **Messages** match whole words, and the last word you type can be just the beginning of one: `arb` finds "arbour" but not "harbour". Several words are searched together, in the order you typed them. Capitals, accents and punctuation make no difference.
- **Single letters or punctuation**, such as `C++`, are looked for exactly as you typed them, except that capitals A to Z make no difference. This is slower.
- **Languages written without spaces between words**, such as Japanese, Chinese and Thai, match any part of a message. If your search contains any text in such a language, all of it is looked for exactly as you typed it, except that capitals A to Z make no difference. This is slower too.

Only messages from you and the characters are searched. Messages posted by Quilltap's system staff, announcements, tool results and system notes are not. The **Messages** category of the search bar at the top of the screen treats words the same way, but in languages written without spaces it can miss text in the middle of a sentence; see [Search Bar](search.md).

## Bulk edits

Both tools rewrite existing text and show a preview first.

**Search & Replace** opens a short wizard. It finds a word or phrase across this character's conversations and, if you tick **Include memories**, their memories. You review the matches before you click **Replace All**. To change a term everywhere in Quilltap, not only for this character, see [Search & Replace](search-and-replace.md).

**Rename / Replace** is a full rename. One pass covers the character's own fields (name, title, identity, description, manifesto, personality, scenarios, first message, example dialogues, aliases, and system prompts), the physical description and its image prompts, every memory (including its keywords), and the titles and message text of every conversation the character is in. Only what was said in a chat is changed: messages written by Quilltap's system staff (the Lantern, Aurora, the Host, and so on), tool results and system notes are left alone.

### Rename a character

1. On **History**, under **Bulk edits**, click **Rename / Replace**.
2. Type the **New Name**. The **Current Name** is shown for reference.
3. Tick **Case sensitive matching** only if capitalization must match exactly.
4. Add more replacements if you want (see below).
5. Click **Preview Changes**.
6. Read the preview. It shows a count of changes by kind and each `before → after` with context.
7. Click **Execute N Replacements** and confirm.

The change **cannot be undone**, so check the preview. After it runs, chats whose messages changed are re-indexed in the background so search shows the new wording, and each changed memory is re-indexed straight away so the character recalls it by its new wording.

If a memory's new text cannot be indexed (for example, the embedding provider is not answering), that memory is left as it was and the result says so. Run the rename again once the provider is back. A rename cannot start while the **Search & Replace** page is running a replace; wait for it to finish, then try again.

### Replace other terms

**Additional Replacements** takes any number of pairs. Click **Add**, fill in **Find** and **Replace with**, and turn on the **Aa** box on a row where case must match. You can rename, add replacements, or do both in one pass. Examples: "Snips" to "Ace" (an old nickname), "pirate ship" to "airship" (a genre change), "London" to "New York" (a setting change).

## Common editing tasks

**The character acts out of character in chats.** Identify the specific behavior. On **Prompts**, open the default system prompt and add a precise instruction, for example "Do not break character to explain yourself." Save and try a new chat. Check that no other field contradicts it.

**Set up a character for a new campaign.** Add a new scenario for the new setting and star it if it should be the default. Keep the old scenarios, since they are still useful for flashbacks. Update the Description if time has passed, add any needed context to the system prompt, revise the physical description if it changed, and test in a new chat.

**Add relationships.** On **Details**, add a line to Personality or Description, such as "Close relationship with [Name]. Has tension with [Name]." It saves as you type.

**Fix an accent or speech pattern.** Add a communication instruction to the system prompt ("You speak with a Southern accent and drop the g from -ing words"), then add Example Dialogues that show it.

**Change the tone.** Adjust Personality and First Message, add Example Dialogues in the new tone, and add one tone instruction to the system prompt.

**Handle contradictory traits.** Say so in the prompt and explain the contradiction ("You seem tough but are deeply empathetic. Express both sides naturally").

**Test your changes.** Click **Start Chat**, try different kinds of conversation, return to the page, adjust, and repeat. Change one thing at a time so you can tell what helped.

## If something goes wrong

**The save chip says "Could not save."** Check your connection and click **Retry**. Your text is still in the field. If the failure persists, copy the text elsewhere and look at the [Log](the-log.md).

**The page is read-only.** The character is archived. Click **Rehydrate**.

**Changes seem not to apply in a running chat.** An edit applies from the character's next reply, in running chats too. The exception is a character who answers through [The Courier](the-courier.md) (you copy the prompt to an outside app): click **Use full context** on their next turn, or the outside LLM keeps the earlier text. Replies already in the chat do not change, and a model may go on in the style of its earlier lines. To test a character without that influence, start a new chat.

**The page shows a vault inventory instead of the character.** The vault is damaged. See "When the vault is damaged" above.

**The Metadata card's Edit button is greyed out.** The character has no vault yet. Save any field once and the vault is created.

**A button in the Template tools bar is missing.** It appears only when there is something to replace. For **Partner → `{{user}}`**, set a default conversation partner on **Chat Defaults** first.

**A character is flat or repeats itself.** Add Example Dialogues in the voice you want, make the Personality specific, and try a stronger model. The [Character Optimizer](character-optimizer.md) can suggest improvements from the character's memories.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/aurora/:id")`

## Related Pages

- [Character Creation](character-creation.md) — creating new characters
- [Character System Prompts](character-system-prompts.md) — managing system prompts in depth
- [Character Subprompts](character-subprompts.md) — short per-chat instructions
- [Non-Quilltap Prompt Generator](character-external-prompt.md) — a prompt to use the character in another tool
- [Diagrams](diagrams.md) — letting a character draw in the Salon
- [Progressions](character-progressions.md) — timed spans a character carries
- [Organizing Characters](character-organization.md) — tags and management
- [Chats](chats.md) — testing a character in conversation
- [Characters Overview](characters.md) — about characters
- [Disguises](disguises.md) — false faces a character can wear in a chat
