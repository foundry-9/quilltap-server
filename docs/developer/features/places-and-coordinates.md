# Feature: Places and coordinates — one way to say where anything is

**Status:** Designed 2026-12-16 for 4.20-dev. Not built. The operator answered every open question the same day; the answers are the [decisions of record](#decisions-of-record) at the end.

This is the first step toward maps, location and movement ([ROADMAP](ROADMAP.md), *Tabletop play*). It defines one coordinate system that anything can use — a star in a galaxy, a planet, a house at a street address, a building in that house's grounds, a room, a chair in the room, a square in a dungeon — and lets an Atlas entry or a scenario that *is* a place record where it is and what its own origin is.

The idea the whole design rests on is that **every position is relative to something**. A room has an origin. The grounds have an origin. A position inside the room is an offset from the room's origin; the room's origin is an offset from the building's; the building's is an offset from the grounds'; the grounds sit at a latitude and longitude. Follow the chain upward and any two things that share an ancestor can be compared.

## Vocabulary

| Word | Meaning |
|---|---|
| **position** | Where one thing is: two numbers, a flag saying how to read them, the thing they are measured from, and optional extras. A value, not a record; anything may hold one. |
| **absolute** | A position given as latitude and longitude on a globe. |
| **relative** | A position given as `x`, `y` from the origin of a named place. |
| **origin** | The point a place calls 0,0. Positions inside the place are measured from it. |
| **frame** | What a place declares about its own origin: flat or globe, the unit, the rotation, and a note saying what spot 0,0 is. |
| **place** | Anything that carries a `place` block: a position, a frame, or both. In this step, an Atlas entry or a scenario. |
| **chain** | The list of places from a position up through each origin to a place that has no position of its own (a **root**). |
| **globe** | A frame whose surface is addressed by latitude and longitude. Earth is built in; a fictional world is an Atlas entry. |
| **extras** | The optional object on a position: timeline, heights, `z`, velocity. |
| **comparable** | Two positions are comparable when their chains meet and their timelines do not disagree. Only comparable positions have a distance. |

## What is wanted

- One position type that works at every scale, from a galaxy to a tabletop.
- A flag for absolute or relative, and a way to say what 0,0 is.
- An extras object in which every property is optional: timeline, height above sea level, height above ground, `z`, velocity.
- Atlas entries and scenarios that are places can say where they are, relative to something else, *if they can*. Nothing is required. A place with only a frame, only a position, or neither is valid.
- A pure library that walks a chain, converts a position into an ancestor's frame, and says how far apart two positions are or why they cannot be compared.

## Out of scope

Each of these is later work that this spec is meant to make possible, not part of it.

- Drawing a map, or any picture of a place.
- Where a character or an object *is* during a chat (whereabouts as chat state), and movement.
- Any `place_*` tool for a character, and any prompt text. No model is told a position in this step, beyond what a document tool already shows of a file's frontmatter.
- Pathfinding, line of sight, walls, doors, regions, areas or shapes. A place is a point with an origin; it has no extent.
- Pascal conditions or effects that read a position.
- Composing velocities up a chain (a person walking on a moving train). Velocity is stored and shown, not summed.
- Calendars and time. `timeline` is a label, not a clock.
- A place block on a project, a group or a character.

## Known state (surveyed 2026-12-16)

Read from `main` at `f832827e6`. Re-check each before relying on it.

- **Nothing in the code records a location.** The only "timeline" tables are per-chat ledgers of something else (`chat_avatar_timeline`, `chat_disguise_timeline`, `chat_wardrobe_history`). The word has no world-building meaning in the code yet.
- **The Atlas** is one `.md` per entry in a tier's `Atlas/` folder. `AtlasEntrySchema` (`lib/schemas/atlas.types.ts`) is `.strict()`, and `ATLAS_FRONTMATTER_KEYS` is derived from its shape, so a new field added to the schema becomes a frontmatter key without a second list. Optional fields (`emoji`, `svg`) are written to frontmatter only when set. Writes go through `lib/atlas/item-mutations.ts` and `lib/atlas/vault-writes.ts`; the rules are in [item-families.md](../rules/item-families.md#the-atlas). There is a free-form `metadata` record, used today for `metadata.sillyTavern`.
- **Scenarios** are files in a tier's `Scenarios/` folder, read through `resolveScenarioLocation` (`lib/scenarios/location.ts`). The store tiers (General, project, group) are written through `StoreScenarioLocation`; a character's scenarios are written through the characters repository. `ParsedScenario` carries `id`, `name`, `description`, `body` and flags. *Not surveyed:* the two parsers (`parseScenarioDoc`, `parseScenarioFile`) and the character-tier writer; Phase 3 starts by reading them.
- **No database table is expected to change.** Both carriers are files in document stores. Phase 3 confirms this for character-tier scenarios.
- **The roadmap** lists Maps under *Tabletop play* with no design.

## Design

### The position

A position is a discriminated union on `mode`. Latitude and longitude are named fields, never `x` and `y`, so the two cannot be swapped by accident.

```ts
type Position =
  | { mode: 'absolute'; lat: number; lon: number; globe?: PlaceRef; extras?: PositionExtras }
  | { mode: 'relative'; x: number; y: number; origin: PlaceRef; extras?: PositionExtras };

type PlaceRef = { kind: 'atlas' | 'scenario'; id: string };  // the carrier's id (a UUID)
```

- **Absolute.** `lat` is degrees north (−90 to 90), `lon` degrees east (−180 to 180; a write normalises a value outside that range by wrapping). `globe` names the place whose frame is a globe. Omitted, the globe is **Earth**: the built-in root, WGS84 latitude and longitude, mean radius 6,371,008.8 m, unit metres. Earth needs no Atlas entry.
- **Relative.** `x` and `y` are offsets from the origin of the place `origin` names, in that place's unit and along that place's axes. The origin itself is 0,0. `origin` is required: a relative position that does not say what it is relative to is refused on write.

### The extras

Every property is optional, and the object itself is optional.

```ts
type PositionExtras = {
  timeline?: string;            // free text, 1–200 characters, trimmed
  altitude?: number;            // height above sea level (or the globe's datum)
  heightAboveGround?: number;   // height above the ground at that spot
  z?: number;                   // distance off the frame's plane, for frames with no ground
  velocity?: { x: number; y: number; z?: number };  // per second
};
```

- **Units.** `altitude`, `heightAboveGround`, `z` and `velocity` are in the unit of the frame the position is in: the origin's unit for a relative position, the globe's unit for an absolute one (metres on Earth). Velocity is that unit **per second**, always; display converts to miles per hour and the like.
- **Axes of velocity.** For a relative position, along the origin's axes. For an absolute one, `x` is east, `y` is north and `z` is up.
- **Three heights, one per situation.** `altitude` and `heightAboveGround` are for a place with ground under it; they may both be set and are not checked against each other. `z` is for a frame with no ground or sea level, such as a star relative to a galactic centre. Nothing forbids setting all three. The math in this step uses only `z` (see [Distance](#distance)); the other two are recorded and shown.
- **Timeline.** A label such as `1926` or `the Ashfall years`. Compared with `foldName`, so case and accents do not split one timeline into two. A position with no timeline takes the nearest one set above it in its chain. See [Comparable](#comparable).

### The frame

A place that has an inside declares a frame. This is the "some way to say what 0,0 is".

```ts
type Frame = {
  kind: 'plane' | 'globe';
  unit: BuiltInUnit | { name: string; metres: number };
  rotation?: number;    // plane only; degrees, default 0
  radius?: number;      // globe only; required there; in `unit`
  originNote?: string;  // what spot 0,0 is, in words; up to 500 characters
};

type BuiltInUnit = 'm' | 'km' | 'ft' | 'mi' | 'au' | 'ly' | 'pc';
```

- **Axes.** In a plane frame, +y is "up the page" and +x is 90° clockwise from it; +z is up. Unrotated, +y is the parent's +y, and when the parent is a globe that is true north at the place's position, so +x is east.
- **Rotation.** Degrees clockwise from the parent's +y to this frame's +y. A house set 30° askew on its grounds has `rotation: 30`. Rotation needs a parent; on a root it is stored and has no effect.
- **Unit.** One unit per frame, for both axes and for the extras of positions inside it. The built-in units convert to metres from a table in the library. A custom unit names itself and its length in metres: `{ name: 'square', metres: 1.524 }` for a 5 ft grid, `{ name: 'league', metres: 4828.032 }`. `metres` must be a positive finite number.
- **Globe.** `kind: 'globe'` makes the place a body whose surface takes absolute positions. `radius` is required and is used for great-circle distance. A globe's centre is its origin.
- **`originNote`.** Words for the person reading: "the threshold of the front door", "the centre of the fountain". The math never reads it.

### The place block

A carrier holds one optional field:

```ts
type Place = { position?: Position; frame?: Frame };
```

- `position` says where this place's origin is, in someone else's frame.
- `frame` says what this place's own origin means to the things inside it.
- A place with a position and no frame can be located but nothing can be relative to it. A place with a frame and no position is a **root**: things can be measured inside it, and it cannot be related to anything outside. An empty block is stored as absent.

A relative position whose `origin` has no frame is refused on write (`ORIGIN_HAS_NO_FRAME`): there would be no unit to read `x` and `y` in.

### A worked example

All names are invented.

```yaml
# Atlas/Marrowby House.md — a house at a real address
place:
  position: { mode: absolute, lat: 44.2601, lon: -72.5754, extras: { timeline: "1926", altitude: 182 } }
  frame: { kind: plane, unit: ft, originNote: "the sundial on the south lawn" }

# Atlas/The Orangery.md — a building in the grounds, set askew
place:
  position: { mode: relative, x: 140, y: -60, origin: { kind: atlas, id: <Marrowby House> } }
  frame: { kind: plane, unit: ft, rotation: 30, originNote: "the inside corner by the garden door" }

# Scenarios/Tea among the lemons.md — a scene at a table inside it
place:
  position: { mode: relative, x: 12, y: 20, origin: { kind: atlas, id: <The Orangery> } }
```

The scenario's timeline is `1926`, inherited through the Orangery from the house. Its distance from the sundial is found by turning (12, 20) through 30°, adding (140, −60), and measuring.

The same shapes cover the other end of the scale:

```yaml
# Atlas/Galactic Centre.md — a root
place: { frame: { kind: plane, unit: ly } }

# Atlas/Ombra.md — a star
place:
  position: { mode: relative, x: 8100, y: -2300, origin: { kind: atlas, id: <Galactic Centre> }, extras: { z: 45 } }
  frame: { kind: plane, unit: au, originNote: "the centre of the star" }

# Atlas/Tessaly.md — a planet, and a globe
place:
  position: { mode: relative, x: 1.4, y: 0, origin: { kind: atlas, id: <Ombra> }, extras: { velocity: { x: 0, y: 1.6e-7 } } }
  frame: { kind: globe, unit: km, radius: 5900 }

# Atlas/Port Vesper.md — a city on Tessaly
place:
  position: { mode: absolute, lat: 12.5, lon: 101.0, globe: { kind: atlas, id: <Tessaly> } }
  frame: { kind: plane, unit: m, originNote: "the harbour light" }
```

### The library: `lib/places/`

One new directory owns every decision about a position. It is pure: no database, no document store, no `fetch`. It is safe to import from client code, and the editors use it for live read-outs.

| Function | What it decides |
|---|---|
| `PositionSchema`, `FrameSchema`, `PlaceSchema` (`lib/schemas/place.types.ts`) | The shapes above, with the bounds. The only definitions; carriers import them. |
| `unitToMetres(unit)` | The length of a unit. The one unit table. |
| `resolveChain(start, lookup)` | The chain from a position or a place to its root, or why it stopped. |
| `toAncestor(position, ancestor, lookup)` | The position restated in an ancestor's frame. |
| `relate(a, b, lookup)` | Whether two positions are comparable, and if so the distance in metres and the bearing. |
| `effectiveTimeline(position, lookup)` | The nearest timeline at or above a position. |
| `validatePlaceWrite(carrier, place, lookup)` | The write guard: reach, missing frame, cycle. |
| `formatPosition(position, lookup)` | One line of plain text for display. |

`lookup` is a `PlaceLookup`: `(ref: PlaceRef) => Promise<Place | null | 'unreadable'>`. The library never finds a place itself. The server binding (`lib/places/server-lookup.ts`) resolves an `atlas` ref through the Atlas's readers and a `scenario` ref through `lookupScenarioRef`, by id, memoised for one call. The editors pass a lookup over the entries they already hold.

**Chain rules.**

- A chain ends at a root (a place with no position), at Earth, or at a stop: `missing` (the ref resolves to nothing), `unreadable` (its store could not be read; never treated as missing), `no-frame`, `cycle`, or `too-deep`.
- The depth cap is 32 places. A real chain is a handful.
- A cycle cannot be written (see the guard) but can appear in hand-edited files; a read reports it as a stop and never loops.

**Converting upward.** One step from a child frame to its parent:

- *Plane in plane.* Rotate (`x`, `y`) by the child's `rotation`, scale by the ratio of the units, add the child's own position. `z` scales and adds the same way, treating an unset `z` as 0.
- *Plane on a globe.* The child's plane is the tangent plane at its `lat`, `lon`. An offset becomes a distance and a bearing from that point, and the destination is found on the sphere with the globe's radius. This is accurate for places up to roughly a hundred kilometres across and degrades beyond; the result carries `approximate: true` past that size. A spherical Earth is used throughout, not the WGS84 ellipsoid, which is an error of at most about 0.5%.
- *Globe in anything.* A point on a globe's surface, seen from the globe's parent, is taken to be at the globe's centre, because nothing records which way the globe is turned. The error is at most one radius, and the result carries `approximate: true`.

**Distance.** `relate` finds the nearest place both chains pass through and restates both positions in its frame.

- In a plane: straight-line distance over `x`, `y` and `z`, converted to metres. Bearing is degrees clockwise from that frame's +y.
- On one globe: great-circle distance by the haversine formula, and the initial bearing from true north.
- `altitude` and `heightAboveGround` do not enter the distance in this step. Two rooms one above the other are zero apart unless they are given `z`. This is deliberate: mixing a height above the sea with a height above a floor needs terrain, which is not modelled.

The result is `{ comparable: true, metres, bearing, frame, approximate }` or `{ comparable: false, reason }`.

### Comparable

`relate` answers `comparable: false` with one of:

| Reason | When |
|---|---|
| `no-common-frame` | The chains never meet: two roots, or Earth and a fictional world with no link. |
| `timeline` | Both positions have an effective timeline and they differ. |
| `broken-chain` | A chain stopped on `missing`, `no-frame`, `cycle` or `too-deep` before reaching the common place. |
| `unreadable` | A chain stopped on a store that could not be read. Callers must not treat this as "not comparable for good". |

A position with no effective timeline is comparable with any timeline. Not comparable is an ordinary answer, never an error or a log at warn level.

### Carriers

**Where the block is stored.** A carrier kept as a Markdown file stores `place` in its frontmatter. A carrier already stored as JSON gets `place` as one more key in that JSON. No carrier gets a new file, table or column for it. Both carriers in this step are Markdown; the rule is stated for the ones that follow.

**Atlas entries.** `AtlasEntrySchema` gains `place: PlaceSchema.nullable().default(null)`. It is a frontmatter key, written only when set, like `emoji`. `atlasEntryFieldsSchema` accepts it, so the ordinary create and update doors (`lib/atlas/item-mutations.ts`) carry it; there is no separate place route. `validatePlaceWrite` runs inside those doors.

**Scenarios.** A scenario file gains the same `place` frontmatter key, read by both scenario parsers and exposed on `ParsedScenario`. Store-tier scenarios are written through `StoreScenarioLocation.create` / `update`; character-tier scenarios through the characters repository, as today. `chats.scenarioText` is unchanged: starting a chat from a scenario copies no position anywhere in this step.

**The write guard.** `validatePlaceWrite` refuses, with an `ItemRefusal` mapped to a 400:

| Code | When |
|---|---|
| `INVALID_SHAPE` | The block fails `PlaceSchema`. |
| `ORIGIN_NOT_FOUND` | `origin` or `globe` resolves to nothing. |
| `ORIGIN_HAS_NO_FRAME` | The origin has no frame; or `globe` names a place whose frame is not a globe; or `origin` names one whose frame is a globe (use an absolute position there). |
| `ORIGIN_OUT_OF_REACH` | The origin lives in a tier the carrier's tier cannot reach. |
| `PLACE_CYCLE` | The origin's chain passes through the carrier itself. |

**Reach.** A carrier may be relative only to a place in its own tier or a broader one: a character's entry may use its groups', its project's and General's; a group's or project's may use General's; a General entry only General's. This is the Atlas pool's precedence read as a reach rule, and it guarantees that anything that can see a place can also see everything above it in its chain.

**When things move or go away.** References are by id, so a rename changes nothing. Nothing is rewritten on another carrier's behalf:

- Deleting or archiving an origin leaves its dependents as they are. Their chains stop on `missing` and the editor says so.
- A transfer to a narrower tier can leave dependents out of reach of their origin. They are kept as stored and read as `missing` from where the origin can no longer be seen.
- A duplicate or copy keeps the same `place` block; it sits at the same spot as the original, relative to the same origin.
- SillyTavern has no equivalent. A World Info export leaves `place` out, and an import never sets it.

### The editors

The Atlas entry editor and the scenario editor each gain a collapsed **Place** section, one shared component (`web/src/app/surfaces/places/place-fields.ts`), styled with `qt-*` classes.

- **Where it is.** A three-way choice: *Not recorded* / *Latitude and longitude* / *Relative to another place*. Latitude and longitude show two number fields and a globe picker that defaults to Earth. Relative shows an origin picker (the Atlas entries and scenarios in reach that have a frame), `x` and `y` labelled with the origin's unit, and the origin's note beneath, so the operator can see what 0,0 means.
- **More.** A disclosure with timeline, height above sea level, height above ground, `z` and velocity, each empty by default.
- **Its own origin.** A switch, *Things can be placed inside this*. On, it shows flat or globe, the unit (built-in list, or a name and a length in metres), rotation or radius, and the note.
- **Read-out.** One line under the section from `formatPosition`: the chain in words ("12, 20 ft from The Orangery · in Marrowby House · 44.2601° N, 72.5754° W · 1926"), or the reason the chain stops.

User-facing labels are written in the house voice when built. Server state goes through TanStack Query and the existing Atlas and scenario query keys; no new key family.

## What it touches

- **New:** `lib/schemas/place.types.ts`, `lib/places/` (math, guard, formatting, server lookup), `web/src/app/surfaces/places/place-fields.ts`.
- **Changed:** `lib/schemas/atlas.types.ts`, `lib/atlas/item-mutations.ts`, the Atlas entry editor; the scenario parsers, `lib/scenarios/location.ts`, the character-tier scenario writer, the scenario editor.
- **Export, import, backup.** Both carriers are files in document stores and travel with them. Phase 2 and Phase 3 each confirm a round trip through export and import, and through a backup and restore, keeps `place` intact, including a ref whose origin is in the same archive.
- **Docs:** a *Places* section in [item-families.md](../rules/item-families.md) naming `lib/places/` as the one door; [API.md](../API.md) for the new field on the Atlas and scenario payloads; `help/` pages for the Atlas and for scenarios; `docs/CHANGELOG.md`; the roadmap's Maps line.
- **Logging:** debug logs on every server path through the guard and the server lookup, naming the carrier id, the stop reason and the chain depth, never coordinates at info level or above.
- **Not touched:** the database schema, the prompt, any tool, the Salon turn, Pascal, the image pipelines.

## Phases

Each phase lands by itself and leaves the app working.

1. **The types and the library.** `place.types.ts` and `lib/places/` with a full unit suite. Nothing stores a position yet.
2. **The Atlas carries a place.** The schema field, the guard in the mutation doors, the server lookup for `atlas` refs, the shared editor section in the Atlas entry editor, help and API docs, export and backup round trips.
3. **Scenarios carry a place.** Survey the two parsers and the character-tier writer first. Then the frontmatter key, the `scenario` ref in the server lookup, the editor section, help and docs.
4. **Rules and gate.** The *Places* section in `item-families.md` and a grep-test (`__tests__/unit/lib/places/chokepoints.test.ts`) that fails when unit conversion, haversine math or a walk over `origin` appears outside `lib/places/`.

## Tests

- **Schema.** Each shape accepts its minimal and its full form; rejects a relative position with no origin, `lat` beyond ±90, a non-finite number, a globe with no radius, a custom unit of zero length. `lon` wraps.
- **Chain.** Root, Earth, each stop reason, a cycle in hand-edited data, the depth cap, `unreadable` kept apart from `missing`.
- **Conversion.** Plane in plane with rotation at 0°, 30°, 90° and 180° and with mixed units (feet inside metres, AU inside light-years); the worked examples above as fixtures with hand-computed answers; plane on a globe against known city pairs within tolerance; `approximate` set where promised.
- **Distance.** Same frame, sibling frames, cousin frames, a point and its own ancestor, great-circle on Earth and on a globe of another radius, `z` included, heights ignored.
- **Timeline.** Inheritance down a chain, an override part-way, folded comparison, unset on one side.
- **Guard.** Each refusal code; reach for every pair of tiers; a cycle of length one, two and three.
- **Carriers.** An Atlas entry and a scenario each round-trip `place` through write and read; absent stays absent in the file; an invalid hand-edited block makes the entry read with `place: null` and a debug log, not a skipped entry.
- **Editor.** The three-way choice, the unit label following the origin, the read-out for a whole chain and for a broken one.
- **Live check** on the V4test instance: the house, orangery and scenario above, entered through the editors, with the read-out matching the hand-computed distance.

## Decisions of record

All from the operator, 2026-12-16.

1. **Positions are 2D with optional extras.** The extras object holds timeline, height above sea level, height above ground and velocity (`z` speed optional), every property optional. (The original brief.)
2. **Relativity is the core.** Every place may have an origin; a place says where it is relative to something else if it can. Atlas entries and scenarios are the first carriers. (The original brief.)
3. **Latitude and longitude are named fields.** An absolute position is `{ lat, lon }`, a relative one `{ x, y }`; the flag picks the shape.
4. **A third axis is an optional `z` in the extras**, for frames with no ground or sea level, beside the two heights.
5. **A frame declares its unit and its rotation.** Built-in units plus custom ones with a length in metres; rotation in degrees from the parent's north.
6. **`timeline` is a free-text name for now.** Different timelines are not comparable; unset inherits from the chain. It may become a reference later.
7. **Earth is the default globe.** A fictional world is an Atlas entry whose frame is a globe with a radius, and an absolute position names it.
8. **Scope of this step:** the types, the math, and place fields on carriers with an editor, export and import. No map drawing, whereabouts, tools or prompt text.
9. **Velocity is the frame's unit per second.** Display converts.
10. **Carriers are Atlas entries and scenarios.** Not projects, groups or characters.
11. **Storage follows the carrier.** Frontmatter for anything kept as Markdown; an extra key where the carrier is already JSON.

Choices made while writing, within those answers, and open to change before Phase 1: heights do not enter distance; a surface point seen from outside its globe is taken at the globe's centre; reach follows the Atlas tiers' precedence; deleting an origin does not cascade; the depth cap is 32; Earth is treated as a sphere.
