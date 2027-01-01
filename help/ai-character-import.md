---
url: /aurora
---

# AI Character Import (Summon From Lore)

> **[Open this page in Quilltap](/aurora)**

Summon From Lore builds a complete character from source material you already have: a wiki page, a character sheet, a story excerpt or a few rough notes. You supply the text. A language model (an AI that reads and writes text) reads it and fills in the character's fields for you: description, personality, prompts, appearance, wardrobe, pronouns, and optionally memories and a sample conversation. You review the result before anything is saved.

This is faster than copying text into the character editor by hand, and it works best when your source material is detailed.

## What it costs

Summon From Lore sends your source text to the AI provider behind the connection profile you pick (a saved set of provider, model and API key settings; see [Connection Profiles](connection-profiles.md)). It makes several separate requests, one per part of the character. With a paid provider that costs money, and a long source or a strong model costs more. A local model costs nothing in fees but may be slower and less accurate.

## Where to find it

There are two doors, and both open the same wizard:

- On the **Characters** page, click **Summon From Lore** in the toolbar.
- In a chat, open the dialog for adding a character to the chat and choose **Summon from Lore**. The new character is selected for you when it finishes.

The wizard has four steps, shown as numbered circles at the top.

## Step 1: Source Material

Give the model something to read. You need at least one file or some pasted text before **Next** becomes available.

- **Upload Source Files**: drop files onto the box or click it to browse. Accepted types are `.txt`, `.md` and `.pdf`. You can add several files. Each file shows its size and a **Remove** button. The files are uploaded to your Quilltap file library. Quilltap reads the first 50,000 characters of each file. If a file is longer, split it into several files. A file larger than 10 MB is not read at all.
- **Freeform Text**: paste anything else you want the model to know, such as backstory, personality notes or wiki text. Pasted text is not cut.

Several short documents work well together, for example a wiki page for the backstory and a separate note for personality.

## Step 2: Configuration

