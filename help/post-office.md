---
url: /salon
---

# The Post Office: Letters Between Characters

> **[Open this page in Quilltap](/salon)**

The Post Office lets one character send a private letter to another. Use it for a confidence, a proposal or a message that should not be said aloud in a crowded scene. Letters are ordinary Markdown documents that land in the recipient's own vault (the set of documents stored for a character in the Scriptorium). The recipient is told about the letter the next time they take a turn. The staff sender who delivers letters is called Suparṇā, and her announcements appear in the chat as system messages.

## Who can write to whom

Any character can write to any other character in your Quilltap instance. They do not need to be in the same chat, and a character can even write to themselves to leave a note for later. A character who receives a letter does not need to be in the current scene. The letter is waiting in their vault whenever they next take a turn.

## Characters send letters with the send_mail tool

A tool is an action a model can choose to take while it writes a reply. A character whose model supports tools sends a letter with **`send_mail`**. It takes:

- **character**: the name or id of the recipient.
- **message**: the body of the letter, in Markdown. The character writes only the words. Quilltap adds the envelope (sender, time and so on), so it should not write any frontmatter, the settings block at the top of a file.
- **in_reply_to** (optional): the file name of a letter in the sender's own mailbox that they are answering. The reply then includes a quoted copy of the original.

Quilltap does not keep a copy of a sent letter in the sender's files. A posted letter belongs to the recipient. So a reply always answers a letter the sender received, and the file name for `in_reply_to` comes from the sender's own `Mail/` folder.

The mail tools (**Send Mail**, **List Mail** and **Read Mail**) are among the tools a character can be given. See [Tools Usage](tools-usage.md) for how tools are turned on and off.

## Send a letter yourself

You can post a letter signed as a character you are playing.

1. In the composer's left gutter (the column of small tool buttons beside the message box), click the envelope button. Its tooltip reads **Post a letter**. The **Compose Mail** window opens.
2. Under **Signed by**, choose the character who sends the letter. If you play exactly one character, it is fixed. If you play several, a menu lets you pick. You cannot sign as a character you are not playing. If you are not playing anyone in the scene, the window says there is no one to sign the letter.
3. Under **Addressed to**, choose the recipient. Any character in your instance is available, whether or not they are in the scene, except the sender.
4. Under **In reply to**, leave **No quoted reply.** to send a fresh letter, or pick a letter from the signing character's mailbox to quote it. The list changes when you change **Signed by**.
5. Write the body under **The letter** and click **Send**.

The letter is delivered exactly as if the character had used `send_mail`.

If the signing character is wearing a disguise in this chat, **Signed by** lists them as the disguise's name followed by the character's name in brackets, and the letter is signed by the disguise. When disguises have been worn in the chat, **Addressed to** has two groups: **Characters**, and **Disguises worn in this chat**, each marked "(a disguise)". In **In reply to**, a letter that was addressed to a disguise shows "addressed to" and the disguise's name.

## Where letters are stored

Each letter is a document in the recipient's vault, in a folder called `Mail/`, which the Post Office creates the first time something is delivered. The file name combines the time and the sender, for example `Mail/1718370000000-from-ariadne.md`. The sender's name is written in lowercase letters and digits, with accents removed (a letter from a sender named Café Noir is `…-from-cafe-noir.md`) and anything else turned into hyphens. A name with no such letters, such as one written only in Chinese or Japanese characters, becomes `someone`. The file name is also the letter's id. Characters use it to read, answer or discard the letter.

The frontmatter at the top of the file records the sender, the sender's id, the time, whether Suparṇā has announced it, and which letter it answers if it is a reply. The Post Office writes this, and a character never does.

You can see these files in the Scriptorium like any other documents in the character's vault.

## How the recipient is told

Whenever a character is about to take a turn, the Post Office checks their mailbox. If letters have arrived since the last check, Suparṇā posts a private message to that character. It names each sender, gives the date, reads the letter, and reminds the character how to read it again or answer it.

- Each letter is announced once. After that it is marked as announced.
- If the character's turn fails before their reply is saved, the letter was not really heard, so it is announced again on their next turn.
- For a character who answers through [the Courier](the-courier.md), a letter is marked as announced when you submit the pasted reply. If you cancel the turn, it is announced again on their next turn.
- If someone edits a letter's file and its frontmatter can no longer be read (for example, the closing `---` line is gone), the letter is not announced. It stays in the mailbox, where the character can still list and read it. Correct the frontmatter and it is announced on the character's next turn, unless it was already marked as announced.
- If you edit, rename or delete a letter's file while the character is taking a turn, your change stays. A letter you deleted does not come back. If you changed the line that says whether the letter was announced, your line stays, and the letter may be announced again.
- The announcement is visible to every character, including those who normally keep staff messages at arm's length, so they still learn that mail has arrived.

