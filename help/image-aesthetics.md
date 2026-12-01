---
url: /settings?section=default-aesthetics
---

# Default Aesthetics

> **[Open this page in Quilltap](/settings?section=default-aesthetics)**

Default Aesthetics lets you write a few lines of art direction once, such as "1920s art-deco illustration", "anime", or "swords-and-sorcery oil painting", and have Quilltap add them to the instructions for every picture it generates. Without them, each image is styled by whatever the scene suggests, so an avatar, a story background, and a picture made by a character can look as if they came from different artists.

## The two fields

There are two instructions, because the look of a place and the look of a person often need different guidance. They are resolved separately, so you can draw people in one style and scenes in another.

- **Default Image Aesthetic** controls the scene itself: medium, era, palette, and quality of light. It applies to story backgrounds, to pictures a character makes with the `generate_image` tool, and to pictures of items in the Atlas and Inventory.
- **Default Character Aesthetic** controls how people and their clothing are drawn. It applies to character avatars, to the figures inside story backgrounds and `generate_image` pictures, and to pictures of wardrobe items.

Each field accepts Markdown text. Quilltap uses roughly the first 4,000 characters of each, so keep them short and concrete.

Name the medium. For story backgrounds and `generate_image` pictures, a model writes the final image prompt, and it words the prompt to suit the medium you name. For a painted or drawn medium ("watercolor", "ink illustration") it describes brushwork, line and palette. For a photographic one ("35mm film photograph") it describes the lens, depth of field and grain. If you name no medium, it adds none and describes only the light, the materials and the composition.

## Setting them

1. Open **Settings** and choose the **Images** group.
2. Open the **Default Aesthetics** card.
3. Write in **Default Image Aesthetic**, **Default Character Aesthetic**, or both.
4. Press **Save** under each field you changed. The word **Saved** appears when it worked.

To remove an instruction, clear the field and save. Changes apply to pictures made afterward, not to pictures that already exist.

Each field is stored as a file in your **Quilltap General** document store: `lantern-aesthetics.md` for the scene and `aurora-aesthetics.md` for people, both in the top-level folder. You can create or edit those files in [the Scriptorium](scriptorium.md) instead, and they work the same way. Quilltap General is the document store that exists in every Quilltap instance and is shared by all chats.

## Per-project overrides

A project can have its own style. Open the project (open **Library** and choose **Projects**), open the **Image Generation** card, and look under **Default Aesthetics**. The two fields are the same.

- A project field overrides the global one for that project's chats.
- Each field is independent. A project can set its own character aesthetic and still use the global scene aesthetic.
- An empty project field uses the global instruction.

Project overrides are stored as files with the same names in the project's own document store.

## A character's own terms: depiction guidelines

Some characters have firm rules about how they should be shown, such as "always shown with their scar" or "never shown without a hat". Put those rules in the character's own depiction guidelines.

1. Open the character in Aurora.
2. Find the **Depiction guidelines** card in the **Appearance** section. The field inside it is labeled **Depiction Guidelines (the Ariel Clause)**.
3. Write the rules. They save as you type and when you click away.

Behind the scenes this is a file named `depiction-guidelines.md` in the character's vault (the character's own document store). You can also place the file there directly.

How they are used:

- They apply when the character appears in a **story background** or in a picture made with `generate_image`. They are passed to the image prompt writer as a mandatory instruction attributed to that character.
- They do **not** apply to avatars.
- They add to the general aesthetic and do not replace it. Where the two disagree, the character's rules win.
- If several characters with guidelines appear in one picture, each one's guidelines are included.
- Quilltap uses roughly the first 2,000 characters of each character's guidelines.
- Only the character's own vault is read. Project and global settings do not supply guidelines.
- The character needs a document vault. New characters get one automatically. If the card says the character has no vault, save any detail on the character once and return.

## If something goes wrong

**My style does not show up in pictures.**
- Image models vary in how closely they follow style instructions. Make the instruction specific ("flat-colour 1920s travel-poster illustration, muted greens and golds") rather than abstract.
- Pictures already made are not redrawn.
- A project override may be hiding the global text. Check the project's **Default Aesthetics**.
- Avatars use only the character aesthetic. A style written only in **Default Image Aesthetic** will not affect them.

**The character's depiction guidelines are ignored in an avatar.**
That is intended. They apply to backgrounds and `generate_image` pictures only.

**The Depiction guidelines card is greyed out.**
The character has no document vault yet. Save any change on the character to create one.

**The text seems cut off.**
Long fields are shortened to the limits above before they reach the image prompt writer.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?section=default-aesthetics")`

## Related Pages

- [Story Backgrounds](story-backgrounds.md) — the backgrounds these styles shape
- [Image Generation Profiles](image-generation-profiles.md) — choosing the image model
- [The Scriptorium](scriptorium.md) — editing the style files directly
- [Wardrobe Images](wardrobe-images.md) — pictures of garments and outfits
- [Character Editing](character-editing.md) — the character page, including the Appearance section
