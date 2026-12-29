---
url: /salon
---

# Deus Ex Machina: Declaring a Fact

> **[Open this page in Quilltap](/salon)**

Sometimes you want to settle something in your story and not have anyone argue or doubt it: the bridge collapsed overnight, the letter was a forgery, it has rained for three days. Deus Ex Machina (the name comes from the stage device that lowered a god onto the stage to resolve the plot) posts a line as an **established fact**. Every character treats it as true, known to everyone, and not needing proof.

This is different from the other ways to add information to a chat. A normal message is something someone said. An announcement from the Host is something that was said aloud (see [Insert Announcement](insert-announcement.md)). An Inform tells one character something privately (see [Inform](inform.md)). An established fact is true in the story, and everyone knows it.

There are two ways to post one: as a line in your own voice, or as a fact from nobody, shown as a band across the chat.

## Post a fact in your own voice

The line goes out under the character you play (some apps call this a persona), with your name and avatar, worded exactly as you typed it. It is marked as an established fact. Use any of these three ways:

### Use the portrait button

Next to the composer, your "speaking as" portrait has a small button in its bottom-left corner. Hover over it to see "Deus Ex Machina". Click it to arm the composer, and click it again to cancel. The button stays usable even while a reply is arriving. When the chat is narrower than 640 pixels (on a phone, or in a narrow pane of a split workspace), the portrait moves behind the composer's **Tools** button: tap **Tools**, then the small button on the portrait.

### Use the `/deus` command

1. Type `/deus` in the composer and choose **Deus Ex Machina** from the menu.
2. The composer is now armed. A chip above it reads "Deus Ex Machina: this line will be established as fact", the editor is tinted, and the Send button reads "Send as established fact".
3. Write your line and send it. The composer disarms itself after sending. If the line cannot be sent, it comes back to the composer still armed.

To cancel without sending, choose `/deus` again, click the portrait button again, or click the **×** on the chip. Changing chats or reloading the page also disarms it.

### Use the keyboard shortcut

Press **Cmd + Shift + Enter** (**Ctrl + Shift + Enter** on Windows and Linux) to send just that one line as a fact, with no arming. It works in both chat mode and composition mode. If the line cannot be sent yet because someone is still speaking, or the send fails, the line stays in the composer and the composer is armed, so it is still a fact when you send it again.

### Rules for your own line

- A fact needs words. If the composer holds only an attachment, it cannot be armed, and sending with nothing written is refused with a message.
- If you are speaking as another character with "In Their Own Words" turned on, an established fact skips that step. Your words are used as written.
- **Resend** (see [Message Actions](chat-message-actions.md)) puts the line back in the composer with Deus Ex Machina armed. Disarm it if you want to send an ordinary line instead.
- In the transcript, the message has a ribbon that reads "Deus Ex Machina — established as fact", so you can find it later.

## Post a fact from nobody

Use this when the fact belongs to no speaker.

1. In the composer's left gutter, click the megaphone (**Insert announcement**).
2. In the dialog, open the **Deus Ex Machina** tab (the last of the tabs).
3. Write the fact in the **Fact** box. The speaker pickers, the rewrite option and the **Who hears it** list are hidden here.
4. Click **Establish**.

The fact appears in the chat as a full-width band labeled **Deus Ex Machina**. It is open by default.

## What the characters see

The name "Deus Ex Machina" is a label for you in the Salon. No character, summary, memory process, title writer or exported chat bundle sees it. What characters read is plain: "established fact: true in this story, known to everyone, needing no verification."

- **Your own line** reaches them as your line, with that note in front and your name on it.
- **A fact from nobody** depends on the chat. If every character has System Transparency turned on (see [System Transparency](character-system-transparency.md)), the Host delivers it ("The Host makes it known, as established fact…"). If even one character has transparency off, everyone in the chat reads the fact with no speaker named, so the whole room sees the same thing.

## Who knows the fact

- **Everyone, in public.** A fact cannot be whispered. For private knowledge, use [Inform](inform.md). The server refuses a fact that has a limited audience.
- **Absent and silent characters** know it.
- **A character who joins later** knows it, even if they were not given the earlier chat history. Facts are always passed on to a joining character.

## The reminder on the next turn

A fact stated several messages ago can still lose out to a memory a character recalls in the same turn. To prevent that, each character gets a short reminder at the end of its next prompt, starting "Established since you last spoke…". It lists every fact posted since that character last spoke (your own lines are prefixed with your name) and says they outrank any older memory or record that disagrees.

The reminder appears once. On the character's following turn it is gone, although the facts remain in the chat. Regenerating or swiping a reply uses the same reminder as the original reply. A very long list is trimmed from the oldest end; the trimmed facts are still in the history. Inline `@Name:` queries (see [Carina](carina.md)) do not get the reminder.

## Memories

Facts are remembered as facts. The chat summary carries them forward as settled truth, not as anyone's claim, and the memory process is told the same.

- **A fact from nobody** is saved word for word into the Commonplace Book (a character's long-term memory) of every LLM-controlled character in the chat who has not been removed, including absent and silent characters. It is saved as a memory you wrote by hand, so it is never merged into a memory the system extracted, and deleting a chat's extracted memories leaves it alone. If your embedding provider is down or does not answer at that moment, the characters whose memory could be saved keep it, and the task is tried again for the others, up to three times in all, over about three minutes. See [Tasks Queue](system-tasks-queue.md).
- **Your own line** is remembered by the characters present through the ordinary memory process, which treats it as established fact.

Editing or deleting a fact later changes the transcript but does not undo a memory that was already made. If a fact changes, correct the old memory yourself (see [Memory Maintenance](memory-maintenance.md)).

## If something goes wrong

**The shortcut does nothing.** The composer is empty. A fact needs written text.

**A character still contradicts the fact.** The model may be ignoring it. Check that the fact is in the chat, and post it again in clearer words. The next-turn reminder helps most when the character has not yet spoken since the fact was posted.

**I posted the fact in the wrong chat or got it wrong.** Edit or delete the message. Remember that memories already made from it stay, so fix those in the Commonplace Book.

**I want only one character to know.** Use [Inform](inform.md). A fact is always public.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/salon")`

## Related Pages

- [Insert Announcement](insert-announcement.md) — Host, staff and custom announcements
- [Inform](inform.md) — telling one character something privately
- [Memory Maintenance](memory-maintenance.md) — fixing the Commonplace Book
- [Chat System Transparency](character-system-transparency.md) — whether a character perceives staff by name
