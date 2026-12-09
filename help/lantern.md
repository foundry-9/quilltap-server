---
url: /salon/:id
---

# The Lantern: Announcing Images to Characters

> **[Open this page in Quilltap](/salon)**

The Lantern is Quilltap's image system. During a chat it can produce three kinds of pictures: a story background behind the chat, a new avatar for a character whose outfit changed, and any picture a character makes with the `generate_image` tool (a tool is an action a model can ask Quilltap to perform).

By default these pictures appear on screen but the characters are not told about them. A character cannot mention a new background or react to a new avatar. The **Announce Lantern Images to Characters** setting changes that, so characters can see and discuss what was made.

## What an announcement is

When the setting is on, each successful picture adds a system message to the chat with the picture attached as a thumbnail. The message is posted by the Lantern (for backgrounds and character-requested pictures) or by Aurora (for avatars). It is part of the conversation, so every character can read it on their next turn.

The text depends on the kind of picture:

- **A new background** says that the Lantern has projected a new backdrop and includes the description the image was made from.
- **A new avatar** says that Aurora has commissioned a new portrait for the named character.
- **A character-requested picture** says that the Lantern produced a picture at that character's request.

Each message also names the picture's file ID (a UUID). A character can use that ID with tools such as `describe_image` and `keep_image`; see [Photo Album Tools](keep-image-tools.md).

What each character gets depends on their model:

- A model that can read images (a vision-capable model) receives the picture itself on its next turn.
- Other models receive the text, including the description the picture was made from, and can still talk about it.

You can click the thumbnail in the chat to open it full screen.

## Where to set it

There are three levels. The most specific one that has a value wins.

1. **This chat.** In the chat, open the chat sidebar, open the **Chat** drawer, and use the **Announce Generated Images** list. Choices: **Inherit**, **Announce to characters**, **Keep silent**. The **Inherit** choice shows what the chat would get and where it comes from: **Inherit (on, from project Harbour Lights)** when the project announces, **Inherit (off, default)** when nothing is set.
2. **The project.** Open the project (open **Library** and choose **Projects**), open its **Image Generation** card, and use **Announce Lantern Images to Characters**. Choices: **Not set (off)**, **Announce to characters**, **Keep silent**.
3. **Quilltap as a whole.** There is no global switch. If neither the chat nor the project says anything, the answer is silent.

A chat's own choice always beats the project's. A chat with no project, set to **Inherit**, is silent.

## When to turn it on

Turn it on when you want characters to react to pictures. For example:

- A character changes clothes and the new avatar appears, and you want others in the room to notice.
- A new background shows a setting the narrator should describe.
- One character makes an image for another to look at.

Leave it off when the pictures are only for you. Announcements add messages to the chat, and a vision-capable model that receives the image uses more tokens (the units models read and are billed in) on its next turn.

## Refusal notes are separate

If an image provider refuses to paint a story background, the Lantern posts a note in the chat saying so, whether or not announcements are on. That note is for you, not for the characters. It has a **Try uncensored** button unless the chat is **Locked**. See [Story Backgrounds](story-backgrounds.md) and [The Concierge](the-concierge.md).

## If something goes wrong

**No announcement appeared.**
- Check the chat's **Announce Generated Images** setting. If it is set to **Inherit**, the label says what it inherits. **Inherit (off, default)** means neither the chat nor its project announces; set the chat to **Announce to characters**, or set the project's option.
- Announcements appear only after a picture is made successfully.
- The setting affects pictures made after you change it, not earlier ones.

**A character does not seem to see the picture.**
The character's model may not read images. It still receives the text of the announcement. A character can call `describe_image` with the picture's ID to get a written description.

**The chat fills with announcements.**
Set the chat to **Keep silent**. Frequent avatar and background changes each add a message.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/salon/:id")`

## Related Pages

- [Story Backgrounds](story-backgrounds.md) — the backgrounds the Lantern paints
- [Photo Album Tools](keep-image-tools.md) — how characters describe, keep, and re-show pictures
- [Default Aesthetics](image-aesthetics.md) — one art style for every picture
- [Projects](projects.md) — project settings, including the Image Generation card
