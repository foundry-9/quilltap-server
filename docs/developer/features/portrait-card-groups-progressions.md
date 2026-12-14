# Feature: The portrait card — room to read, group badges, progressions under way

**Status:** Designed 2026-12-12 for 4.18-dev. Implemented 2026-12-13 (4.19-dev). The operator confirmed all four open questions the same day; the answers are the [decisions of record](#decisions-of-record) at the end.

When the pointer rests on a portrait on the home page's character wall (The Company), or the Tab key reaches it, a small card opens with the character's name, title and model, a link back into their latest chat and a link to their Aurora page. This spec makes three changes to that card:

1. **Room to read.** The model line shows the whole connection-profile name. Today it is cut off after six rem, inside a card that has about fourteen and a half rem of room.
2. **Group badges.** One badge per group the character belongs to, each with a Quilltap tooltip (`components/ui/Tooltip.tsx`), never a native `title`.
3. **Progressions under way.** A short list of the character's current progressions, each with a slim meter and the time left.

The group badge becomes one shared component. The Aurora character header uses it too, so there is a single badge for a group membership in the app.

## Known state (surveyed 2026-12-12)

Line numbers are from `main` at `27a7dc4c5`. Re-check them before relying on them.

**The card.** `components/homepage/CharacterCard.tsx`. It opens after 180 ms of rest or on keyboard focus (`:focus-visible`). Escape closes it, and so do `mouseleave` and a blur that leaves the card. The wall chooses `align` (`start` for the left half of a row, `end` for the right half) and `placement` (`above` for every row but the last) in `components/homepage/CharactersSection.tsx:104-108`, so the card never covers a portrait.

**Why the name is cut off.** The card draws the model with `<ProviderModelBadge … size="sm" compact />` (`CharacterCard.tsx:160-166`). `compact` sets `max-w-[6rem]` with `truncate` on the text (`components/ui/ProviderModelBadge.tsx:35`). The card is `width: 16rem; max-width: 80vw` with `p-3` (`app/styles/qt-components/_surfaces.css:158-167`), so the text stops at 96 px and leaves more than half the row empty. `compact` has no other caller. The text is the profile's `name` (falling back to `modelName`) with a leading `provider/` stripped (`CharacterCard.tsx:76-87`). The full name is only in a native `title`.

**Groups.** Membership is the `group_character_members` table in the mount-index database (`GroupCharacterMembersRepository`, `lib/database/repositories/group-character-members.repository.ts`). It is degraded-safe: when the mount index is unavailable, reads return `[]`. `repos.groups.findByIds` hydrates groups through the store overlay, which supplies `color`, `icon` and `description` from the group's official store. The Aurora header already resolves a character's groups this way (`app/api/v1/characters/[id]/handlers/get.ts:385, 454-458`). It draws them as hand-rolled Tailwind pills with a native `title` (`app/aurora/[id]/CharacterHeader.tsx:297-313`), using the `GroupBadge` type in `components/characters/types.ts:169`. The home payload carries no groups.

**Progressions.** These are stored under the reserved `progressions` key of the vault's `metadata.json` (`lib/progressions/schema.ts`). The hydrated `Character` from `repos.characters.findAll()` carries `metadata`, because the store-backed `findAll` applies the vault overlay. The engine (`lib/progressions/engine.ts`) is client-safe: `parseProgressions` is total and fail-soft, `deriveProgression(id, p, nowMs)` gives `state` (`pending` / `active` / `complete`), `percentClamped`, `remaining` and so on, and `renderPublicProgressionLine` (`:399`) writes the neutral third-person line other characters are shown. That line returns `null` for a private entry. The Aurora editor lists progressions in `components/characters/progressions/ProgressionsSection.tsx` inside `<div id="progressions">` in the Details section (`app/aurora/[id]/sections/DetailsSection.tsx:88`).

**Deep links.** `characterPageHref(id, { section, action })` (`lib/characters/page-sections.ts:66`) builds `/aurora/<id>?section=…`. `CharacterPage` scrolls to an anchor only when one of its own links calls `goToSection(section, anchor)` (`app/aurora/[id]/CharacterPage.tsx:207-227`). A URL cannot ask for an anchor.

**Themes.** The card is a theme hook (`qt-character-card-popover`, `lib/themes/hooks/home.ts:141`) with a specimen (`components/theme-specimens/specimens/shell.tsx:331, 478`). `HOOK_CATALOGUE_VERSION` is 2 (`lib/themes/hooks/index.ts:36`). A slim meter already exists as `qt-progress qt-progress-sm` / `qt-progress-fill` (`app/styles/qt-components/_utilities.css:1257`), with `--qt-progress-indicator` as the theme's lever. The Quilltap tooltip is portalled to `<body>` at `z-[70]`, above the card's `z-index: 20`. It closes on a `document` Escape and is described by `role="tooltip"`.

## Design

### The card, top to bottom

1. Name (`qt-card-title`), unchanged.
2. Title (`qt-card-subtitle italic`), unchanged.
3. **Model**: provider icon and the full profile name, wrapping.
4. **Groups**: a wrapping row of badges.
5. **Under way**: up to three progression rows.
6. The links: Resume, Open page. Unchanged.

Rows 4 and 5 are left out entirely when they have nothing to show. No empty heading, no "no groups".

### 1. Room to read

**`ProviderModelBadge` gets a `wrap` prop in place of `compact`.** `compact` has one caller (the card), and that caller changes, so the prop is removed rather than kept beside the new one. With `wrap`:

- The badge is a full-width flex row (`qt-model-badge-wrap`), not an inline span. The icon stays top-aligned with the first line.
- The text has no `max-w-*` and no `truncate`. It wraps with `overflow-wrap: anywhere`, so a slash-joined model id with no spaces still breaks. It is clamped at two lines (`-webkit-line-clamp: 2`). A name that needs a third line is cut there, and the tooltip carries it in full.

**`ProviderModelBadge` gets an optional `tooltip` prop** (`ReactNode`). When it is given, the badge is wrapped in `<Tooltip content={tooltip}>` and sets no `title`. When it is absent, behavior is unchanged, so the badge's other six callers are not touched. The card passes the profile name on one line and `provider · modelName` on a second.

**The card widens to 20 rem**: `width: 20rem; max-width: calc(100vw - 1rem)`. With groups and progressions on it, sixteen rem is cramped even after the model fix.

**The card stays on the screen.** The half-row alignment rule already lets a 16 rem card in the middle column of a three-wide phone wall run past the right edge. Twenty rem makes that worse. After the card opens, a `useLayoutEffect` measures it once:

- *Horizontal.* If it crosses either viewport edge (less 0.5 rem), it is shifted back by the overrun through an inline `--qt-character-card-nudge` custom property, which the `data-align` rules add to `left` / `right`. It is not moved with a Tailwind class.
- *Vertical.* If `above` would cross the top of the viewport and `below` fits, the card opens `below` for this opening (and the reverse for the last row). It may then cover the next row of portraits. Being readable is worth more than that rule.

The measurement runs only when the card opens, not on scroll. The card closes when the pointer leaves anyway.

### 2. Group badges

**One component: `GroupMembershipBadge`** (`components/characters/GroupMembershipBadge.tsx`).

```tsx
<GroupMembershipBadge
  group={group}               // GroupBadge: id, name, color, icon, description
  href={`/aurora/groups/${group.id}`}   // optional; a plain span without it
  note="Membership is managed on the group's page."   // optional last line of the tooltip
/>
```

- It renders as a pill (`qt-group-badge`): a round swatch (`qt-group-badge-swatch`) holding the group's emoji icon, then the name (`qt-group-badge-name`, truncated at the card's width).
- The swatch color is set as an inline `--qt-group-color`. The class reads `background: var(--qt-group-color, var(--color-muted))`, so themes keep one lever, the same pattern as `--qt-progress-indicator`.
- The tooltip is a Quilltap `<Tooltip>` holding the group's name in bold, the description excerpt below it when there is one, and the `note` when given. There is no native `title` anywhere on the badge.
- When the glyph spec ([emoji-fields-and-svg-glyphs.md](emoji-fields-and-svg-glyphs.md)) lands, the swatch is the one place that changes to `<Glyph>`. That spec lists the Aurora header badges as a site, and after this work they are this component.

