---
url: /settings?section=story-backgrounds
---

# Story Backgrounds

> **[Open this page in Quilltap](/settings?section=story-backgrounds)**

Story Backgrounds gives each chat a picture behind its messages: a wide scene that shows where the story is and who is in it. Quilltap writes a description of the scene, sends it to an image model, and displays the result faded behind the conversation. The feature is part of the Lantern, Quilltap's image system.

Story Backgrounds is off by default. Each picture costs one call to an image model (which your provider may charge for) plus a few cheap text calls to write the description.

## Turning it on

1. Open **Settings** and choose the **Images** group.
2. Open the **Story Backgrounds** card.
3. Tick **Enable Story Backgrounds**.
4. Optionally, choose an **Image Generation Profile** from the list. The default entry is **Use default profile**.

You need at least one image generation profile with a working API key (the secret code that lets Quilltap use your account with an image provider). See [Image Generation Profiles](image-generation-profiles.md). You also need a Cheap LLM configured (a small, inexpensive text model that Quilltap uses for background chores); see [Chat Settings: AI Services](chat-settings-ai-services.md).

Turning the setting off stops new backgrounds. Backgrounds already made stay in place.

## When a background is made

Quilltap makes a new background when a chat's title changes by itself. This happens in three situations:

- The automatic title writer revises the title during the chat.
- The chat summary is updated and the title is revised with it.
- You open the rename dialog for a chat and tick **Use automatic naming**.

A title you typed yourself does not trigger a background, and a chat you renamed by hand keeps its name until you tick **Use automatic naming**. A title that comes back unchanged triggers nothing, so the same scene is never painted twice.

To make a background on demand, open the chat's sidebar, open the **Chat** drawer, and press **Regenerate Background**. The button appears only while Story Backgrounds is enabled. If a background job for the chat is already running, pressing it again does not start a second one.

Story Backgrounds does not run for the Help chat, the Brahma Console, Calliope chats, or autonomous rooms (chats where characters talk among themselves). In those chats you can still ask a character to draw something with the `generate_image` tool.

## How the picture is made

1. **Scene.** Quilltap needs to know what is happening. If the Scene State Tracker has updated the chat within the last 5 messages, Quilltap uses its notes. Otherwise it reads the recent messages and asks the Cheap LLM to describe the scene. See [Scene State Tracker](scene-state-tracker.md).
2. **Cast.** Characters who are present are painted into the scene. A participant marked **Silent** is present and is painted. A participant marked **Absent**, or removed from the chat, is not. If nobody is present, no background is made.
3. **Appearance.** Each character's physical description and current outfit are folded into the scene description.
4. **Things from the Atlas.** If the scene, the recent conversation, or the scenario names something stored in [the Atlas](atlas.md), such as a vehicle or a house, Quilltap gives the image writer that thing's description. It is drawn only if it belongs in the scene.
5. **House style.** The Default Aesthetics for scenes and for people are added. See [Default Aesthetics](image-aesthetics.md).
6. **Image.** The prompt goes to the image profile. When it finishes, the picture is saved and shown behind the chat.

Backgrounds are made by a background job, so they do not slow the chat down. You can watch the job in the Tasks Queue; see [Tasks Queue](system-tasks-queue.md).

## Which image profile is used

Quilltap picks the first of these that exists and has an API key:

1. The chat's own **Image Provider** (in the **Chat** drawer of the chat sidebar).
2. The **Default Image Profile** of the chat's project, if the chat is in a project.
3. The **Image Generation Profile** chosen on the Story Backgrounds card.
4. Your default image profile.

The choice is made each time a background is painted, so a change to the project's profile or to the card reaches existing chats right away. Characters do not take part in this choice.

If you want a project chat to use the card's profile instead of the project's, choose that profile in the chat's own **Image Provider**, or clear the project's **Default Image Profile**.

## Getting good results

- **Describe your characters.** The more specific a character's physical description, the better the figures match. Include build, hair, eyes, and usual clothing.
- **Use descriptive titles.** The title is part of the scene. "Midnight talk in the garden" gives the image model more to work with than "Chat 5".
- **Pick a scene-friendly model.** Models tuned for landscapes and environments usually do better here than models tuned for portraits.
- **Expect small figures.** A background is a wide, calm scene. Characters appear as figures toward the edges, not as portraits.

## Intimate and mature scenes

Many image providers refuse to draw nudity or sexual content. Quilltap handles it according to the chat's **Moderated**, **Unmoderated**, and **Locked** settings (the Concierge's postures; see [The Concierge](the-concierge.md)) like this:

