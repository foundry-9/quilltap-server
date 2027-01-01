---
url: /salon
---

# Disguises

> **[Open this page in Quilltap](/salon)**

A disguise lets a character in a chat appear to everyone else as someone different: another name, other aliases, pronouns, age, identity, description, appearance and portrait. The character underneath is unchanged and knows who they are. Only the other characters, the Host's notices, the pictures and the summaries meet the disguise. Use it for a masked ball, a spy under cover, an impostor, a shapeshifter, or a character who returns to a story under a new name.

You put a disguise on a character from the Salon (Quilltap's chat screen), and you take it off again when you choose. Characters cannot put on or remove a disguise themselves, and they cannot read the files where disguises are kept.

## What is a disguise?

A disguise is a small file that describes a person who does not exist. It holds:

- a name and aliases (other names it answers to);
- pronouns and an age;
- an identity (what the world knows of them), a description (how they come across) and a physical description (what the eye sees), with optional shorter image prompts;
- a portrait;
- optional notes for the wearer on how to play the part;
- an optional outfit that goes on with the disguise.

A disguise replaces every outward fact of the wearer. Nothing of the wearer shows through. A field you leave empty is empty for the room: with no pronouns, none are stated; with no physical description, none is given to a model or to an image generator. This means a disguise can change a character's sex or shape as easily as their name.

If you want a character to keep their own face and manner under a false name, use **Copy from a Character…** (see "How do I make a disguise?") and give the copy a new name.

## Where are disguises kept?

Each disguise is a Markdown file in a folder called `Disguises/`. That folder can exist on any of four shelves, the same four that the Wardrobe, the Inventory and the Atlas use:

| Shelf | Who can be given the disguise |
|---|---|
| A character's vault (the document store Quilltap keeps for that character) | That character only |
| A group | Any member of the group |
| A project | Any character in a chat of that project |
| Quilltap General | Any character in any chat |

A character's vault is the set of documents stored for that character. When you put a disguise on someone, you can choose from every shelf they can reach. If two shelves hold disguises with the same name, both are listed, each with its shelf.

**Characters cannot read the `Disguises/` folder.** This applies to every character, including the wearer and characters with System Transparency on. The document tools answer "not found" for anything in that folder, listings leave it out, and its files are never searched or embedded (turned into the numeric form used for search). If a store already had a folder named `Disguises`, its files become closed to characters the next time they are written or scanned. You can still open and edit the files yourself in the Scriptorium (Quilltap's document store browser).

## How do I open the disguise library?

- **On a character's page in Aurora** (the characters screen): open the **Appearance** section. The **Disguises** card shows how many disguises are kept in the character's own vault. Click **Open disguises**.
- **On the Aurora index:** click the **Disguises** button in the toolbar at the top of the character list. It opens on Quilltap General.
- **On a project's page in Prospero:** expand the **Disguises** card. See [Project Disguises](project-disguises.md).
- **In a chat:** the **Manage Disguises…** button in the **A Change of Face** dialog opens the library on the wearer's own shelf.

At the top of the library, a dropdown chooses the shelf. Below it is a browser with a search box (it searches names, aliases and identities), **Show archived**, folders, and a row for each disguise. Each row shows the portrait, the name, the aliases and the first line of the identity, plus small tags such as **archived** and **no body to draw**.

## How do I make a disguise?

1. Open the library on the shelf where the disguise should live.
2. Click **+ New Disguise**.
3. Fill in the fields (see the next section). Only **Name** is required.
4. Click **Save**.

**Copy from a Character…** makes a new disguise from a real character instead. Choose the **Character**, optionally type a **New name (optional)**, and click **Copy**. Quilltap copies the character's name (or your new one), aliases, pronouns, current age, identity, description and physical description with its image prompts. The portrait is not copied. This is a one-time copy: later changes to the character do not change the disguise, or the other way round. The new disguise opens in the editor so you can adjust it.

A name must be unique among the live disguises on one shelf. If it is taken, the editor says so under the name.

## What does each field in the editor do?

- **Name.** What the room calls the wearer. Up to 100 characters.
- **Aliases.** Other names the disguise answers to. Press Enter or a comma after each. Up to 20.
- **Pronouns.** How others refer to the wearer. **Not set** states no pronouns at all.
- **Age.** A whole number of years. It never changes. Leave it empty to state no age.
- **Identity**, **Description** and **Physical Description.** The same three texts a character has, written in the third person and read only by others. Identity is what the world knows of them, description is how they come across in conversation, and physical description is what they look like.
- **Image prompts (optional).** Five shorter versions of the physical description (**Head and shoulders**, **Short**, **Medium**, **Long**, **Complete**) for image generation. An empty one falls back to the next filled one, and finally to the physical description.
- **Has a body that can be drawn as one.** On by default. Clear it for a disguise with no figure, such as a voice on the radio. Image generation then treats the wearer as a thing, not a person.
- **Outfit (optional).** Wardrobe items that go on with the disguise and come off with it. Pick them from this shelf's wardrobe or Quilltap General's under **Add from the wardrobe…**, or type a title and click **Add**. Up to 50 pieces. Each piece is looked for in the wearer's own wardrobes when the disguise is put on. A piece that cannot be found is skipped.
- **Notes for the wearer.** How to play the part. Written to the wearer in the second person, and read by the wearer alone.
- **Folder.** Where the file sits inside `Disguises/`. Folders are only for your browsing. They do not change who may wear the disguise.

An existing disguise also shows **Archived**, its pictures and its **Letters waiting**.

## How do I manage portraits, archiving, moving and copying?

**Portraits.** In the editor of a saved disguise, the pictures section lets you **Upload…** a picture or **Generate** one from the physical description. For an upload, JPEG, PNG, GIF, WebP, AVIF and SVG files up to 10 MB are accepted. Generating calls your image provider, which may cost money. **Use** makes a picture the current portrait. With no portrait, the disguise shows a mask icon in the Salon.

**The row menu (⋮)** on each disguise has **Edit**, **Duplicate**, **Move to folder…**, **Copy to folder…**, **Move to another shelf…**, **Copy to another shelf…**, **Archive** (or **Restore**) and **Delete**.

- **Archive** keeps the file but stops offering the disguise to anyone. You can also tick **Archived** in the editor. **Show archived** in the browser lists archived disguises.
- **Move to another shelf…** keeps the disguise's identity, portraits, folder and any letters waiting for it. From then on, only characters who can reach the new shelf can be given it.
- **Copy to another shelf…** makes a new, separate disguise with copies of the portraits. Letters waiting for the original stay with the original.
- **Delete** removes the disguise and its portraits for good. The confirmation tells you how many letters are waiting for it, because they are deleted too.

If you copy a disguise's file inside the same store in the Scriptorium, both files have the same ID, and Quilltap uses the one whose name matches (then the one with the later `updatedAt` date, then the first by path); editing and archiving change only that one. Deleting the disguise or moving it to another shelf is refused until you delete the other file or give it an `id` of its own.

A chat that is already using a disguise keeps its own copy of the disguise as it was when it was put on. Editing, archiving, moving or deleting the file does not change that chat until you press **Refresh from the File** there.

## How do I put a disguise on a character in a chat?

1. Open the chat and open the chat sidebar's Participants section.
2. On the character's card, click the mask button in the row under the name. Its tooltip reads "A change of face for" the character. The **A Change of Face** dialog opens.
3. Under **The disguises within reach**, pick a disguise. You can type in **Search by name or alias** to narrow the list. A preview shows the portrait, names, pronouns, age, the three texts, the outfit it comes with, and how many letters are waiting for it.
4. Under **How shall the room hear of it?**, choose one of the three options described in the next section.
5. If the room is not being told openly, tick anyone under **Who is in on it?** who should know who the wearer really is. Nobody is ticked by default.
6. If the disguise has an outfit, leave **Dress the part** ticked to put it on, or clear it to keep the current clothes.
7. Click **Put It On**.

The dialog shows "Waiting for the room to finish speaking…" if a character is in the middle of a reply. The change happens between turns, so no reply is split across it.

**Wearing now** at the top of the dialog shows the current disguise, when it went on, and who is in on it. **Earlier in this chat:** lists the seat's earlier disguises with their dates.

## How will the room hear about it?

The three choices under **How shall the room hear of it?** are:

- **Slip out, stroll in.** To the other characters, the wearer leaves and a stranger arrives. The Host (the part of Quilltap that posts notices about who is in the room) posts the same departure and welcome it would post for a real removal and a real arrival, including the newcomer's card. Aurora's note about the newcomer's outfit follows. Only your chip in the transcript is labeled **Disguise**.
- **Before their very eyes.** Everyone present watches the change and knows who it is. The Host announces it openly, and the chip is labeled **Unmasking**. Every character present, and any who join later, is in on it.
- **Not a word.** Nothing is posted. The name simply changes from that moment. If you want to write the announcement yourself, choose this and use [Insert Announcement](insert-announcement.md).

With **Slip out, stroll in** or **Not a word**, the wearer's real name belongs to someone who, as far as the other characters know, isn't there. If someone mentions it, the name gets the usual chip, and the wearer is listed under **Characters not here** in the **Concepts Named** drawer. For you, that row adds "present, disguised as" and the name the disguise goes by.

Whichever you choose, the Host sends a private note to the wearer saying what just happened and what the room believes. Each character you ticked under **Who is in on it?** also gets a private note telling them who the disguise really is. There are two exceptions. A character you play gets no note, as the wearer or as someone you ticked. A ticked character who is **Absent** gets no note either; they are in on it all the same, and are told so on each turn once they are back. These notes are labeled **Disguise (private)** and you always see them, even with whispers hidden.

When a character learns the truth, through **Before their very eyes** or by being let in, Quilltap also saves one memory for them that the disguise was the wearer. The memory is saved only for characters who are **Active** or **Silent** at that moment, and never for a character you play. This happens in the background, so it can take a moment. If your embedding provider does not answer, Quilltap tries again up to two more times over the next few minutes. The section **How do memories work with disguises?** on this page says what happens when the memory cannot be saved.

## How do I change, refresh or take off a disguise?

Open **A Change of Face** again from the mask button.

- **Change.** Pick a different disguise and click **Change**. The old disguise comes off and the new one goes on in one step, with one announcement. Characters who were in on the old disguise stay ticked under **Who is in on it?**, so they are in on the new one too. Untick anyone who should meet the new disguise as a stranger. Quilltap treats everyone who is in on the new disguise as learning it now: each character who is in on it gets a new memory that names the new disguise, and each one left ticked gets a new private note.
- **Take It Off.** Removes the disguise, announced in the way you choose. If the disguise put an outfit on, **Change back (when taking it off)** is ticked: the character's clothes go back to what they wore before. Clear it to keep the disguise's clothes on.
- **Refresh from the File.** Re-reads the disguise's file after you have edited it, without any announcement. Quilltap finds the file by the disguise's identity, so the refresh still works after you rename the disguise, move it into a folder or move it to another shelf the wearer can reach. If you renamed the disguise, the refresh works as a change to the new name, with nothing said to the room, and everyone who was in on it stays in on it.
- **Let Them In.** Tick more characters under **Who is in on it?** and click **Let Them In**. Each one gets a private note from the Host, unless it is a character you play or one who is **Absent**. Characters already in on it show "already knows". There is no way to take knowledge back.

If a character says out loud who they are, or another character guesses, Quilltap does not change anything by itself. Take the disguise off with **Before their very eyes**, or let the right characters in on it.

## What do the other characters see?

A character who is not in on the disguise meets only the disguise, everywhere: in the transcript they read, in the Host's notices, in the chat's summary and title, in the scene state, in story backgrounds and `generate_image` pictures, in memories, and in letters. Nothing tells them a disguise exists. If the wearer's real name comes up, the wearer is treated as someone who is not in the room.

Each message keeps the name it was written under. Lines spoken before the disguise went on keep the wearer's name, and lines spoken while it was worn keep the disguise's name, even after it comes off. The notes a character attaches to messages with `upsert_annotation` work the same way. If you or a character [spins the bottle](rng-tool.md), the result names a disguised character by the disguise.

**The wearer** keeps their own personality, prompts, memories, wardrobe and inventory. Each turn they are told that they are disguised, who they appear to be, who knows, and your notes for the wearer. Their own lines appear to them under the disguise's name.

**A character who is in on it** sees the disguise's name in the room and is told on each turn that the disguise is really the wearer.

**You** see the disguise's name on the wearer's card, with "the character's name, in disguise" underneath and a mask badge on the portrait. Each message bubble shows a small mask; hover over it to see who was under which disguise.

Some things still use the real character: turn order, talkativeness, the connection profile, the wardrobe and Inventory, Pascal's custom tools and conditions, and progressions.

With **Shared Vaults** on, the wearer's vault is hidden from characters who are not in on it. See [Shared Character Vaults](shared-character-vaults.md).

## What happens when my own character wears a disguise?

You can disguise the character you play (some apps call this a persona), like any other seat.

While your character is disguised, `{{user}}` and `{{persona}}` in every other character's prompt become the disguise's name and description. This is the same for every other character, whether or not they are in on it. Characters who know are told separately who the disguise really is.

Anything a character's author wrote about `{{user}}` now reads as being about the disguise. If a character's prompt says "{{char}} is {{user}}'s sister", she will take the disguise for her sibling. To fool a character whose prompt is built around `{{user}}`, rewrite that part of the prompt so it does not depend on `{{user}}`, or let the fiction stand.

Letters you send with **Compose Mail** while your character is disguised are signed by the disguise. In **Signed by**, a disguised seat is listed as the disguise's name followed by your character's name in brackets.

## Can a character arrive already in disguise?

Yes. New Chat, **Add Character** and **Merge In…** each have an **Arrives as** row, just under the Starting Outfit choices.

1. Click the character's row to expand it. The collapsed row shows the current choice: **As themself**, "As" a disguise's name, or "As before:" a disguise's name.
2. Choose **As themself**, a disguise from the list (grouped by shelf, with a preview), or, where offered, **As before**.
3. Tick **The company knows who it is** if everyone should know. It is off by default.

A character who has no disguise within reach, and none to continue, has no row.

The same rules apply as when you put a disguise on during a chat. Two characters cannot arrive in the same disguise, and a character cannot arrive under a name (or alias) that another character in the chat already uses. The row shows a warning when two arriving characters clash. If the disguise cannot be worn (for example, because of a clash with a character already in the chat, or because the disguise's file is gone), or if it cannot be saved, a message says why and the character is not added. With New Chat and **Continue Elsewhere**, the new chat is not created. With **Merge In…**, the other characters are still merged, and a message names the one who was not. You can then try again, choose another disguise, or set **Arrives as** to the character themself.

- **As before** is the default when you continue a chat elsewhere, merge another chat in, or add back a character who was removed while disguised. They return in the disguise they had.
- When you **Continue Elsewhere**, travelling characters keep their disguises and what they knew.
- When you **Merge In…**, nobody in this chat is in on a merged character's disguise unless you tick **The company knows who it is**.
- The disguise's outfit becomes the starting outfit unless you chose one yourself.
- A character who arrives in disguise does not use their scripted **First Message**, because it is written in their own voice and would give them away. They write an opening line instead.

The Host greets the arrival under the disguise's name, and the wearer gets a private note, unless the wearer is the character you play. If the disguised character is the one you play, the Host's opening introduction of your character uses the disguise's name and description, not your character's own.

## Can characters send letters to a disguise?

Yes. A disguise can send and receive letters through the [Post Office](post-office.md).

- **Sending.** A letter written by a disguised character is signed by the disguise. A reply to a letter that was addressed to a disguise is signed by that disguise, even if the wearer writes it in another chat.
- **Receiving.** A character can write to a disguise they have met in a chat they sit in, by the disguise's name. If a real character has the same name, the letter goes to the real character. In **Compose Mail**, disguises worn in the chat are listed under **Disguises worn in this chat**, each marked "(a disguise)".
- **Delivery.** If someone in the sending chat is wearing the disguise, the letter goes straight to the wearer's mailbox. Otherwise it waits. Waiting letters are delivered when someone puts the disguise on, and also when a character who is already wearing it checks their mail.

A letter delivered for a disguise says "addressed to you as" the disguise's name when the wearer reads it. Such a letter is hidden from the document tools and search, so no one can learn whose mailbox receives the disguise's post. The mail tools still read it.

**Letters waiting** in the disguise's editor lists the letters waiting for it. Click a letter to read it, **Discard** to delete one, or **Discard all**. Each asks first, with a **Discard letter** or **Discard all letters** button. A discarded letter cannot be recovered.

## How do memories work with disguises?

The Commonplace Book (a character's long-term memory) records what each character could know.

- **A character who is not in on it** remembers the disguise by its name, as they would remember any stranger. Those memories are never linked to the real character.
- **A character who is in on it** remembers the disguise as the wearer in disguise, and memories about that seat belong to the real character.
- **The wearer** forms their own memories as usual. When they wore a disguise during the conversation, their memory extraction is told which disguise they appeared as.
- **Learning the truth** with **Before their very eyes**, by being let in, or by being present when a character arrives in disguise with **The company knows who it is** ticked, saves one memory for each character who learns it. Earlier memories about the disguise are not changed.

That one memory is saved only for a character who is **Active** or **Silent** when they learn the truth. A character who is **Absent** at that moment, or who joins the chat later when everyone is in on it, is told on each turn who the disguise is, but this memory is not saved for them. A character you play never gets it. When you change a seat to a different disguise, each character who is in on the new one gets a new memory that names it.

Saving this memory needs your embedding provider. If the provider does not answer, Quilltap tries again about a minute later, and once more about two minutes after that. If embedding is not set up (for example, there is no embedding profile, or no API key for it), the memory is skipped and there is no retry. If the last try fails, the memory is not saved and nothing is posted in the chat. While it is waiting to try again, the task is listed on the **Tasks Queue** card as **Unmasking Memories**. See [Managing Tasks](system-tasks-queue.md).

## How do avatars and pictures work with disguises?

When a disguise goes on, the wearer's chat portrait changes at once to the disguise's portrait. If the disguise has no portrait, a mask icon shows instead. When it comes off, the character's own portrait from before the disguise comes back, even if they changed from one disguise to another in between. Earlier messages keep the portrait they had.

If **Auto-generate character avatars** is on for the chat, putting on, changing, refreshing or taking off a disguise also queues a new avatar, drawn from what the room now sees. Like an outfit change, it waits for the chat's next turn, several changes cost one picture, and autonomous rooms draw nothing. This uses your image provider and may cost money. The camera button on a disguised character's card redraws the disguise.

Avatars drawn while a character is disguised are kept out of that character's own avatar rolls in their gallery. They are not added to the disguise's portraits either, and deleting the disguise does not delete them, so earlier messages keep their pictures.

Story backgrounds and `generate_image` draw the disguise. The wearer's depiction guidelines do not apply while they are disguised.

## If something goes wrong

**"... already answers to someone in the room."** The disguise's name or one of its aliases belongs to another character in the chat, including one who has stepped away. Choose another disguise, or rename it. A name that belongs to a character who is *not* in the room is allowed: the preview warns that the room will take the wearer for that person.

**"Someone else in the room is already wearing" the disguise.** Two characters in one chat cannot wear the same disguise. The same disguise can be worn in two different chats.

**"The autonomous room is running."** Changes are refused while an autonomous room is running. Pause the room first.

**"The room is still finishing a turn. Try again in a moment."** You paused or stopped an autonomous room, and a character was in the middle of a turn. Nothing was changed. Wait for the turn to finish, which is usually when the reply appears, then make the change again.

**The dialog says "Not a single disguise within reach."** The character cannot reach any live disguise. Make one on their own shelf, their group's, the chat's project's, or Quilltap General. Archived disguises are not offered.

**A reply fails, or a character cannot be added, because the disguises could not be read.** Quilltap keeps a record of who wears which disguise in each chat. If it cannot read that record, for example because the database is busy, it does not go ahead, because a character's real name could be shown to the others. What to do next depends on what failed:

- **The first reply to your message.** Send the message again. Your words are back in the composer, or, if the message is already in the chat, click **Resend** under it.
- **A later character's reply, in a chat with several characters.** The chat is paused. Choose **Normal**, **Turns** or **Storyteller** with the turn mode control in the Participants drawer, or click **Resume** on the collapsed strip, and the conversation goes on.
- **A new chat that did not finish opening.** Open the chat again, or send your first message. Quilltap finishes the introductions first and repeats none of them.
- **Adding a character.** A character who could not be added is not in the chat, so add them again.

If it keeps failing, see [Database Protection](database-protection.md).

**The disguise is refused as archived or not reachable.** Restore it in the library, or move it to a shelf the character can reach.

**The character shows a mask instead of a face.** The disguise has no portrait yet. Add one in the library, or wait for the new avatar if **Auto-generate character avatars** is on.

**An outfit piece did not go on.** It was not in any wardrobe the wearer can reach. A message lists the pieces that could not be found.

**My edits to the disguise do not show in the chat.** Click **Refresh from the File** in **A Change of Face**.

**A character figured it out in the story.** Quilltap does not detect this. Take the disguise off with **Before their very eyes**, or use **Let Them In**.

**A character who learned the truth has no memory of it.** The memory is saved only for a character who was **Active** or **Silent** at the time. It is also skipped when embedding is not set up, and lost when your embedding provider does not answer on any of the three tries. The section **How do memories work with disguises?** on this page has the details.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/salon")`

## Related Pages

- [Project Disguises](project-disguises.md) — the Disguises card on a project's page
- [Chat Sidebar](chat-participants.md) — participant cards and the mask button
- [Multi-Character Chats](chat-multi-character.md) — running a scene with several characters
- [Chats Overview](chats.md) — New Chat, Continue Elsewhere and Merge In
- [The Post Office](post-office.md) — letters between characters
- [Managing Tasks](system-tasks-queue.md) — the Tasks Queue card, where the memory task is listed
- [The Wardrobe](wardrobe.md) — outfits a disguise can bring with it
- [Shared Character Vaults](shared-character-vaults.md) — reading each other's vaults
- [System Transparency](character-system-transparency.md) — what characters can see of the system
- [Editing Characters](character-editing.md) — the Disguises card in Appearance