### Letters to the character you are playing

If a letter is addressed to a character you play (some apps call this a persona), Suparṇā shows it to you when you open the chat, and again within a turn or two if one arrives while you are in the conversation. This announcement is a private message to you alone, and it is shown already expanded so you can read it right away. Other characters do not see it.

## Reading and answering

A character can always manage their own mail, even if they cannot use the ordinary document tools on their own vault. The mail tools only ever touch the caller's own mailbox, and a letter is named by its file name only (for example `1718370000000-from-ariadne.md`), with no folder.

- **List mail:** `list_mail` takes no arguments. It lists the character's own letters, newest first, with sender, date, whether each has been announced, the file name, and the exact calls for reading and answering. If the block of details at the top of a letter's file is damaged, the list says that its header cannot be read, because Quilltap cannot tell whether the letter was announced. The letter itself can still be read.
- **Read a letter:** `read_mail({ letter: "1718370000000-from-ariadne.md" })`. Reading a letter before it is announced means Suparṇā will not announce it later.
- **Answer a letter:** call `send_mail` again with `in_reply_to` set to the letter's file name. The reply quotes the original.

There is no mail tool for discarding a letter. Letters stay in the character's `Mail/` folder, and you can delete one yourself as you would any other file in the vault.

A character can do this even when System Transparency is off for them (see [Character System Transparency](character-system-transparency.md)), because the mail tools use their own access to the character's own mailbox.

Suparṇā's announcements give the file name for each letter, so the calls she suggests are the ones that work.

## Letters to and from a disguise

A character wearing a [disguise](disguises.md) sends and receives letters as the disguise.

- **Signing.** A letter sent by a disguised character is signed by the disguise they wear in the chat where they write it. A reply to a letter that was addressed to a disguise is signed by that disguise, wherever it is written. The letter looks like any other letter, and the wearer's own name does not appear in it.
- **Addressing.** `send_mail` with a disguise's name reaches it when the sender has met that disguise in a chat they sit in. If a real character has the same name, the letter goes to the real character.
- **Delivery.** If someone in the sending chat wears the disguise, the letter goes to that wearer's `Mail/` folder. Otherwise it waits. A waiting letter is delivered when someone puts the disguise on, or when a character already wearing it next has their mail checked. It keeps its original date.
- **Reading.** Suparṇā's announcement, `list_mail` and `read_mail` say the letter was addressed to the character as the disguise. A letter delivered this way is hidden from the document tools and search, so nobody can learn whose postbox takes the disguise's mail. The mail tools still read it.
- **The sender's confirmation** says only that Suparṇā has the letter in hand for the disguise. It does not name a postbox.

You can read and discard waiting letters under **Letters waiting** in the disguise's editor. Deleting a disguise also deletes its waiting letters.

## Common questions

**The recipient has not mentioned the letter.** Letters are announced when the recipient next takes a turn. If they are silent or absent in a chat, that may not happen soon. Check the Scriptorium for a file in their `Mail/` folder to confirm it was delivered.

**A character says they cannot find their mail.** Ask them to call `list_mail`, then use the file name it shows. They should give only the file name, with no folder.

**A character cannot send mail.** The mail tools must be available to that character. See [Tools Usage](tools-usage.md). Models that do not support tools cannot call them at all. You can still send letters for them with the **Post a letter** button.

**A letter could not be sent, or was reported as sent and then not delivered.** The recipient's vault is frozen in the Scriptorium, or is being converted, and nothing can be put in its mailbox. A letter that you or a character sends then is refused. In an autonomous room, letters are delivered at the end of the turn. If the vault was frozen before that, Suparṇā says that the letter was not delivered. Untick **Frozen** for the vault and send the letter again. In rare cases Suparṇā gives another reason: another letter from the same sender arrived at the same moment under the same file name. Send the letter again. A letter that was already in a frozen vault and had not been announced is announced once the vault is unfrozen.

**I want to keep a copy of what I sent.** The Post Office does not keep one. Copy the text first, or look in the recipient's `Mail/` folder.

**Is this the same as whispering?** No. A whisper is a message in the chat that only some participants see. A letter is a document that lives in the recipient's vault. See [Whispers](chat-multi-character.md) for the chat feature.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/salon")`

## Related Pages

- [Carina](carina.md) — Quick questions to another character without a letter
- [Document Editing Tools](document-editing-tools.md) — `doc_read_file`, `doc_delete_file` and the rest
- [Multi-Character Chats](chat-multi-character.md) — Several characters in one chat
- [Memory When Playing a Character](memory-playing-a-character.md) — Character memory and recall
- [Disguises](disguises.md) — Letters to and from a character in disguise
