---
title: Wardrobe Images
url: /settings?section=wardrobe-images
tags: [wardrobe, images, image generation, settings, concierge]
---

# Wardrobe Images

> **[Open this page in Quilltap](/settings?section=wardrobe-images)**

Every garment and outfit in the Wardrobe can have a picture (see [The Wardrobe](wardrobe.md)). The **Wardrobe Images** card controls which image model draws those pictures, and whether characters can order pictures themselves. To find it, open the **Settings** page, choose the **Images** group, and look for the **Wardrobe Images** card. You need at least one image profile first. An image profile is a saved connection to an image-generation model (see [Image Generation Profiles](image-generation-profiles.md)).

## The two settings

The card has two controls:

- **Portraits from the Wardrobe Tools** (a checkbox, off by default). Whether characters may order pictures when they create or change garments.
- **Wardrobe Artist** (a dropdown). Which image profile draws garment pictures.

## Wardrobe Artist

The **Wardrobe Artist** dropdown chooses the image profile that draws garments when you click **Generate** in an item's editor or **Generate image** on an item's **⋮** menu, and for pictures that characters order (below).

- **The default image profile.** This is the first choice, and the initial setting. It means the profile you have marked as your default image profile does the drawing. The dropdown shows its name.
- **Any other profile.** The profile you pick becomes the wardrobe artist. A profile with "(uncensored)" after its name is one that has **Uncensored-compatible** ticked in its settings.

If you have no image profiles, the card tells you to create one under Image Profiles before any garment can have a picture.

This setting is separate from the image profile used for [story backgrounds](story-backgrounds.md). A profile that is good for wide landscapes is not necessarily good for drawing a waistcoat.

You can override the artist for a single picture without changing this setting. In an item's editor, click the small arrow next to **Generate** (its tooltip reads "Choose another image profile, just this once"), pick a profile under **Image model**, and click **Generate with this**. The profile set here is marked "designated" in that list.

## Making or adding a picture yourself

Open an item's editor (from the item's **⋮** menu, choose **Edit**) and find the **Picture** section.

1. Click **Generate** to draw a picture with the Wardrobe Artist. This calls a paid image model. A spinner shows while it works.
2. Or click **Upload** to use your own picture. It must be a JPEG, PNG, WebP or GIF file of 10 MB or less.
3. Earlier pictures appear under **History**. Click one to view it full size. Hover over it (or tab to it) to show **Make current** and **Delete**. Deleting asks first, because a deleted picture cannot be restored.

Garments belong to no one in particular, so a generated picture is a catalogue shot: the item on a dress form or laid flat. The caption under the picture says which profile drew it.

## When an image provider refuses

Some image providers refuse to draw certain garments, such as lingerie or revealing outfits. If that happens, [the Concierge](the-concierge.md) can retry the picture on its uncensored image profile. This works only if the Concierge is on duty and an uncensored image profile is set under **Moderation** in Settings (**The Uncensored Desk**). When it happens, the item's editor tells you the picture was drawn at the uncensored desk. If nobody will take the job, the editor says so and you can try another profile.

For this reason, it helps to pick a Wardrobe Artist whose provider is less likely to refuse.

## Portraits from the Wardrobe Tools

Characters that are allowed to create and edit their own garments (`wardrobe_create` and `wardrobe_update`, see [The Wardrobe](wardrobe.md)) can also ask for a picture of the result. Whether a picture is actually drawn is up to you. This checkbox is off by default, because every picture is a paid request to an image model and nobody clicked for it.

With the checkbox **on**:

- A garment made with `wardrobe_create` is drawn automatically, unless the character explicitly declines.
- A change made with `wardrobe_update` that affects how the item looks (its title, its Portrait Cue, the slots it covers, or an outfit's components) redraws it. Changing only the description or the appropriateness note does not redraw it, though the character can ask for a new picture directly.
- The picture is made as a background job, so the scene does not wait. The character is told it is under way and carries on. When the picture is ready, it shows up on the item. The Concierge's rules for the chat apply to it in the usual way.

With the checkbox **off**, nothing is drawn. A character that asks is told that the operator has not allowed it, and no money is spent. Pictures you request yourself from an item's editor are not affected by this checkbox.

## How characters see the pictures

`wardrobe_list` and `wardrobe_read` show an **image file id** next to any item that has a picture. A character can give that id to `describe_image` to learn what the picture shows. This is usually immediate, because the prompt that drew it is on file. A character can also give the id to `keep_image` to file it in their own album, from which `show_image` can show it to the room.

## If something goes wrong

**Generate is greyed out.** You have no image profiles. Create one in [Image Generation Profiles](image-generation-profiles.md).

**A picture was not drawn after a character made a garment.** Check that **Portraits from the Wardrobe Tools** is ticked, and that the character has permission to create outfits. Also check that an image profile exists. The character's tool result says why nothing was drawn.

**The picture was refused.** The editor shows which provider refused. Choose a different profile for this one picture, or set a different **Wardrobe Artist**. If the Concierge has an uncensored image profile and is on duty, it will try that one automatically.

**I was charged for pictures I did not ask for.** Characters can only order pictures when **Portraits from the Wardrobe Tools** is on. Turn it off to stop that. Each picture is billed by the image provider.

**No picture is drawn, and the error says that a record is damaged.** The saved Wardrobe Images settings may be damaged. The server log then names the setting `wardrobeImageSettings`. Quilltap does not fall back to the default image profile, because that may be at a provider you did not choose. Open the **Wardrobe Images** card, change either setting to save both, and check the other. Until then you can still draw a picture by picking an image profile for it. If the setting named is `conciergeSettings`, see [The Concierge](the-concierge.md).

**The wrong artist drew a picture.** The setting is **The default image profile** unless you pick one. If the default profile changed, the artist changed with it. Pick a specific profile to stop that.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?section=wardrobe-images")`

## Related Pages

- [The Wardrobe](wardrobe.md) — items, outfits and their pictures
- [Image Generation Profiles](image-generation-profiles.md) — setting up the image models
- [The Concierge](the-concierge.md) — the uncensored desk
- [Story Backgrounds](story-backgrounds.md) — the separate image profile for backgrounds
