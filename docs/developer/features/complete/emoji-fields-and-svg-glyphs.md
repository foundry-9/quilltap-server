# Feature: Emoji fields and SVG glyphs — shortcodes in every emoji field, and an SVG wherever an emoji stands for a thing

**Status:** Specified 2026-12-11; built 2026-12-13 on branch `claude/emoji-fields-svg-glyphs-775ab9` and merged to `main` (4.19-dev). The questions raised while writing this were answered by the operator the same day; they and the choices made at drafting are the [decisions of record](#decisions-of-record) at the end. Departures from the text below are listed under [As built](#as-built).

Two changes, built on one shared control:

1. **Shortcodes in emoji fields.** Every plain text field that expects an emoji (a tag's emoji, a group's icon, an Inventory object's emoji, and the new fields below) accepts `:smile:`-style entry, with the same suggestion menu and the same closing-colon commit as the Salon composer.
2. **SVG glyphs.** Everything that takes an emoji to stand for it in a compact view can also take an SVG, which is shown instead of the emoji wherever a picture can be drawn. The Inventory has this today; tags, groups, projects and Atlas entries get it, and all five share one sanitiser, one renderer and one editor.

Projects and Atlas entries are in scope even though neither has an editable emoji today: a project has a stored `icon` that cards display and nothing edits, and an Atlas entry has no glyph at all.

## Vocabulary

| Word | Meaning |
|---|---|
| **glyph** | The small mark that stands for a thing in a row, chip, badge or card: an SVG, else an emoji, else the surface's fallback. |
| **emoji field** | A plain `<input>` whose value is a glyph's emoji. Not the Salon composer or any Lexical editor. |
| **shortcode** | A GitHub-style emoji name between colons, `:smile:`. |
| **monochrome SVG** | An SVG whose only paint is `currentColor` or the default. Drawn in the surrounding text colour. |
| **the engine** | `lib/char-insert/`: the framework-free trigger, search and dataset code behind the composer's emoji typeahead. |

## Known state (surveyed 2026-12-11)

### Emoji entry

- The composer's `:` typeahead is `components/chat/lexical/plugins/CharTypeaheadPlugin.tsx`, a Lexical adapter over the engine. Every decision (where a trigger starts, which entries match, in what order) is in `lib/char-insert/` — `trigger.ts` (`findTrigger`), `search.ts` (`searchChars`, `findByAlias`), `profiles/emoji.ts` (`EMOJI_PROFILE`: opener `:`, two-character minimum, closer `:`, lazily loaded index at `/emoji/emoji-index.v1.json`). The directory imports nothing; an ESLint `no-restricted-imports` block holds that, because quilltap-v5 copies it verbatim.
- The menu surface is `components/chat/lexical/typeahead/MenuPortal.tsx`. Its props are an anchor element ref, rows, a selected index and callbacks — no Lexical objects — but it is fed by `LexicalTypeaheadMenuPlugin`.
- Recents are kept by `components/chat/char-insert/recents-storage` under `EMOJI_PROFILE.recentsStorageKey`.
- The `composerEmoji` chat setting turns the `:` typeahead off in the composer and Document Mode.

### Emoji fields today

| Surface | Field | Stored | Editor | Cap |
|---|---|---|---|---|
| Tag | `visualStyle.emoji` | `tags.visualStyle` (JSON text column); `TagVisualStyleSchema` in `lib/schemas/common.types.ts` | `TagEmojiField` in `components/settings/tags-tab.tsx` (draft, saved on blur or Enter) | 8 in schema and input |
| Group | `icon` | `properties.json` in the group's store; `GroupPropertiesSchema` | bare input in `app/aurora/groups/[id]/GroupDetailView.tsx` | 50 in schema, `maxLength={2}` on the input |
| Project | `icon` | `properties.json` in the project's store; `lib/schemas/project.types.ts` | **none** — the API accepts it, `ProjectCard` and `ProjectDetailHeader` display it | 50 |
| Inventory object | `emoji` | vault file | `textField('emoji')` in `components/inventory/inventory-item-editor.tsx` | 16 |
| Atlas entry | — | — | — | — |

The group input's `maxLength={2}` cuts off any emoji longer than one surrogate pair (flags, skin tones, joined families).

### SVG glyphs today

Only the Inventory has them.

- `lib/inventory/svg.ts`: `sanitizeInventorySvg` (an allowlist tokenizer, no DOM; drops scripts, styles, `foreignObject`, `on*` attributes, external references), `InventorySvgError`, `inventorySvgDataUri`. Cap `INVENTORY_SVG_MAX_BYTES` = 16 KB in `lib/schemas/inventory.types.ts`.
- Sanitised on every write in `lib/inventory/item-mutations.ts`; `lib/inventory/routes/responses.ts` turns `InventorySvgError` into a 400.
- Drawn by `components/inventory/inventory-glyph.tsx` through `<img src="data:image/svg+xml…">`, never inlined, so nothing in it can run. Order: SVG, else emoji, else an icon or the name's abbreviation.
- Entered in the object editor as a pasted textarea with a preview and a size meter.
- Because it is an `<img>`, `currentColor` resolves to black: a line icon disappears on a dark theme.

### Where glyphs are shown

- Tags: `components/tags/tag-badge.tsx` (`.qt-tag-badge-emoji`), with `emojiOnly` hiding the name.
- Groups: `app/aurora/components/GroupCard.tsx`, the group badges in `app/aurora/[id]/CharacterHeader.tsx`.
- Projects: `app/prospero/components/ProjectCard.tsx`, `app/prospero/[id]/components/ProjectDetailHeader.tsx`, `components/chat/LibraryFilePickerModal.tsx` (falls back to 📂).
- Inventory: `InventoryGlyph` in rows, the Carrying Now pane and the Salon avatar column.
- Atlas: `components/item-browser/NamedItemRow.tsx` shows the entry's picture, or the `atlas` icon when it has none.

## Design

### One library: `lib/glyph/`

`lib/inventory/svg.ts` moves to `lib/glyph/svg.ts` and loses its family name. It stays pure and client-safe.

| Export | Was | Notes |
|---|---|---|
| `sanitizeGlyphSvg(input)` | `sanitizeInventorySvg` | Unchanged behaviour. |
| `GlyphSvgError` | `InventorySvgError` | |
| `glyphSvgDataUri(svg)` | `inventorySvgDataUri` | |
| `glyphSvgIsMonochrome(svg)` | new | See [Colour](#colour). |
| `GLYPH_SVG_MAX_BYTES` | `INVENTORY_SVG_MAX_BYTES` | 16 KB, for every surface. |
| `GLYPH_EMOJI_MAX` | new | 16 UTF-16 units, for every surface. |

`lib/schemas/glyph.types.ts` holds the two Zod field definitions (`GlyphEmojiSchema`, `GlyphSvgSchema`) that every surface's schema uses, so the caps have one home. The Inventory's imports are re-pointed; no re-export is left behind.

A grep-test holds the door: `data:image/svg+xml` is built only in `lib/glyph/svg.ts`, and `sanitizeGlyphSvg` is the only SVG sanitiser for stored glyphs (`components/chat/diagrams/sanitize-svg.ts` is a different thing, for diagrams rendered in a message, and is named in the test's allowlist).

### Colour

`glyphSvgIsMonochrome(svg)` is true when, in the sanitised markup:

- every `fill`, `stroke`, `stop-color` and `color` — as an attribute or inside a `style` attribute — is `currentColor` or `none` (case-insensitive), or absent; and
- there is no `lineargradient`, `radialgradient` or `pattern` element.

A monochrome SVG is drawn as a CSS mask filled with `currentColor`, so it takes the surrounding text colour: a tag's foreground colour, the theme's text colour on a card. Any other SVG is drawn as it is, through `<img>`, as the Inventory does now. Nothing is stored and there is no checkbox: the answer is computed from the markup (memoised per string in the renderer).

This applies to Inventory glyphs too, which changes how existing monochrome Inventory SVGs look on dark themes — from black to the text colour. That is the point of the change; it goes in the changelog.

### One renderer: `<Glyph>`

`components/ui/glyph.tsx`:

```tsx
<Glyph svg={…} emoji={…} size="sm" | "md" | "inherit" fallback={<Icon name="users" />} />
```

- `svg` present and monochrome → `<span class="qt-glyph qt-glyph-mask">` with the data URI passed as a custom property; CSS sets `mask-image` and `background-color: currentColor`.
- `svg` present otherwise → `<img class="qt-glyph" src={glyphSvgDataUri(svg)} alt="" aria-hidden>`.
- else `emoji` → a span holding the text.
- else `fallback` (the surface's default icon, an abbreviation, or nothing).

The glyph is decorative (`aria-hidden`); the thing's name is always beside it or in a `title`, as it is today.

The SVG is **never** inlined into the DOM, on any surface. That rule is what makes a hand-edited `properties.json` or Atlas file safe to render even though it bypassed the write-time sanitiser. A stored SVG over the cap is treated as absent on read, with a debug log.

`qt-glyph` and `qt-glyph-mask` are new `qt-*` classes in `app/styles/qt-components/` (read [themes.md](../../rules/themes.md) first). Before building the mask path, confirm the Content-Security-Policy lets a `data:` image be used as a mask; `<img>` glyphs already rely on `img-src data:`.

`InventoryGlyph` stays as the Inventory's binding — it knows the `kind` fallback icon and the abbreviation — and draws through `<Glyph>`.

### Shortcodes in a plain input: `EmojiField`

`components/ui/emoji-field.tsx` is an `<input type="text">` with the emoji typeahead attached. It is the second adapter over the engine; `lib/char-insert/` is not changed and gains no imports.

**Behaviour** is the composer's, with `EMOJI_PROFILE` deciding everything:

- On each input event, `findTrigger(valueUpToCaret, EMOJI_PROFILE.trigger)`. A match of two or more query characters opens the menu with `searchChars` results (ten rows, scrolling with the keyboard).
- ↑ / ↓ move the highlight; Enter or Tab replaces the trigger text with the highlighted emoji; Escape closes the menu and leaves the text.
- Typing the closing `:` on an exact shortcode (`findByAlias`) replaces `:smile:` with the emoji at once, whether or not the menu is open.
- A pick is recorded in the shared recents list.
- The index loads on the first trigger, not on mount. If it fails to load, the field is an ordinary text input.
- Nothing fires during IME composition (`event.isComposing`).

**Always on.** The `composerEmoji` setting governs the composer and Document Mode, where a stray `:` menu can be a nuisance. A field whose whole purpose is an emoji ignores it. The help page for the setting says so.

**Keys do not leak.** While the menu is open, Enter, Tab and Escape are handled and stopped, so Enter does not submit the surrounding form or commit the field, and Escape does not close the surrounding `BaseModal`. With the menu closed they behave as they do now.

**The menu surface** is `MenuPortal`, reused. `EmojiField` owns a positioned anchor element under the input and passes it in; the input carries `role="combobox"`, `aria-expanded`, `aria-controls` and `aria-activedescendant`, as the composer's contenteditable does. `MenuPortal` moves out of `components/chat/lexical/typeahead/` to a neutral home if the layer map requires it. The menu is portalled to `document.body` (it must escape modals and the workspace's stacking contexts).

**Length.** The input has no `maxLength`, because `:thumbsup:` is longer than any cap. The cap (`GLYPH_EMOJI_MAX`) is applied when the value is committed: a value still over it is not saved, and the field shows the limit inline. The schemas for tags (8) and the group input (2) rise to 16, which also fixes flags and joined emoji in the group field.

**What is saved.** The field does not insist on an emoji: any text within the cap is saved as typed, as today (someone may want `★` or `A`). On commit — blur, or Enter with the menu closed — a value that is exactly an open shortcode with an exact match (`:smile`) is converted first. An unknown shortcode is left as text.

**Value handling** follows `TagEmojiField`: a local draft through `useDraft`, committed on blur or Enter, never per keystroke. `EmojiField` takes `value` and `onCommit`; a form that saves everything with one button (the group and project editors) passes its own setter as `onCommit`.

### One editor: `GlyphEditor`

`components/ui/glyph-editor.tsx` is the control every surface uses to edit a glyph:

- **Emoji** — an `EmojiField`.
- **SVG** — a monospace textarea to paste into, and a **Choose file…** button. The button opens a file picker for `.svg`; the file is read in the browser as text and placed in the textarea. Nothing is uploaded and no file record is made. A file over the cap is refused before it is read, with a message.
- **Preview** — drawn by `<Glyph>` at the size the surface uses, so a monochrome SVG previews in the text colour. A line under it says which it is: drawn in the text colour, or in its own colours.
- **Size meter** — bytes used of 16 KB, in the destructive colour when over.
- **Clear** — empties the SVG.
- A short hint: the SVG is shown wherever a picture can be drawn; the emoji is used everywhere else.

It takes `{ emoji, svg, onChange, disabled }` and a slot for a header action per field, which is how the Inventory editor keeps its per-field **inherit** toggles for kits and instances. The Inventory editor's own emoji input, SVG textarea, preview and meter are removed in favour of it.

The server sanitises on save and returns the cleaned markup; the editor adopts the returned value. A `GlyphSvgError` is a 400 whose message the editor shows under the SVG box. The Inventory's error mapping in `lib/inventory/routes/responses.ts` becomes a shared one.

### The emoji is kept under an SVG

Setting an SVG does not clear the emoji. The SVG wins wherever a picture can be drawn; the emoji is still what a text-only place uses: a `<select>` option, a `title`, tool output a model reads, the Almanack, a Markdown export. No SVG is ever sent to a model.

### Surface by surface

#### Tags

- `TagVisualStyleSchema` gains `svg: GlyphSvgSchema`; `emoji` rises to `GLYPH_EMOJI_MAX`. Stored in the existing `tags.visualStyle` JSON: **no migration**. `lib/tags/styles.ts` (`mergeWithDefaultTagStyle`, the default) carries the field.
- The tag write path sanitises `visualStyle.svg` at the one place tag styles are written.
- `tags-tab.tsx`: `TagEmojiField` is replaced by `GlyphEditor`. The checkbox reads **Show icon only** and is enabled when the tag has an emoji or an SVG. The stored field keeps its name, `emojiOnly`.
- `tag-badge.tsx` draws `<Glyph>` inside `.qt-tag-badge-emoji`. A monochrome SVG takes the badge's foreground colour without further work, since the badge sets `color`.
- Tag lists are fetched widely and carry `visualStyle`. Sixteen kilobytes per styled tag is acceptable for a single-user instance; if it proves heavy, the cap for tags can drop without a data change.

#### Groups

- `GroupPropertiesSchema` gains `iconSvg: GlyphSvgSchema`, in `properties.json`: **no migration**. The repository's store-managed field list and the create/update bodies carry it; the write sanitises it.
- `GroupDetailView.tsx`: the bare input becomes `GlyphEditor` (`emoji` bound to `icon`).
- `GroupCard`, the `CharacterHeader` badges and every other reader of `group.icon` draw `<Glyph svg={iconSvg} emoji={icon} fallback=…>`. Find them all with a grep for `.icon` on group types; a reader that can only show text keeps `icon`.

#### Projects

- The project properties schema gains `iconSvg` beside `icon`, in `properties.json`: **no migration**.
- `ProjectDetailHeader.tsx` gains a `GlyphEditor` in its edit mode, saved with the name and description. This is the first way to set a project's icon in the interface.
- `ProjectCard`, `ProjectDetailHeader` and `LibraryFilePickerModal` draw `<Glyph>`; the picker's 📂 and the folder icon stay as fallbacks.

#### Atlas entries

- `AtlasEntrySchema` gains `emoji` and `svg`, both nullable, default `null`. The schema is strict and `ATLAS_FRONTMATTER_KEYS` is derived from its shape, so both become frontmatter keys without further wiring; existing files parse unchanged. `lib/atlas/item-mutations.ts` sanitises `svg` on create, update, duplicate and transfer.
- `atlas-entry-editor.tsx` gains a `GlyphEditor`.
- **The picture still leads.** Rows and pickers keep the picture thumbnail. The glyph replaces the generic `atlas` icon when an entry has no picture: `NamedItemRow` takes an optional glyph for its placeholder. Compact places with no room for a picture — the Concepts Named list in the chat sidebar, transfer lists, any chip — show the glyph, falling back to the `atlas` icon.
- Types that carry an entry to those places (`AtlasMatch` and the like in `atlas.types.ts`) gain `emoji` and `svg`.
- The glyph is display only. It is not added to the Atlas prompt section and no tool reads or sets it.

#### Inventory

No data change. The editor moves to `GlyphEditor`, `InventoryGlyph` draws through `<Glyph>`, imports move to `lib/glyph/`, and monochrome SVGs start following the text colour.

### API

No new routes. The existing create and update bodies for tags, groups, projects and Atlas entries accept the new field; responses return it sanitised. An SVG that is not an `<svg>` or is over the cap once cleaned is a 400. Update [API.md](../../API.md).

### Data: export, import, backup

- Nothing needs a migration: every new field lives in JSON or a vault file that already exists.
- **Export and backup** carry the fields because they carry `visualStyle`, `properties.json` and Atlas files whole. Confirm the export schema does not enumerate `TagVisualStyle` or the properties objects field by field; if it does, add the fields.
- **Import** is a write from an untrusted file: every imported glyph SVG goes through `sanitizeGlyphSvg`, and one that throws is dropped with a warning rather than failing the import. The legacy `tagStyles` instance setting uses `TagStyleMapSchema` and gets the same treatment.
- Update [DDL.md](../../DDL.md): the `properties.json` rows for groups and projects, the shape of `tags.visualStyle`, and the Atlas frontmatter keys.

### Logging

Each touched write path logs at debug when it sanitises a glyph (surface, id, bytes before and after), and at warn when it refuses or drops one.

## Out of scope

- **Wardrobe items.** No glyph; asked and declined for this round.
- **The `\` Unicode typeahead** in emoji fields. Only the emoji profile is attached.
- **An emoji picker button** beside the field. The menu and the closing colon are the whole entry method.
- **The Atlas lore wizard** proposing an emoji for the entries it drafts.
- **Shortcodes in other text inputs** (names, titles, descriptions). Only fields that expect an emoji.
- **Emoji on tools, tool categories and navigation groups.** Those are set in code or by plugins, not typed by the operator.

## Phases

1. **The library.** Move `lib/inventory/svg.ts` to `lib/glyph/`, add `glyphSvgIsMonochrome`, `lib/schemas/glyph.types.ts` and the grep-test. Inventory re-pointed. No visible change.
2. **`<Glyph>`.** The renderer and its CSS, with the mask path. `InventoryGlyph` draws through it. Visible change: monochrome Inventory SVGs follow the text colour.
3. **`EmojiField`.** The plain-input adapter, `MenuPortal` reuse, and its tests. Swapped into the tag, group and Inventory emoji inputs. Caps unified.
4. **`GlyphEditor`,** adopted by the Inventory editor first (it already has every part), proving the inherit slot.
5. **Tags, groups, projects.** Schema fields, write-side sanitising, editors, readers.
6. **Atlas.** Schema, mutations, editor, `NamedItemRow` placeholder, compact surfaces.
7. **Import, docs.** Import sanitising; help pages; `DDL.md`, `API.md`, the rules files; changelog.

Phases 1–4 change no stored data and can each be committed alone.

## Tests

- **`lib/glyph/svg`**: the existing sanitiser tests, moved. `glyphSvgIsMonochrome`: `currentColor` only; no paint at all; `fill="none"` with a `currentColor` stroke; one hex fill; a colour inside `style`; a gradient; mixed case.
- **`<Glyph>`**: mask span for monochrome, `<img>` otherwise, emoji, fallback; never `dangerouslySetInnerHTML` (also a grep-test over the component directory).
- **`EmojiField`** (component tests; scope queries and allow `{ timeout: 4000 }` on multi-step waits):
  - `:smi` opens the menu; Enter and Tab pick; Escape closes and keeps the text.
  - `:smile:` converts with no menu interaction.
  - `:a`, `10:30`, `http://` and `:)` open nothing (the engine's vectors already pin this; one smoke case per adapter).
  - Enter with the menu open does not submit the form; Escape with the menu open does not close a surrounding `BaseModal`.
  - `:thumbsup:` can be typed in full; a committed value over 16 units is refused with the inline message.
  - A flag and a joined family emoji survive a round trip through the group field.
  - `composerEmoji: false` does not turn the field's menu off.
  - Index load failure leaves a working text input.
- **`GlyphEditor`**: paste updates preview and meter; choosing a file fills the textarea; an oversize file is refused unread; Clear empties; the header slot renders; a 400 shows its message.
- **Per surface**: the schema accepts and round-trips the field; the write sanitises (a `<script>` in, none out); an over-cap SVG is a 400; a hand-written over-cap SVG in a file is treated as absent on read.
- **Tags**: **Show icon only** is enabled by an SVG alone; the badge shows the SVG over the emoji.
- **Atlas**: a row with a picture shows the picture; without one, the glyph; without either, the `atlas` icon. Existing files without the keys parse. The prompt section is unchanged by a glyph.
- **Import**: a package carrying a hostile glyph SVG imports with the SVG cleaned or dropped.
- **Portability**: `lib/char-insert/` is unchanged; its lint block still passes.

## Documentation

- Help pages (plain voice, [rules](../../rules/help-docs.md)): `tags-customization.md`, `groups.md`, `projects.md` or `project-settings.md` (wherever the header editor is described), `atlas.md` and `project-atlas.md`, `inventory.md`, and `chat-settings-composer.md` (the emoji setting does not apply to emoji fields). Each explains shortcode entry in one or two sentences and the SVG option: paste or choose a file, the 16 KB limit, what is removed for safety, the text-colour rule, and that the emoji is still used where only text fits.
- `docs/CHANGELOG.md`.
- [frontend.md](../../rules/frontend.md): `<Glyph>`, `GlyphEditor` and `EmojiField` as the doors — no hand-rolled emoji input, no hand-built SVG data URI, no inlined glyph SVG.
- [item-families.md](../../rules/item-families.md): the glyph fields on Atlas entries and the picture-first rule; the Inventory's move to the shared library.
- `DDL.md`, `API.md`, and `GLOSSARY.md` for "glyph".

## Decisions of record

Answered by the operator, 2026-12-11:

1. **Scope:** tags, groups, Inventory, plus projects (which gain an editor for `icon`) and Atlas entries (which gain a glyph). Not wardrobe items.
2. **Shortcode behaviour:** the composer's menu plus the closing-colon commit, always on in emoji fields regardless of `composerEmoji`. No picker button.
3. **SVG entry:** one shared editor with a paste box and a file chooser; the Inventory switches to it.
4. **SVG colour:** a monochrome SVG follows the text colour; a multi-colour one is drawn as it is. Inferred from the markup, and applied to the Inventory as well.
5. **Atlas display:** the picture stays in rows and pickers; the glyph stands in when there is no picture, and is what compact surfaces show.

Chosen at drafting, open to correction:

6. One emoji cap of 16 UTF-16 units everywhere, replacing 8 (tags) and the group input's 2.
7. An emoji field accepts any short text, not only emoji; an unknown shortcode is left as typed.
8. The emoji is kept when an SVG is set, as the text-only fallback.
9. New fields are named `svg` where the emoji field is `emoji` (tags, Atlas) and `iconSvg` where it is `icon` (groups, projects). `emojiOnly` keeps its name; only its label changes.
10. No SVG reaches a model, and the Atlas glyph reaches no prompt or tool.
11. Monochrome is computed at render, not stored.
12. A chosen `.svg` file is read in the browser into the paste box; it is not uploaded or kept as a file.

## As built

Built 2026-12-13. Where the build differs from the text above:

- **Cap constants** live in `lib/schemas/glyph.types.ts` (with the Zod fields), not `lib/glyph/svg.ts`, so the caps have one home in the data layer. `lib/glyph/svg.ts` imports them.
- **Write-side logging** is its own door, `lib/glyph/write.ts`: `sanitizeGlyphSvgForWrite` (debug on clean, warn on refusal), `sanitizeGlyphSvgOrDrop` (imports) and `withReadableGlyphSvg` (an over-cap stored SVG reads as absent before a strict schema parse, so a hand-edited `properties.json`, Atlas or Inventory file still loads).
- **The 400** is mapped for every route in the API middleware (`glyphSvgErrorResponse` in `lib/api/responses.ts`); the Inventory's item error mapping asks the same function.
- **Groups and projects** clean in a new `cleanWrite` hook on `AbstractStoreBackedRepository`; **Atlas transfers** through a new `cleanPlanned` hook on the item-transfer kernel.
- **`GlyphEditor`'s API** is `{ emoji, svg, onChange(patch, { final }), svgError, emojiHeader, svgHeader, emojiDimmed, svgDimmed, previewSize, disabled }`. The SVG is controlled and reported on every edit; `final` marks blur, a chosen file and Clear, which is when the tags tab saves.
- **The Concepts Named list** shows the glyph ahead of the picture (it is a compact list); the chip's card shows the glyph beside the name and keeps the picture.
- **The help-settings tool** strips `svg` from the legacy `tagStyles` it reports.
- **Document tools** (added after the first build, at the operator's request): `doc_read_file`, `doc_read_frontmatter`, `doc_grep` and `find_documents` pass an Atlas or Inventory file through `hideGlyphSvg` (`lib/doc-edit/glyph-redaction.ts`), which replaces the `svg` value with `[an SVG glyph, not shown]` and blanks its continuation lines, so line numbers stay the file's own. `doc_write_file` puts the original back when a rewrite carries the placeholder (`restoreHiddenGlyphSvg`). Search chunks never held it: the markdown converter drops frontmatter and JSON is not chunked.
