---
url: /generate-image
---

# Generate Image

> **[Open this page in Quilltap](/generate-image)**

The image generator makes pictures from a description you write. It sends your description (the prompt) to an image service through one of your image generation profiles, and shows you what comes back. You can use it on its own, from the **Generate Image** button on the home page, or inside a chat, from the **Generate image** button in the composer. Inside a chat it knows who is in the scene, and you choose which pictures to attach to your next message.

You need at least one image generation profile before you can make pictures. See [Image Generation Profiles](image-generation-profiles.md).

## Making a picture

1. Open the generator: click **Generate Image** on the home page, or **Generate image** in a chat's composer.
2. Choose a profile in **Image Profile**. Your default profile is chosen for you.
3. Check **Options for this picture** and change anything you want for this picture (see the next section).
4. Write the prompt in **Image Prompt**.
5. Choose how many pictures to make in **Images** (one to four).
6. Click **Generate Image**.

Each picture is a request to the image service, which usually charges for it. Most pictures take between a few seconds and a minute. Quilltap waits up to five minutes before it gives up.

The generator stays open when the pictures arrive. Change the profile, the options or the prompt and click **Generate Again** as many times as you like. Every try stays in the **Attempts** list below the form, newest first, until you close the generator.

In a chat, if you have typed a prompt or ticked any pictures, pressing Escape or the X in the corner asks before discarding them. The **Close** button at the bottom closes the generator right away. Pictures you already generated are saved either way, but only the ones you attach are added to the chat.

## Options for this picture

**Options for this picture** shows every setting the selected profile's image service accepts for its model, filled in with the values the profile was saved with. Which settings appear depends on the service and model: size, aspect ratio, quality, style, negative prompt (things to leave out of the picture), output format, background and so on. A service that accepts no settings shows "This provider offers no options beyond the prompt."

A change here applies only to pictures you generate from this window. The profile itself keeps its saved values. The heading counts how many settings you have changed. **Restore the profile's settings** puts them all back. Choosing a different profile starts again from that profile's own values.

The size or aspect ratio you see is the one the picture is made at. LoRA adapters are not shown here. The profile's adapters are used when its model accepts them, up to that model's limit; otherwise the picture is made without them. To see which ones are used, or to change them, edit the profile. See **LoRA adapters** in [Image Generation Profiles](image-generation-profiles.md).

## Placeholders for characters

You can write a character into the prompt with a placeholder: the character's name in double braces, such as `{{Ariadne}}`. Quilltap replaces it with that character's appearance before the picture is made.

- **Other Characters...** opens a search of all your characters and inserts the one you pick.
- Inside a chat, **Quick Insert** also lists the chat's characters. The first button names the character you play and inserts `{{me}}`. Characters removed from the chat, or away from it, are not listed.
- On the home page there is no chat, so `{{me}}`, `{{I}}` and `{{char}}` stand for no one. Name the character instead.

For the full rules on which character `{{me}}` means, see the **Placeholders in the chat's image dialog** section of [Image Generation Profiles](image-generation-profiles.md).

## Use the scene

Inside a chat, the **Use the scene** box builds the picture from the chat as it stands, the way a story background is built. Quilltap reads who is present, what each of them is wearing now and where they are, and a cheap model (the inexpensive model Quilltap uses for background tasks) writes the image prompt. Your prompt becomes the instructions that model must follow: what the picture shows, the viewpoint, the framing, the time of day.

For example, "The two of them at the window, seen from outside, at dusk" comes back with the right people, in their current clothes, in the room the story is set in, without you typing any of that.

- A placeholder such as `{{Ariadne}}` still pins that character: they appear in the picture, even if they are not in the chat.
- The result is an ordinary picture you can attach. It does not change the chat's story background.
- The same moderation rules as story backgrounds apply. In a moderated chat, the prompt may describe intimate moments with careful framing rather than outright. See [The Concierge](the-concierge.md).
- After the picture is made, the attempt shows **The prompt crafted from the scene**, which is the prompt that was sent.

This option needs a working connection profile for the cheap model. If none is available, the attempt fails with "No prompt could be crafted for the picture."

## The Attempts list

Every click of **Generate Image** or **Generate Again** adds an entry to **Attempts**. Each entry shows:

- the profile, the image service and the model, and the time you started it
- any settings you changed for it, and the prompt you wrote
- while it runs, what it is doing and for how long: **Checking the profile**, **Reading the scene**, **Expanding placeholders**, **Crafting the prompt**, **Waiting on the provider** or **Saving the pictures**
- when it succeeds, the pictures, how long it took, and **The prompt as sent** when Quilltap rewrote your prompt (for example to expand a placeholder)
- when some of the pictures could not be kept, how many were lost
- when it fails, the step it failed at, what went wrong in plain words, the service's own message, and how long it ran

If the Concierge sent the picture to a different profile after the first one refused it, the entry says which profile painted it. Click a picture to see it full size. The download button in a picture's corner saves it to your computer.

## Keeping pictures in a chat

Inside a chat, each picture has a **Keep** box. Tick the ones you want and click **Attach Chosen**. Quilltap then:

- files the chosen pictures with the chat, so they appear under **Generated** in the chat's gallery
- adds an entry to the chat showing the pictures and the prompt they were made from
- attaches them to your next message, so the characters see them when you send it

Pictures you do not tick are not attached and not filed with the chat, but they are not deleted. Every picture is saved as soon as it is made, in the same place as pictures from the home page generator. Closing the generator attaches nothing; the pictures made so far stay saved.

## If something goes wrong

The failed attempt in **Attempts** says what happened. Common cases:

- **Fewer pictures than you asked for.** When you ask for several, one can come back empty from the image service, or fail to save. Quilltap keeps the others and tells you how many were lost. The service may still charge for the lost ones. Run it again if you want more. The **Generate with AI** window for avatars and galleries does the same. With some services, one unusable picture still makes the whole request fail, or is left out without being counted.
- **The provider answered with no pictures.** The service replied, but every picture was empty or there were none. Try again, or try another profile.
- **The provider did not answer in time.** The service or your network was too slow. Try again, or try another profile.
- **The provider could not be reached.** The connection failed before the service answered, usually a network problem.
- **The provider declined the picture on moderation grounds.** The service refused the content. The Concierge keeps his own record of the refusal. See [The Concierge](the-concierge.md).
- **The provider rejected the request.** Often a setting the model does not accept. Click **Restore the profile's settings** and try again.
- **The provider refused the API key.** Check the key in the provider's settings.
- **The image profile has no usable API key.** Add a key to the profile.

**Generate Image** stays greyed out until a profile is chosen and the prompt is not empty, and while an attempt is running.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/generate-image")`

## Related Pages

- [Image Generation Profiles](image-generation-profiles.md) — set up the image services and models the generator uses
- [Chat Gallery](chat-gallery.md) — every picture in a chat, including the ones you kept
- [The Concierge](the-concierge.md) — what happens when an image service refuses a picture
- [Homepage](homepage.md) — the **Generate Image** button