- **Connection Profile**: the provider and model that will do the work. Your default profile is selected for you. The list shows each profile's name, provider and model. If the list says no profiles were found, create one first in Settings (see [Connection Profiles](connection-profiles.md)). A more capable model gives better results.
- **Generate Memories**: on by default. The model extracts key facts and experiences from your source as Commonplace Book memories (the character's long-term memory), so the character knows them in chat.
- **Generate Example Chat**: off by default. The model writes a short sample conversation that shows how the character talks. When you import the character, the conversation is added to your chats. The new character is its only participant: the lines on the other side belong to no one until you add a character of your own and play as them. The conversation is also in the `.qtap` file, if you export one.

Click **Generate Character** to start.

## Step 3: Generation

Quilltap works through the character part by part and shows the state of each part: waiting, in progress, finished, or finished with a warning. The source analysis and **Character Basics** run first. The parts after them do not depend on each other, so several run at the same time (four by default) and more than one can show as in progress. To change how many run at once, see [Character Generation](character-generation.md). A run can take a minute or more, longer for long sources.

| Part | What it produces |
|---|---|
| Analyzing Source Material | A summary of the source. This runs only when the source is longer than about 30,000 characters. |
| Extracting Character Basics | Name, title, identity, description, manifesto, personality and a starting scenario |
| Generating Dialogue | A first message and example dialogue |
| Creating System Prompts | Instructions for how to play the character |
| Describing Appearance | Physical descriptions at five levels of detail, which are also used when generating images |
| Generating Wardrobe | Clothing, accessories and hairstyles, each with a short cue for image generation, plus one or two complete outfits. The everyday outfit is marked as the character's default. |
| Determining Pronouns & Aliases | Pronouns, and any nicknames the source establishes |
| Generating Memories | Only if you ticked **Generate Memories** |
| Creating Example Chat | Only if you ticked **Generate Example Chat** |
| Assembling Export | Packs everything into Quilltap's `.qtap` format |
| Validating Data | Checks the result. If it finds faults, a **Repairing Issues** part appears and tries to fix them. The repair may correct values but will not discard memories or wardrobe pieces. |

Only the character basics are required. If another part fails, the others still finish, and the failed part is marked with a warning.

If a file is too long to read whole, or cannot be read, a notice above the list of parts names the file and gives the reason. The run goes on with the rest of your material. If nothing else is left to read, the run stops with an error.

A part is also marked with a warning if the model ran out of room and stopped mid-sentence. Quilltap does not keep half-written text and call it done. The short appearance descriptions have strict length limits. If the model goes over, Quilltap trims the text back to the last complete phrase.

Quilltap generates IDs and timestamps itself. The model never makes them up.

### If generation fails

If the whole run fails (the model returned nothing, the profile was deleted, the server hit an error), the error appears with two buttons:

- **Back** returns to the configuration with your material and settings still in place.
- **Retry** runs the generation again.

If you close the dialog during generation, the work stops on the server too.

When generation finishes, click **Review Results**.

## Step 4: Review & Import

Check the character before it is saved. The page shows:

- A notice at the top, if a source file was cut or left out. It names each file and the reason.
- **Character Summary**: name, title, pronouns, aliases and a short preview of the description.
- **Generated Wording**: the generated prose fields and system prompts, each with a note about how that field is meant to be written.
- **Generated Content**: a check mark for each part that succeeded and a warning for each part that did not.
- Counts of physical descriptions, system prompts, wardrobe items and outfits, memories and example chat messages.

Then choose one of four buttons:

- **Import Character** saves the character to Quilltap. A success message names the character and says how many items came in with them.
- **Export as .qtap** saves the result to a file instead, without adding the character to your list. The file holds everything the wizard made. You can import it later, here or in another Quilltap, using **Import Data** (see [Importing and Exporting Characters](character-import-export.md)). The button is also on the success page, in case you want a copy of a character you already imported.
- **Add More & Regenerate** returns to step 1 with your material kept. Add more sources and run again. Only the parts that failed or are missing are generated again; parts that already succeeded are kept.
- **Start Over** clears everything.

After a successful import, **Import Another Character** starts a new run, and **Done** closes the wizard.

## Which field holds what

The wizard puts each fact in one place. Knowing the purpose of each field helps you edit the result.

- **Identity** is the outside view: what strangers know on sight or by reputation, such as name, occupation and public standing. It is written about the character in the third person.
- **Description** is the acquaintance's view: behavior, mannerisms and verbal habits. It never describes physical appearance. It is also written in the third person.
- **Manifesto** holds the character's foundational tenets, the truths everything else must stay consistent with. It is written to the character, in the second person ("You do not lie to Charlie").
- **Personality** is the character's own self-knowledge: inner drivers, motives and beliefs. It is also written to the character.
- **System prompts** tell the model how to play the character ("You are...", "You always..."). They describe the performance, not the lore.
- **Physical descriptions** cover appearance only, nothing a person could take off. They are short phrases rather than sentences, because they are also used as image prompts.
- **Wardrobe** holds everything removable: clothes, accessories and outfits.
- **Pronouns and aliases** are filled in only when the source supports them. The wizard does not guess.

If your source describes a coat the character always wears, it goes into the wardrobe, not into the physical description.

The system prompts the wizard writes also tell the character to respect that the conversation belongs to you as well: what you narrate is what happened, the chat outranks the character's own notes, and the character does not invent setting facts to win an argument or demand sign-offs or conditions from you. A line about a trusting relationship with you is added only when the source (or the wizard's reading of the character's relationships) makes the character your companion, partner, family or crew. For a neutral, professional, hostile or unknown relationship it is left out.

A summoned character is created as a roleplay character. If you want an assistant instead, change the kind in the **Facts** card in the **Details** section of the character's page, and then run the Optimizer or the Wizard again. See [Character Optimizer](character-optimizer.md).

## Getting better results

- Detailed source material produces a more accurate character than a few lines of notes.
- Use several files if you have them.
- If the result disappoints, try a more capable model in a different connection profile, or use **Add More & Regenerate** with extra context.
- Leave **Generate Memories** on if you want the character to know their own history in chat.

## If something goes wrong

**Next is greyed out in step 1.** Add a file or paste some text.

**The profile list is empty.** You have no connection profiles. Create one in Settings first.

**An uploaded file is rejected.** Only `.txt`, `.md` and `.pdf` files are accepted. For anything else, copy the text and paste it into the **Freeform Text** box. When you add several files and one fails, the others are still added, and a message names the one that failed.

**A notice says that not every page of the source material reached the model.** A file was longer than 50,000 characters, was empty, or could not be read. The notice names the file. Split a long file into several files, or paste the missing text into the **Freeform Text** box. Then use **Add More & Regenerate**.

**A part shows a warning.** That part failed or was cut off. The rest of the character is usable. Open the character after import and fill in the missing field by hand, or use **Add More & Regenerate** to run the failed part again before importing.

**Several parts show rate-limit or "too many requests" warnings.** Your provider is refusing that many requests at once. Lower the number in [Character Generation](character-generation.md), then regenerate the parts that failed.

**The character sounds wrong in chat.** Review the system prompts and edit them on the character's **Prompts** section. See [Character System Prompts](character-system-prompts.md).

**The result mixes up physical features and clothing.** Edit the physical description and the wardrobe on the character's page, or add a clearer source and regenerate.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/aurora")`

## Related Pages

- [Character Creation](character-creation.md) — making a character by hand
- [Character Editing](character-editing.md) — changing a character's fields
- [Importing and Exporting Characters](character-import-export.md) — `.qtap` and SillyTavern files
- [Connection Profiles](connection-profiles.md) — setting up AI providers
- [Character Optimizer](character-optimizer.md) — refining a character from memories and instructions
- [Roleplay Templates Settings](roleplay-templates-settings.md) — templates and prompts
