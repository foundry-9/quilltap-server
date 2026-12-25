# Feature: The bridge — characters from one instance visit a chat in another

**Status:** Idea, opened 2026-12-19 for issue [#781](https://github.com/foundry-9/quilltap-server/issues/781). Not designed and not built. This is an opening spec: it fixes the vocabulary, records what the operator asked for, surveys the code the work would meet, proposes a shape, and lists the questions that must be answered before any phase starts. Nothing under [Design](#design-proposed) is decided until its question moves to [Decisions of record](#decisions-of-record).

The operator runs two Quilltap instances at once. They pick one or more characters in one instance and take them to a chat in the other. The chat lives in the instance being visited; the visitors keep everything that is theirs in the instance they came from. The two instances talk over an authenticated link, and each side tells the other only what it must.

This is a large change, on the scale of a release of its own, and may warrant a major version ([Q24](#open-questions)).

## Vocabulary

| Word | Meaning |
|---|---|
| **bridge** | The authenticated link between two running instances, and the feature as a whole. A working name ([Q25](#open-questions)). |
| **pairing** | The one-time set-up, done on both sides, after which two instances can open a bridge. |
| **host** | The instance where the chat lives. It owns the chat row, the transcript, turn order and the Salon. |
| **home** | The instance a visiting character belongs to. It owns the character's row and vault, memories, connection profile and keys. |
| **visitor** | A character from home, seated in a chat on the host. |
| **visit** | One visitor's stay in one host chat, from arrival to leaving. |
| **visitor card** | The outward facts about a visitor that home gives the host: what the room may see and what the host needs to seat them. |
| **grant** | What a host chat allows its visitors to do there (which host tools, which stores). |
| **footprint** | Anything of a visitor's own left in the host: a character row, a vault, a memory, a prompt, a key. The rule is that there is none. |

## What the operator asked for (2026-12-19)

The request, as given, is the starting point of record:

- Two concurrent instances interact: "you and a character from instance 1 decide to go over and interact in instance 2."
- One instance is the host. The other "merely provides the characters coming from the visiting instance with their own information." This could be an API bridge.
- Each side needs protection from revealing too much to the other, and the two must authenticate.
- A visiting character leaves no character footprint, memories or the like of its own in the host. Its memories and access are determined by what the chat allows the bridge to do, and by its own access to its home instance.

The flow:

1. The operator sets up the bridge on both sides.
2. The operator starts both instances.
3. The operator chooses characters from the visiting instance.
4. The operator enters the host instance with the visitors they chose.
5. The operator can play user-driven characters from both sides.
6. The host instance probably drives the Salon UI.

## Goals

- A visitor behaves in the host chat as themselves: their own identity, voice, memories and model.
- Nothing private to a visitor is stored in the host, and nothing private to the host leaves it except what a seat in that chat would be shown anyway.
- Neither instance can be driven by anything that has not paired with it, and a paired instance can do only what the bridge protocol names.
- A visitor remembers the visit at home, the way they would remember a chat there.
- The operator works in one Salon, on the host.
- A chat with visitors still reads correctly when the bridge is down or the pairing is gone.

## Out of scope (proposed)

Each is set aside for this effort, not ruled out for ever. The operator may move any of them in.

- **Two people.** One operator owns both instances. Two different people bridging their instances is a different trust model (consent, moderation, abuse) and a different product.
- **More than two instances** in one chat, and visitors from two homes at one table.
- **Moving or copying a character** between instances. That is export and import, which exists.
- **Syncing** data between instances.
- **Mail across the bridge.** Suparṇā delivering a letter to a character in another instance is a natural follow-up with its own design.
- **Visitors in an autonomous room, a help chat, a console or as a Carina answerer.** Ordinary Salon chats first ([Q22](#open-questions)).
- **A public relay or discovery service.** The two instances reach each other directly.
- **The desktop shell.** Whatever the shell needs in order to run two instances at once is its own contract.

## Known state (surveyed 2026-12-19)

Read from `main` at `e9abb2fc2`. Rule files read: [api-and-security.md](../rules/api-and-security.md), [salon-turn.md](../rules/salon-turn.md), [characters.md](../rules/characters.md), [memory.md](../rules/memory.md). This was a survey of the rules and schemas, not a trace of the turn code. Re-check each point before relying on it.

- **There is no login and no credential on any request.** The only gate is `checkRequestOrigin` (`lib/api/request-origin.ts`), called from `proxy.ts` and `lib/realtime/upgrade-auth.ts`: an unknown `Host` is refused, and a browser request must be same-origin. The server binds `127.0.0.1` unless `QUILLTAP_HOST` or `--host` says otherwise (`resolveBindAddress`). The rules say never to add a CORS header or a second origin check. A request from another server sends no `Origin` or `Sec-Fetch-Site`, so today any local process that knows the port can call the whole API. *Not verified by running it:* that a header-less request with a known `Host` passes.
- **Nothing in the code knows about another instance.** No peer, pairing or federation concept exists. `lib/auth/` holds only the single-user identity.
- **An instance is one data directory with one lock.** Two instances on one machine need two data directories and two ports. A second `next dev` from the same checkout is not possible, so the second instance in development is a built standalone or a second checkout.
- **A seat requires a local character.** `ChatParticipantBaseSchema` (`lib/schemas/chat.types.ts`) has `characterId: UUIDSchema`, "required for all participants". The outward door's own rule says mechanics stay on the real character: turn order, talkativeness, the connection profile, the identity stack, memory ownership, the wardrobe, the Inventory, Pascal's conditions and the vault all read `participant.characterId`. A visitor has no row for any of that to read.
- **The outward door already defines what a room may be told about a character.** `lib/characters/outward/` builds a branded `OutwardCharacter` (name, title, aliases, pronouns, age, public progressions, identity, description, physical description, portrait) for a named viewer (`seatViewer`, `ROOM_VIEWER`, `OPERATOR_VIEWER`). It is made only in `brand.ts` and has no vault pointer. This is close to what a visitor card must hold, and it is the existing answer to "what may the other side see".
- **Seats arrive through one door.** `castChat` casts, `seatArrival` / `seatArrivals` seat (chat start, add-participant and merge alike), `checkSeatRules` holds the seat rule (a played seat and an LLM seat in an ordinary chat). Seats are added and edited only through `?action=add-participant` / `update-participant`.
- **The operator's seat is decided in one place.** `isUserDrivenSeat` and `resolveOperatorFloor`; the model never answers as a seat the operator plays.
- **A turn's context has one builder,** `buildContext`, which reads the chat from the local database. Home has no chat row for a visit, so home cannot build a visitor's context today without something standing in for the chat.
- **Memory is keyed to local ids.** A memory row has `characterId` (the holder), optional `aboutCharacterId`, optional `chatId` and `sourceMessageId` (`lib/schemas/memory.types.ts`). Every AUTO memory enters through `admitCandidate`. Extraction names a turn's speakers through the outward cast (`ExtractionContext.castFor`). A host character's memory about a visitor has no local id to put in `aboutCharacterId`; a visitor's memory at home has no local chat or message to cite.
- **Realtime is a WebSocket bus** (`lib/realtime/`), gated by the same origin check.
- **Secrets have an owner.** Saquel Ytzama holds API keys encrypted in the instance's database. A pairing secret belongs there.
- **Server-side fetches of supplied URLs go through `safeFetch`,** which refuses private addresses unless told otherwise. A bridge to `127.0.0.1` or a LAN address is exactly what it refuses by default; provider calls are exempt, and the bridge would need a stated exemption of its own, not a quiet `allowPrivate`.
- **Job handlers run in a forked child, and the parent is the only database writer.** Anything the bridge does from a job (home-side memory extraction for a visit) follows that rule.

## Design (proposed)

Everything here is a proposal for the spec sessions to confirm or replace. The largest choice is [Q1](#open-questions); most of the rest follows from it.

### Who runs a visitor's turn

Two shapes fit the request.

**A. Home runs the turn (proposed).** When it is a visitor's turn, the host sends home the part of the room that seat may see. Home builds the prompt from the visitor's own identity stack, system prompt and recalled memories, calls the visitor's own connection profile with its own key, and streams the reply back. The host records the line. The visitor's private fields, memories, prompt and key never leave home, and the host's LLM logs never hold them, so the no-footprint rule holds by construction. The cost is that home needs a stand-in for the chat to build context from, and host-side tools must be called across the bridge.

**B. Home supplies, the host runs the turn.** The host asks home for the visitor's prompt material and recall results, assembles the prompt itself and calls a model. This is the closer reading of "merely provides the characters … with their own information" and it reuses the host's turn code whole. But the visitor's private fields and memories pass through the host's prompt, LLM logs and context cache, which is the footprint and the over-sharing the request rules out, and it leaves open whose model and key are used.

The rest of this section assumes A.

### Rules the design must keep

1. **No footprint.** The host never creates a character row, vault, memory, prompt file or key for a visitor. A grep-test or schema test holds it.
2. **The outward door is the border, in both directions.** What home tells the host about a visitor is an outward view of that character. What the host tells home about its room is what `seatViewer` would give that seat. No second definition of "what may be shown".
3. **One gate for bridge traffic.** One function decides whether a bridge request is accepted, as `checkRequestOrigin` does for browsers. The bridge does not loosen the browser gate and adds no CORS header.
4. **The bridge is a named protocol, not the API.** A paired instance can call only the bridge's own operations. Pairing never grants the other side the general `/api/v1/` surface.
5. **Off until paired.** With no pairing, the bridge endpoints refuse everything and the instance behaves as it does today.
6. **Each side judges for itself.** The host decides what a visitor may do in its chat (the grant). Home decides which characters may travel and what of them is shown. Neither trusts the other's claim about its own permissions.
7. **A chat with visitors outlives the bridge.** Reading, exporting and backing up the host chat never needs home to be reachable.

### Pairing and the gate

- A new settings surface on both sides (The Foundry; secrets through Saquel Ytzama). One side creates a pairing and shows a code; the operator enters it on the other. The result is a secret each side stores encrypted, the other side's address, and a name for it.
- Every bridge request is authenticated with that secret (a signature over the request with a timestamp and a nonce, or a mutually authenticated channel; [Q4](#open-questions)), and both sides state a protocol version at the handshake. A mismatch refuses the bridge with a sentence the operator can act on.
- The proposal is one long-lived connection carrying calls in both directions, opened by one side, so that only one instance needs to be reachable by the other ([Q5](#open-questions)).
- Same machine first (`127.0.0.1`, two ports). A bridge between two machines needs transport encryption and is a later phase ([Q3](#open-questions)).
- Bridge operations live under `/api/v1/bridge` (or a WebSocket path beside the realtime bus), declared in the contract registry like any route, behind the bridge gate instead of the browser gate.
- Pairing can be revoked from either side, and revoking ends any visit in progress.
- Each side keeps a log of what crossed the bridge, readable by the operator ([Q21](#open-questions)).

### The visitor card

Home offers a roster: the characters the operator has allowed to travel ([Q6](#open-questions)). For each, a visitor card:

- the outward view (name, aliases, pronouns, age, identity, description, physical description, portrait bytes);
- what the host's mechanics need and cannot get from a row: talkativeness, the kind (roleplay or assistant), whether an operator may play them, and an opaque visitor id that is stable for the pairing;
- nothing else: no personality, manifesto, system prompt, title, memory, wardrobe catalogue, vault path or profile.

The host stores the card on the seat as a snapshot, so the transcript renders (name and avatar) after the visit and without the bridge. Whether that snapshot counts as footprint is [Q7](#open-questions); the proposal is that it does not, being the same outward facts the transcript already records line by line.

### The visitor seat

- A new seat kind on the host, beside the character seat: it carries the pairing, the visitor id and the card instead of a `characterId`. Every reader that takes `participant.characterId` for mechanics must be found and given an answer for a visitor seat: skip, read the card, or ask home. That inventory is the first real task of the design and probably the largest ([Q8](#open-questions)).
- Visitor seats arrive through `seatArrival`, are added through `add-participant`, and count as LLM seats or played seats under `checkSeatRules` unchanged.
- The operator may play a visitor. `isUserDrivenSeat` already decides this by seat id, so a played visitor needs no model call; home is still told what the visitor said and saw, so the visit is remembered ([Q14](#open-questions)).
- Leaving ends the visit: the seat is marked gone as any removed seat is, and its lines stay in the transcript under the name they were spoken under.

### A visitor's turn

1. The host's turn code picks the visitor seat as it would any seat.
2. The host sends home a turn request: the visit id, the new transcript lines since the last request as that seat may see them (whispers and targeted messages filtered as for any seat), the outward cast, the scene, and the tools the grant offers.
3. Home builds the prompt. It needs a stand-in for the chat: the proposal is a **visit record** at home holding the transcript as received ([Q10](#open-questions)), which `buildContext` reads through a door of its own instead of a second builder.
4. Home calls the visitor's profile and streams frames back. The host relays them to the Salon as `StreamFrame`s and records the finished line. Stall and time budgets apply on both legs.
5. The host's own post-turn work (its characters' memory extraction, titles, scene state) runs as usual. Home runs the visitor's memory extraction against the visit record.

What must be decided here: which side's Concierge setting governs the visitor's call ([Q16](#open-questions)), where the cost is shown ([Q17](#open-questions)), and what a failed or refused home call looks like in the host Salon (proposed: the same as a provider failure on a local seat, with the bridge named).

### Tools and access

A visitor's tools come from two places, and the model sees one list.

- **Home tools** act on what is the visitor's own: memory search, their vault, their mail. Home runs them. Whether a visitor away from home may use all of them is home's choice ([Q12](#open-questions)).
- **Host tools** act on the host chat and what it grants: the chat's documents, a granted store, dice, the scene. The host sends their schemas in the turn request; when home's model calls one, home sends the call back across the bridge and the host runs it as that seat and returns the result. The host judges every call against the grant; a call outside it is refused on the host whatever home says.
- **The grant** is set per chat by the operator, with a default for new visits. The proposal is a short list of switches (read the chat's documents, write them, named stores, Pascal's tools, image tools) and a conservative default ([Q11](#open-questions)).
- Tools that need a local character on the host (the wardrobe, the Inventory, conditions) are off for visitors until designed ([Q13](#open-questions)).

### Memory

- **The visitor's memories are home's.** Extraction runs at home over the visit record and enters through `admitCandidate`. Rows need a source that is not a local chat or message ([Q10](#open-questions)).
- **Recall for a visitor's turn happens at home**, over home's index, with the room's recent lines as the query.
- **Host characters remember the visitor.** They met someone, and forgetting them would be wrong. But `aboutCharacterId` has nothing to name. The proposal is that these memories are written with no `aboutCharacterId` and the visitor named in the text, and that the name roster and speaker names treat a visitor seat like any seat ([Q9](#open-questions)).
- **Home characters who stayed behind learn nothing** unless the visitor tells them later, as with any chat they were not in.
- Scene closing and the running history on each side need an answer for a visit ([Q15](#open-questions)).

### What each side reveals

| Crosses to the host | Stays at home |
|---|---|
| The visitor card | Personality, manifesto, system prompts, title |
| The visitor's spoken lines and tool calls on host tools | Memories and recall results |
| Whether home is reachable | The connection profile, model name and key ([Q17](#open-questions)) |
| | Every other character, chat, store and setting |

| Crosses to home | Stays on the host |
|---|---|
| The transcript as the visitor's seat may see it | Whispers and targeted messages not meant for that seat |
| The outward view of the others present | The other characters' private fields, memories and prompts |
| The scene, and results of granted tool calls | Every store and file outside the grant |
| | Every other chat, character and setting |

### The Salon and the rest of the UI

- The host's Salon is the only place the chat is driven. A visitor's bubble is marked as a visitor, with the home instance's name.
- The host's New Chat dialog and Participants panel list the roster from each open bridge beside local characters.
- Home shows the bridge's state and which characters are away, and offers the visit record to read. Whether an away character can also be used in a home chat at the same time is [Q18](#open-questions).
- Both sides show bridge status somewhere always visible while a bridge is open.
- User-facing text takes the house voice; the help pages and CHANGELOG are plain, as always.

### Data, export and backup

- **Host:** a pairings table (or settings rows) with an encrypted secret; the visitor seat kind and its card on the chat; a grant on the chat. Chat export, import and backup must carry visitor seats and cards so a restored chat still reads. A pairing secret is not exported; whether pairings are backed up is [Q19](#open-questions).
- **Home:** the same pairings data; the travel roster; visit records.
- Migrations, DDL.md, the export schema and the schema bootstrap snapshot all change. A new table has no `userId`.

## Phases (a first cut)

Each phase stands on its own with tests, help pages and a CHANGELOG entry. The order will change once Q1 and Q8 are answered.

0. **Answer the open questions** and write the bridge protocol as a document: operations, payload schemas, versioning, errors.
1. **Pairing and the gate.** Settings on both sides, the secret, the handshake, status, revoking, the bridge log. No effect on any chat.
2. **The roster and the visitor card.** Home marks who may travel; the host lists them. Read-only.
3. **The visitor seat, played by the operator only.** The seat kind, casting, rendering, export and backup, the inventory of `characterId` readers. No remote model call yet, so the footprint rule and the UI are proved before turns cross the bridge.
4. **Remote turns.** The turn request, the visit record at home, streaming back, failure and time budgets.
5. **Memory at home.** Recall in a visitor's turn; extraction after it. Host characters' memories of visitors.
6. **The grant and host tools across the bridge.**
7. **Lifecycle.** Leaving, home going away mid-visit, resuming a visit, revoking mid-visit, the Almanack, help pages for the whole feature.
8. **Two machines.** Transport encryption, addresses beyond loopback, and whatever hardening the review asks for.

## Tests and verification

- Unit tests for the bridge gate: unpaired, wrong secret, replayed request, stale timestamp, version mismatch, an operation outside the protocol.
- A test that pairing does not open `/api/v1/` to the paired side, and that the browser gate is unchanged.
- A footprint test: after a scripted visit, the host has no character row, vault, memory, prompt or key for the visitor, and its LLM logs hold no visitor prompt.
- A border test in each direction: the payloads are built only from outward views; a private field put in a fixture never appears in a bridge payload.
- A grep-test for each new door (the gate, the card builder, the seat-kind reader).
- Export, import and backup round trips of a chat with a visitor seat, with the bridge absent on restore.
- An integration test with two real instances on two ports and two data directories, in CI if it can be made reliable.
- By hand: V4test as one side and a second scratch instance as the other (a built standalone, since one checkout runs one `next dev`), walking the six-step flow, then stopping home mid-visit.

## Open questions

For the operator, to be answered when the spec is worked through. Each answer moves to Decisions of record with its date.

**Shape**

1. **Who runs a visitor's turn: home (A) or the host (B)?** A keeps private material at home and uses home's model and key; B reuses the host's turn code and matches "merely provides … their own information" more literally. Is A acceptable, or is there a reason the host should make the call?
2. **Is this only ever one operator with two instances?** If two people might bridge later, several choices here (consent, moderation, what a card shows) should be made with that in mind now.
3. **Same machine only at first, or two machines from the start?** Loopback needs no transport encryption; a LAN or the internet does, plus a bind address that is not loopback.
4. **How should the two authenticate?** A pairing code that yields a shared secret, a key pair per instance, or something tied to the instance's existing passphrase or pepper?
5. **Which side connects to which?** One long-lived connection opened by the visiting side, or each side calling the other's HTTP endpoints (both must then be reachable)?

**Visitors and seats**

6. **Which characters may travel?** Any character once a bridge is open, or only those the operator marks at home? Is there a per-character setting for what their card shows?
7. **Does the card snapshot on the host chat count as footprint?** The transcript needs a name and an avatar after the visit. Is a stored portrait acceptable, or should the avatar fall back to a placeholder when home is not reachable?
8. **What does each host subsystem do for a seat with no local character?** Turn order and talkativeness, the wardrobe and outfit announcements, the Inventory, Pascal's conditions, avatars and the avatar timeline, story backgrounds that paint the cast, disguises, progressions, the name roster, standing facts, Inform. For each: off, read from the card, or ask home.
9. **How should a host character's memory of a visitor be recorded,** given `aboutCharacterId` has no local id to hold? Text only, or a new "about a visitor" reference that survives the visit?
10. **What does home keep of a visit?** A full copy of the transcript the visitor saw (so home can build context, extract memories, and let the operator reread it), only a rolling window, or nothing but the memories? A copy means host content is stored at home.
11. **What can a chat grant, and what is the default?** Which host tools and stores may a visitor reach, and does a new visit start with nothing, with read-only access to the chat's own documents, or with what a local seat would get?
12. **May a visitor use its home tools while away?** Its own vault, mail, projects and stores at home, its terminal, web search. All, none, or a list the operator sets at home?
13. **Do a visitor's outfit and belongings travel?** Does the card carry what they are wearing (so the host's images and descriptions are right), and can they change clothes or hand an object to a host character?
14. **When the operator plays a visitor, is the visit still remembered at home,** as a played character's chats are?
15. **How do scene closing and the running history treat a visit,** on each side?
16. **Whose Concierge setting governs a visitor's model call:** the host chat's mode, home's, or the stricter of the two? What happens when home's provider refuses?
17. **Where are a visitor's tokens and cost shown,** and may the host be told the visitor's model name (the LLM Inspector shows it for local seats)?

**Lifecycle**

18. **Can a character be in a home chat while visiting?** Two conversations at once could write conflicting memories; a local character can already be in two chats, so perhaps this is no different.
19. **Are pairings and visit records included in backups and exports?** A restored instance with a stale secret should fail safely.
20. **What happens when home goes away mid-visit?** The seat steps away and returns when the bridge reopens, or the visit ends?
21. **How much of what crosses the bridge is logged,** where, and for how long?
22. **Visitors in autonomous rooms, multi-visitor chats from one home, and host characters whispering to a visitor:** which are in the first release?
23. **Can a host chat with visitors be continued, merged or forked** like any chat, and what becomes of the visitor seats?

**Project**

24. **Is this a major version?** It adds the first authenticated surface and the first seat without a local character.
25. **What is it called?** "The bridge" is a working name. The house names suggest something with more character.
26. **Does the desktop shell need to run two instances at once,** and is that in this effort?

## Decisions of record

None yet. Choices made in writing this that the operator may overrule, each before Phase 0 ends:

- **Home runs the visitor's turn** (shape A), because it is the only shape in which private material never reaches the host.
- **One operator, two instances, same machine first.** It keeps the trust model small enough to design once.
- **The outward door is the border.** It already exists, is branded, and is test-held; a second definition would drift.
- **Operator-played visitors before remote turns** (Phase 3 before 4), so the seat kind is proved without the network in the way.