**The `GroupBadge` type moves to `lib/groups/group-badge.types.ts`.** The home payload is built in `lib/`, and `lib/` may not import from `components/`. `components/characters/types.ts` re-exports it, so the Aurora hooks keep their import. One shape serves both surfaces.

**The Aurora header uses the component.** `CharacterHeader.tsx:297-313` becomes `groups.map(g => <GroupMembershipBadge group={g} href=… note=… />)`. The hover-only "Manage ↗" text goes, because the tooltip's note says the same thing and does not shift the row's width on hover. Behavior is otherwise the same: a link to the group's page.

**In the card**, badges link to the group's page, as they do in Aurora. They use the same `Link` the card's other two links use, so the workspace handles them the same way. Order is by name (`compareTitles`). At most **six** badges are shown. Beyond that, a seventh badge reads `+N`, and its tooltip lists the remaining names, one per line. It links to the character's page (`characterPageHref(id)`), whose header shows every group. That makes it focusable by keyboard without a `tabIndex` on a span.

### 3. Progressions under way

**Which ones** ([decision 1](#decisions-of-record)): the progressions whose state is `active` at the moment the card opens, meaning started and not yet ended. Pending ones ("begins in…") and completed ones are left out. "Under way" is what the section says, and the card is not a schedule.

**Private ones are shown** ([decision 2](#decisions-of-record)). `public: false` hides a progression from *other characters* (the Host's introductions, the identity card). The home page is the operator's own view, and the operator wrote the entry. A private row carries a small `lock` icon with the tooltip "Private: only {name} is told of this."

**The row** (`qt-character-card-progression`):

- **Name**, wrapping. There is no truncation, the same reason as the model line.
- **Meter**: `qt-progress qt-progress-sm` with a `qt-progress-fill` at `percentClamped`. `role="progressbar"`, `aria-valuemin=0`, `aria-valuemax=100`, `aria-valuenow`, and `aria-label` = the progression's name.
- **Line under it** (`qt-text-xs qt-text-secondary`): `{remaining} to go`, followed by ` · {percent}%` when the entry's `percentageReport` is on, and ` · {quantity}` when it carries a quantity. Every piece comes from `progressionPlaceholders` (the engine's own strings), never formatted again in the component.
- **Tooltip** on the whole row: the neutral summary line (below), then `{start} → {end}` from the same placeholders. Those are wall-clock dates in the browser's zone, date only for day-or-coarser increments, as the engine already decides.

**Order and cap**: soonest end first, at most **three** rows. Beyond that, a fourth line reads "and N more under way". It links to the progressions card on the character's page: `characterPageHref(id, { section: 'details', anchor: 'progressions' })`.

**The clock.** `nowMs` is taken once, in state, when the card opens (the Aurora editor's rule: never `Date.now()` in render). The card does not tick. It is open for seconds, and the next opening reads the clock again.

**One door for the wording.** The engine gains `renderProgressionSummaryLine(p, d)`, which is the body of today's `renderPublicProgressionLine` (the pending, in-progress and complete wordings) with the two gates removed. `renderPublicProgressionLine` keeps the gates and calls it: `null` when the entry is private, or complete and `once`; otherwise `renderProgressionSummaryLine(p, d)`. Its output is byte-for-byte unchanged, and the existing engine tests hold that. The card's tooltip calls the new function, so the operator reads exactly the sentence another character would be shown for a public entry.

**Deep link to a card on the character page.** `characterPageHref` gains `anchor?: string`, written as `?anchor=<id>` rather than `#<id>`. A query parameter rides the workspace address the way `?section=` already does. A fragment may not survive the tab rebuilding its address. The Aurora route resolves `anchor` next to `section` and passes it to `CharacterPage` as `initialAnchor`, which seeds `pendingAnchor` so the existing effect reveals and scrolls to it on first render. The anchor is checked against `/^[a-z][a-z0-9-]{0,40}$/` and otherwise dropped.

## The payload

`lib/services/home-data.service.ts` adds two fields to each `HomepageCharacter` (`lib/services/home-data.types.ts`):

```ts
/** The groups the character belongs to, ordered by name. */
groups: GroupBadge[]
/** Progressions not yet complete when the payload was built (pending or active), keyed by id. The client keeps the `active` ones at the moment the card opens. */
progressions: Record<string, Progression>
```

**Groups.** Fetch in one pass, not one query per portrait:

1. `repos.groupCharacterMembers.findAll()`, joined to the 48 characters being sent.
2. The distinct `groupId`s, passed once to `repos.groups.findByIds(ids)`.
3. Each group mapped to `GroupBadge`, with `description` cut to an excerpt of at most 240 characters at a word boundary, followed by "…". The excerpt function lives beside the type (`groupDescriptionExcerpt`). The Aurora stats handler (`app/api/v1/characters/[id]/handlers/get.ts:458`) sends the same excerpt instead of the full description, because both surfaces read it only in a tooltip ([decision 4](#decisions-of-record)).

A degraded mount index gives `[]` and the page loads as before. A `debug` log records the membership count and group count. A group that fails to hydrate is dropped from the badges, with a `warn` naming the group id. It is never thrown.

**Progressions.** `parseProgressions(char.metadata, onIssue)`, where `onIssue` logs at `debug` with the character id, the same as `public-identity.ts`. Then entries whose `endTime` is still in the future are kept, so pending entries come along in case they begin while the page sits open. They are sent as the parsed `Progression` objects, because the card hands them straight to `deriveProgression` and `progressionPlaceholders`, which take the full type. The cost is bounded by the schema: at most 32 entries per character with 500-character text fields, and in practice none or a few.

`docs/developer/API.md`'s Home paragraph gains both fields. The response contract has no typed body for `/api/v1/system/home`, so there is nothing else to regenerate.

**Quick-hide** ([decision 3](#decisions-of-record)): no change. Quick-hide hides whole portraits by tag (`shouldHideByIds`), and a character still on the wall shows their badges and progressions. A group name or a progression name is no more revealing than the portrait itself.

## Classes and theme hooks

All in `app/styles/qt-components/_surfaces.css`, beside the card's existing rules. No new Tailwind classes in components (themes.md).

| Class | Hook surface | Within |
|---|---|---|
| `qt-model-badge-wrap` | `common` | — |
| `qt-group-badge`, `qt-group-badge-swatch`, `qt-group-badge-name` | `common` | — |
| `qt-character-card-groups` | `home` | `qt-character-card-popover` |
| `qt-character-card-progressions` (the list, with its "Under way" label) | `home` | `qt-character-card-popover` |
| `qt-character-card-progression` (one row) | `home` | `qt-character-card-progressions` |

- Each hook is `since: 3`, and `HOOK_CATALOGUE_VERSION` goes to 3.
- The `qt-character-card-popover` hook's description gains "groups, progressions under way".
- `qt-character-tags` (Aurora) keeps its hook. Its pills are now `qt-group-badge`s.
- Every new hook gets a specimen. The shell specimen's `CharacterCard` grows a long profile name, two group badges and two progression rows, one of them private, with invented names.
- Then run `npm run generate:theme-styled-by`, and run `npx tsx scripts/theme-snapshot.ts --check` to confirm that no resolved value of an existing hook moved.

## Keyboard and pointer

- **Tab order inside the card**: group badges, the "+N" badge (a link, so its tooltip can be read by keyboard), the "and N more" link, Resume, Open page. Progression rows are not focusable. Their tooltip is a convenience, and the meter's accessible name, value and the visible line under it carry everything the tooltip says except the dates.
- **Escape** while a badge has focus closes the card. The card's `onKeyDown` stops propagation before the tooltip's `document` listener sees it, and the tooltip closes because it unmounts with the card. One press closes both. A test holds this.
- **Pointer**: a tooltip opening over the card does not close it. The pointer is still on the badge inside the card, and tooltips here are not `interactive`. Moving onto a tooltip bubble that extends past the card leaves the card and closes it, which is today's rule for leaving the card.
- **Group badge accessible name**: the link's text, which is the group's name. The tooltip is not an accessible name (`Tooltip.tsx` header).

## Tests

- **`__tests__/unit/lib/services/home-data.service.test.ts`**
  - Each character gets their groups, ordered by name.
  - Exactly one `findAll` on memberships and one `findByIds`.
  - The description excerpt is capped at 240 characters at a word boundary.
  - A degraded membership repo gives `groups: []` and no throw.
  - `progressions` keeps pending and active entries, drops completed ones and malformed ones, and leaves the rest of `metadata` unsent.
- **`__tests__/unit/lib/progressions/engine.test.ts`**
  - `renderProgressionSummaryLine` renders private entries.
  - `renderPublicProgressionLine`'s existing cases pass unchanged.
- **`__tests__/unit/lib/characters/page-sections.test.ts`** (or the existing home of `characterPageHref` tests)
  - `anchor` is written as `?anchor=` and combined with `section`.
  - A malformed anchor is dropped on resolve.
- **`__tests__/unit/components/homepage/homepage-components.test.tsx`**, with a frozen clock:
  - A long profile name renders in full, with no `truncate` class and the `qt-model-badge-wrap` class present.
  - Hovering the model shows a `role="tooltip"` holding the full name, and there is no `title` attribute.
  - Group badges render as links to `/aurora/groups/<id>`. Hover shows the description in a Quilltap tooltip, and no badge has a `title`.
  - Seven groups give six badges and `+1`, which links to the character's page and whose tooltip names the seventh.
  - Of a pending, an active, a completed and a private-active entry, only the two active ones render, soonest end first, the private one with the lock.
  - Five active entries give three rows and "and 2 more under way", linking to `?section=details&anchor=progressions`.
  - One Escape from a focused badge closes the card and leaves no tooltip in `document.body`.
- **Aurora header test**: groups render through `GroupMembershipBadge`, and nothing in the header carries a `title` for a group.
- **Character stats handler test**: a group whose description runs past 240 characters comes back as the excerpt.
- **Specimen coverage** (`coverage.test.tsx`) passes with the new hooks.
- **Live check on V4test (:3005)**:
  - A character with a long profile name, three groups and two progressions, one private.
  - The card in a left column, a right column and the middle of a three-wide narrow wall, both above and below.
  - Then a theme with heavy popover styling, for contrast of the meter and the swatch.

## Documentation

- `help/homepage.md`, The Company: the card now shows the full model name, the character's groups (rest the pointer on one for its description, click to open the group), and what is under way with a meter and the time left, the private ones marked with a lock. "And N more" opens the character's progressions.
- `help/groups.md`: badges appear on the home page card as well as the character's page.
- `help/character-progressions.md`: the home page card lists the ones under way, private ones included, because only you see the home page.
- `docs/CHANGELOG.md`, plain voice.
- `docs/developer/API.md`: the Home paragraph.
- `docs/developer/features/ROADMAP.md`: an entry under Characters (Aurora), pointing here.

## Decisions of record

Confirmed by the operator on 2026-12-12.

1. **Which progressions count as current: `active` only.** Started and not yet ended. Completed entries with `onComplete: 'keep'`, which the character is still told about every turn ("complete; 3 days past due"), are left off the card, as are pending ones.
2. **Private progressions are shown on the card, with a lock.** `public` governs what other characters see. The home page is the operator's own view.
3. **Quick-hide: no change.** Hidden characters are already gone from the wall, and a character still on it shows their badges and progressions.
4. **Group descriptions are sent as a 240-character excerpt, to the home page and to Aurora alike.** The tooltip is the only reader on both surfaces.

## As built (2026-12-13)

Where the implementation departs from or adds to the design above:

- **The card measures against what can be seen, not only the window.** On the home tab the card sits inside the workspace pane's scroller, which clips it well inside the viewport, so `visibleBounds` intersects the viewport with every ancestor that clips overflow. When neither side of the portrait has room (a 380px card with 240px free on each side is common on a laptop), the card takes the side with more room and slides back over the portrait by the overrun through a second inline property, `--qt-character-card-nudge-y`.
- **The private lock's tooltip is the row's tooltip.** A tooltip on the lock inside the row's own tooltip would open two bubbles at once, so the row's tooltip leads with "Private: only {name} is told of this." The lock itself is decorative, with "Private:" as screen-reader text before the name.
- **`lock` is a new icon** (`lib/icons/registry.ts`, `public/images/icons/lock.svg`).
- **The "+N" badge is `qt-group-badge[data-overflow="true"]`.** `data-kind` already names other variants on the home page, and the hook lint holds a variant attribute to one value set per file.
- **The meter's track is outlined** (`inset` box-shadow in `--color-border`) on the card. `--qt-progress-track` is a registry token set to `--color-muted`, which is the popover's own colour in the default dark theme, so the track vanished. The theme's lever over the track colour is unchanged.
- **The anchor rides the tab payload** (`CharacterTabPayload.anchor`), in the `?open=` intent, the href-to-intent parser and the workspace address. `CharacterPage` serves it once per arrival (a sequence number), so a re-targeted tab with a new anchor scrolls again.
- Live-checked on V4test (:3005) with invented groups and progressions: a middle-column card on a phone-width wall, a desktop first-row card that had room on neither side, the group tooltip, and the deep link scrolling to the progressions card.

## Out of scope

- Moving `ProviderModelBadge`'s other callers from the native `title` to the Quilltap tooltip. The `tooltip` prop makes that a one-line change per caller, worth a pass of its own.
- A ticking meter while the card is open.
- Group badges or progressions anywhere else the character appears (the Salon's participant cards, the New Chat picker).
