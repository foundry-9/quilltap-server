---
url: /aurora
---

# Tags

> **[Open this page in Quilltap](/aurora)**

Tags are short labels you attach to things in Quilltap so you can group them and hide them. You might tag characters "fantasy" or "archived", or tag connection profiles "fast" or "cheap". A tag does nothing by itself. What it does depends on where you use it: it labels profiles, and it lets you hide a whole group of characters with one click.

This page covers how to add and remove tags and what they affect. To change how a tag looks, set it up for quick-hide, or delete it, see [Tag Customization](tags-customization.md).

## Where you can add tags

### Characters

1. Open **Characters** on the rail and open a character.
2. On the **Details** section, find the **Facts** card.
3. In the **Tags** field, choose **+ Add Tag**.
4. Type a name. Existing tags that contain what you typed appear as suggestions. Click a suggestion to add it. Pressing **Enter** adds the first suggestion, or, if nothing matches, creates a new tag with the name you typed. A **Create** line appears only when no existing tag matches. If the name you want is part of an existing tag's name (for example "fan" when "fantasy" exists), the field offers only the existing tag, so you cannot create the shorter tag from here.
5. Remove a tag from the character with the **x** on the tag. To back out of adding, press **Escape** or choose the small close button next to the field.

Tags save as soon as you add or remove them. No Save button is needed.

### Connection profiles

A connection profile is a saved set of instructions for reaching a model provider: which provider, model and API key to use. You can tag them.

1. Open **Settings** on the rail and go to the **Connections** group.
2. Open a connection profile for editing.
3. Add tags in the **Tags** field, the same way as for a character.

Tags on a profile show on its card.

### Chats

Chat cards in the Salon's chat list show any tags attached to the chat. A chat is also hidden by quick-hide when any of its characters carries a hidden tag. See below.

## What tags do

### Label profiles

Tags on a connection profile show on its card in **Settings**, so you can see at a glance which profiles are "fast" or "cheap". They are labels only: no screen in Quilltap reorders the connection-profile lists by tag. The one place that sorts by shared tags is the image profile picker, which lists image profiles that share tags with the chosen character first. Quilltap has no screen for tagging image profiles, so that ordering has nothing to work from unless the tags came from elsewhere, such as an import.

### Hide groups of characters

Quick-hide lets you switch a tag off so everything carrying it disappears from your sidebar, lists and home screen until you switch it back on. Nothing is deleted. The details are in [Quick-Hide](quick-hide.md). Two things to know here:

- A tag appears in the quick-hide menu only after you turn on **Enable quick-hide button** for it in Settings, and a tag must have a custom style before that checkbox is available. See [Tag Customization](tags-customization.md).
- Which tags are hidden is remembered in this browser, not in your Quilltap data. A different browser starts with nothing hidden.

### Search

The **Tags** category in the search bar finds tags by name. It does not list the items that carry a tag. See [Search Bar](search.md).

## Tag names

- A name can be up to 50 characters.
- Names are not case-sensitive. Adding "Fantasy" when "fantasy" exists reuses the existing tag.
- A tag's name cannot be edited after you create it. To rename a tag, create a new one, add it to everything that used the old one, and delete the old one in Settings.
- Tags are shared across the whole instance. A tag created on one character is available to suggest on any profile.

## Planning your tags

A few ideas that work well:

- **Genre:** fantasy, sci-fi, romance.
- **Status:** active, archived, on-hold.
- **Source:** original, imported, fanfiction.
- **Provider traits:** fast, cheap, creative.

Keep the set small and consistent. A few dozen well-chosen tags are easier to manage than hundreds of near-duplicates. Use clear naming, such as all lowercase with hyphens, so that you do not end up with "wip", "WIP" and "work-in-progress".

## Common questions

**I removed a tag from a character. Is the tag gone?**
No. The tag still exists and can be used again. To delete a tag everywhere, use **Tag Management** in Settings.

**My tag is not in the quick-hide menu.**
Open **Settings**, then the **Appearance** group and its **Tags** card. Add a style to the tag, then turn on **Enable quick-hide button**.

**Typing a tag name in search does not show my tagged characters.**
Search matches names and descriptions, not tags. Browse to the character or use quick-hide to filter.

**Profiles are not sorted by tag.**
Connection-profile lists are not sorted by tag. See Label profiles above.

**I added a tag by mistake and now it is in the suggestion list.**
Delete it from **Tag Management** in Settings. It is removed from everything that carried it.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/aurora")`

## Related Pages

- [Tag Customization](tags-customization.md) — colors, emoji, quick-hide settings and deleting tags
- [Quick-Hide](quick-hide.md) — hiding tagged characters and chats
- [Characters](characters.md) — working with characters
- [Connection Profiles](connection-profiles.md) — profiles that can carry tags
- [Search Bar](search.md) — finding tags by name
