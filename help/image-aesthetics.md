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

Each field accepts plain text or Markdown.

## How your text reaches the image model

Your text gets to the image model (the AI service that draws the picture) in one of two ways, depending on the kind of picture.

- **Rewritten by a model first.** For story backgrounds and `generate_image` pictures, a language model writes the final image prompt (the text description the image model draws from). Your aesthetic is given to it as a style to apply, and it rewrites your words into the prompt. Up to about 4,000 characters of each field is used.
- **Sent to the image model as written.** For avatars, wardrobe item pictures, and pictures of Atlas and Inventory items, no language model is involved. Your text is placed at the start of the prompt as "Art direction", word for word. Only the first **600 characters** are used, and the text is cut at that point even in the middle of a word.

## How long to make an aesthetic

Aim for about 250 to 500 characters: two to four short lines. That fits under the 600-character limit, so every kind of picture gets all of it. It also leaves room in the prompt for the subject itself. A long aesthetic placed directly at the start of a short prompt can overpower the item or person being drawn.

Text beyond 600 characters still reaches story backgrounds and `generate_image` pictures, but avatars and item pictures never see it. Put anything you need in every picture in the first few lines.

## What to write in an aesthetic

- **Start with the medium**, such as "watercolor", "ink illustration", "oil painting", or "35mm film photograph". The prompt writer chooses its wording from it. For a painted or drawn medium it describes brushwork, line and palette. For a photographic one it describes the lens, depth of field and grain. If you name no medium, it adds none and describes only the light, the materials and the composition. Putting the medium first also means it survives the 600-character cut.
- **Then add era or setting, palette, and light.** Use concrete visual words ("brass and lacquer surfaces", "muted teal and tarnished gold") rather than moods ("cozy", "epic").
- **Write short descriptive phrases, not requests.** Some pictures send your text to the image model word for word, and image models draw from descriptions. "Please make it feel inviting" gives them nothing to draw. They also handle "no X" poorly, and may draw the thing you named.
- **Keep people and clothing out of the Default Image Aesthetic.** Describe those in the Default Character Aesthetic. Avatars read only the character aesthetic.

An example of a Default Image Aesthetic, about 260 characters long:

```markdown
Hand-inked 1920s editorial illustration with flat gouache color washes.
Art-deco geometry, brass and lacquer surfaces, gaslight haze.
Palette: muted teal, oxblood, tarnished gold, cream.
Warm low-angle light, soft vignette, visible paper texture.
```

The same advice applies to the Default Character Aesthetic, with its lines describing how faces, figures, and clothing are drawn.

## Setting them

1. Open **Settings** and choose the **Images** group.
2. Open the **Default Aesthetics** card.
3. Write in **Default Image Aesthetic**, **Default Character Aesthetic**, or both.
4. Press **Save** under each field you changed. The word **Saved** appears when it worked.

To remove an instruction, clear the field and save. Changes apply to pictures made afterward, not to pictures that already exist.

Each field is stored as a file in your **Quilltap General** document store: `lantern-aesthetics.md` for the scene and `aurora-aesthetics.md` for people, both in the top-level folder. You can create or edit those files in [the Scriptorium](mount-points.md) instead, and they work the same way. Quilltap General is the document store that exists in every Quilltap instance and is shared by all chats.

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

Behind the scenes this is a file named `depiction-guidelines.md` in the character's vault (the character's own document store). You can also place the file there directly. It must be plain text in UTF-8. If a file with this name cannot be read as text, the field looks empty and saving it is refused until you rename or move that file in the Scriptorium. The two aesthetics files work the same way.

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
- Image models vary in how closely they follow style instructions. Make the instruction specific ("flat-color 1920s travel-poster illustration, muted greens and golds") rather than abstract.
- Pictures already made are not redrawn.
- A project override may be hiding the global text. Check the project's **Default Aesthetics**.
- Avatars use only the character aesthetic. A style written only in **Default Image Aesthetic** will not affect them.

**The character's depiction guidelines are ignored in an avatar.**
That is intended. They apply to backgrounds and `generate_image` pictures only.

**The Depiction guidelines card is greyed out.**
The character has no document vault yet. Save any change on the character to create one.

**A field shows an error and a Retry button instead of the editor.**
Quilltap could not read the saved text, for example because the server was restarting. Nothing has been lost: the saved text is unchanged, and the field cannot be edited until it has been read. Press **Retry**. This applies to the global fields, the project fields, and a character's depiction guidelines.

**A picture was not made, and the message says that something could not be read, such as style notes, depiction guidelines or the particulars of those pictured.**
Quilltap does not make a picture without instructions that it could not read, because the result could have the wrong style or break a character's rules. Nothing has been lost. Try again in a moment. Story backgrounds and chat avatars are tried again automatically, up to three times in all. A wardrobe picture that a character asked for is not; ask for it again.

**The text seems cut off.**
Long fields are shortened before they are used: about 4,000 characters for story backgrounds and `generate_image` pictures, and 600 characters for avatars and item pictures. Character depiction guidelines are shortened to about 2,000 characters.

**Avatars or item pictures ignore part of my style.**
They use only the first 600 characters of the aesthetic. Shorten it, or move the most important words to the start.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?section=default-aesthetics")`

## Related Pages

- [Story Backgrounds](story-backgrounds.md) — the backgrounds these styles shape
- [Image Generation Profiles](image-generation-profiles.md) — choosing the image model
- [The Scriptorium](mount-points.md) — editing the style files directly
- [Wardrobe Images](wardrobe-images.md) — pictures of garments and outfits
- [Character Editing](character-editing.md) — the character page, including the Appearance section