- **Moderated chat, ordinary image provider.** The scene is drawn honestly, but a character the story has left unclothed is shown with something in front of them: a sheet, a bedpost, a turned shoulder, steam, a shadow. Each such character is handled this way. Quilltap does not put them back in clothes or change what happened. If a character's appearance text is too frank, the Concierge trims the wording before it reaches the prompt writer.
- **Unmoderated chat, or a chat whose own image profile is uncensored.** The scene is described plainly with no concealment. If the chat is Unmoderated, the Concierge is on duty, and an uncensored image profile is named in Settings, the picture is sent straight to that profile. To name one, open **Settings**, choose the **Moderation** group, and open **The Uncensored Desk**. The picture is still a wide background, not a close-up. With no desk profile, your ordinary image profile receives the plain description, and a refusal is handled as described next.
- **If a provider refuses a concealed prompt.** In a chat that is not **Locked**, with the Concierge on duty, Quilltap retries on an uncensored image profile: the one named on the desk, or any profile marked **Uncensored-compatible**. The prompt is not simply resent. It is written again from scratch without the concealment guidance, from the character descriptions as they were before the Concierge trimmed them, and tuned for the uncensored profile's provider. The desk's image-prompt crafter writes it, or your Cheap LLM if none is named. If that model returns nothing, Quilltap tries once more with the desk's text profile, or any uncensored-compatible connection profile. If nobody produces a new prompt, the original concealed prompt is sent. A prompt that was already plain (an Unmoderated chat, an uncensored profile, **Try uncensored**) is resent as it is. The re-crafted prompt changes only that one picture. The chat's Moderated or Unmoderated setting does not change. A note in the chat shows which providers were tried, and the picture records the prompt the answering provider was sent.
- **If nothing can paint it.** The Lantern posts a note in the chat, and the previous background stays. Press **Try uncensored** on that note to paint the scene on the uncensored profile. The button is not offered in a **Locked** chat. A refusal is not recorded as a failed job.

The re-crafting costs one or two extra Cheap LLM or desk-model calls, and only when a refusal happens.

## Project backgrounds

A project can show a background of its own. On the project's page, open the **Image Generation** card and look at **Story Backgrounds**:

- **Use theme background (no image)** is the default. The page shows your theme's own backdrop.
- **Latest chat background** shows the newest background made for any chat in the project. At least one chat in the project must already have one.

If [Dynamic Backgrounds](dynamic-backgrounds.md) is on and the project has at least three story backgrounds, a rotating collage replaces the project's own setting. When a project and a conversation are open side by side in the workspace, the conversation's background fills the screen.

## If something goes wrong

**No background appears.**
- Check that **Enable Story Backgrounds** is ticked.
- Check that a character is present in the chat. Absent and removed characters do not count.
- The title has to change. Press **Regenerate Background** in the **Chat** drawer to force one.
- Check that your image profile has a valid API key and enough credit with the provider.
- Look at the Tasks Queue for failed **Story Background** jobs and read the error.
- On a project page, check the background mode. **Use theme background (no image)** never shows a generated picture.

**The background does not match the story.**
The picture is drawn from the recent messages (or the scene notes) and the current title. Press **Regenerate Background** after the story has moved on. Better character descriptions and a more descriptive title also help.

**The background looks faded.**
This is deliberate. The picture is shown at reduced strength so the text stays readable.

**The provider refused the scene.**
See the section on mature scenes above, and [The Concierge](the-concierge.md).

**I renamed the chat and no new background was made.**
Titles you type by hand do not trigger backgrounds. Use **Regenerate Background**.

## In-Chat Settings Access

Characters with help tools enabled can read your story backgrounds configuration during a conversation using the `help_settings` tool with `category: "images"`. This returns your image generation profiles and story background settings.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?section=story-backgrounds")`

## Related Pages

- [Dynamic Backgrounds](dynamic-backgrounds.md) — a rotating collage of your backgrounds behind the home, project, and character pages
- [Default Aesthetics](image-aesthetics.md) — one art style for all generated images
- [The Lantern](lantern.md) — letting characters know about generated pictures
- [Scene State Tracker](scene-state-tracker.md) — the scene notes a background is drawn from
- [The Atlas](atlas.md) — named things a background is told how to draw
- [Image Generation Profiles](image-generation-profiles.md) — setting up the image model
- [The Concierge](the-concierge.md) — what happens when a provider refuses
- [Projects](projects.md) — project settings
