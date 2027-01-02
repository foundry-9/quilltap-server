# Refactor 5.1: the runbook

**Status:** In progress: 247 of 558 rows have landed; the last is S14.P32 (2027-01-02). Proposed 2026-12-28, written against `HEAD` = abc30168f (5.1.0-dev.0).

This is the order in which the [5.1 refactor set](refactor-5-1.md) is carried out. The seventeen specs hold 463 phases. Here they are one queue in 29 stages, each row with what it needs, what it closes and where it stops for the owner. This file is also the ledger: a row is marked here when it lands. How the job runs (briefing a subtask, checking its work, committing, when it stops) is in the [`/refactor-5-1`](../../../.claude/commands/refactor-5-1.md) command.

## 1. Starting the job

In a session opened on this repository, run `/refactor-5-1`. It reads this file, finds the first open row and begins. `/refactor-5-1 status` reports where the queue stands and changes nothing.

The job is one coordinator working one row at a time. Only one row changes the tree at any moment. Each row is handed to a subagent, its work is checked against the spec, and it is committed when its gate is green.

The owner asked for the whole runbook with no waiting (D12). So a stage begins with a short report and no pause: the stage's purpose, its open rows, the stops inside it, the choices that come due, and what the stage before it landed. The job waits only at the stops in [§5](#5-stops-for-the-owner) and in the cases the command lists. If a stop holds one row, the job goes on with the next row whose Needs are met.

A session can end at any point. The next `/refactor-5-1` resumes from this ledger.

## 2. Reading the queue

**A row is one phase of one spec.** `S3.P4` is spec 3, phase 4. The spec's §6 entry for that phase is the row's brief.

| | Spec | | Spec |
|---|---|---|---|
| S1 | [Reads and writes that report failure](refactor-5-1-strict-reads.md) | S10 | [Document acts shared by tools and routes](refactor-5-1-document-acts.md) |
| S2 | [Writes that change only what they mean to](refactor-5-1-atomic-writes.md) | S11 | [Ownership, cascades and replaces](refactor-5-1-ownership-and-deletes.md) |
| S3 | [The database layer: one transaction door](refactor-5-1-database-layer.md) | S12 | [How a reply ended, and one tool loop](refactor-5-1-replies-and-tool-loops.md) |
| S4 | [Jobs: where they run and how they commit](refactor-5-1-jobs.md) | S13 | [Reads at scale on one thread](refactor-5-1-reads-at-scale.md) |
| S5 | [The API layer: thin routes over shared operations](refactor-5-1-api-layer.md) | S14 | [Data that travels: backup, restore, import, export](refactor-5-1-transfer.md) |
| S6 | [Derived copies follow every writer](refactor-5-1-change-events.md) | S15 | [Start-up, instance state and plugins](refactor-5-1-startup-and-state.md) |
| S7 | [Chat doors: lines, seats, turns and the chat row](refactor-5-1-chat-doors.md) | S16 | [The CLI asks the server](refactor-5-1-cli.md) |
| S8 | [Document stores: one interface, one path type](refactor-5-1-store-volume.md) | S17 | [Gates and tests for the new foundation](refactor-5-1-gates-and-tests.md) |
| S9 | [Document stores: the index and its schema](refactor-5-1-store-index.md) |  |  |

**The order rule.** The next row is the first row, reading down the queue, that is not done and whose Needs are all done. A row that is waiting is passed over and picked up when its wait ends.

**Lanes.** Since 2026-12-28 (D16) rows are built side by side in lanes and land on `main` one at a time; [the command](../../../.claude/commands/refactor-5-1.md#lanes) says how. A row starts when its Needs have landed, and only one row of a spec is in flight at a time. Among the rows that are ready, the order is: rows that a chain of fifteen or more rows waits on, stage 1, the follow-up rows, then stages 2 and 3; none of them holds back a ready row of a later stage.

**Needs** lists the rows that must have landed first. A need on a row that was struck counts as met.

**Flags.**

| Flag | Meaning |
|---|---|
| `B` | Fixes a bug or changes something a user, an API caller or a CLI caller could notice. It needs its CHANGELOG entry, and help pages where a user will see it. |
| `M` | A migration or schema change. It runs on the next start of every instance on the build, the one behind the owner's dev server included. Before it lands it is run on the scratch instance and on a copy of a large instance, with row counts before and after (D18). |
| `P` | Changes plugins or the SDK. The bundles are rebuilt and committed with it, and an SDK change has its version bumped. |
| `C` | Changes the CLI package or a file generated for it. |
| `W` | Changes the Angular app. The web build and its specs join the row's gate. |
| `n` | A neutral refactor. It edits no existing test, unless its entry says so. |
| `!` | A high-risk diff. It gets a second, separate reader who asks only what it can break; it lands, and the owner reviews it afterwards from a list (D17). |

A row with no flag changes the inside of the code: its tests may change, and nobody using the app should notice.

**Live** says whether the row ends with a pass on the scratch instance. `deferrable`: if the scratch server cannot start, the pass goes under [Waiting on the owner](#7-waiting-on-the-owner) and the queue carries on. `required`: the row does not finish without it. Blank: no pass.

**Closes** lists ledger ids for now. When a row's failing test has proved a bug and the issue is filed, the issue number is added beside the id.

**Done** is blank, or the date the row landed. A row that lands as several changes is marked *(parts)*. A row that turns out not to be needed is marked `struck`, with the reason in [the log](#8-log).

**Changing the order.** Stages 1 to 3 come first, in that order. After them the Needs column is what binds. Stages 4a to 6b can be taken in any order that keeps the Needs. From stage 7 on, each stage builds on the ones before it; a stage taken early will find rows it cannot start.

## 3. The stages

| # | Stage | Rows | Bugs closed | Stops inside |
|---|---|---|---|---|
| 1 | Urgent fixes | 25 | 40 | none |
| 2 | Gates and test foundations | 13 | 4 | none |
| 3 | High-severity fixes that carry a flag, and the rows they lean on | 15 | 21 | 1 migration (S14.P17); 3 high-risk rows (S11.P1, S11.P12, S7.P11) |
| 4a | Fixes in place: document stores and their index | 16 | 18 | 2 high-risk rows (S11.P8, S8.P12) |
| 4b | Fixes in place: document tools and the CLI | 16 | 27 | none |
| 5a | Fixes in place: lines, seats, rooms and the Courier | 16 | 37 | none |
| 5b | Fixes in place: replies, the copies a turn reads, and recall | 18 | 22 | none |
| 6a | Fixes in place: settings, the API, jobs and deletes | 23 | 33 | 1 high-risk row (S11.P11) |
| 6b | Fixes in place: transfer, reads and start-up | 22 | 18 | 1 high-risk row (S15.P12) |
| 7 | The repository base: failure and the plain update | 13 | 13 | 3 high-risk rows (S1.P11, S2.P4, S1.P13) |
| 8 | The database layer | 19 | 1 | 2 migrations (S3.P8, S11.P25); 2 high-risk rows (S11.P25, S3.P17) |
| 9 | Reads throw everywhere | 11 | 0 | 1 high-risk row (S1.P25) |
| 10 | The job model | 19 | 16 | 1 migration (S12.P8); 3 high-risk rows (S4.P10, S4.P17, S4.P23); a live pass that cannot be deferred (S4.P18) |
| 11 | How an answer ended, and model JSON | 11 | 13 | none |
| 12 | Keyed doors and one record per file | 17 | 9 | 1 high-risk row (S2.P15) |
| 13 | Change events and derived copies | 18 | 9 | 2 migrations (S6.P16, S6.P23); 1 high-risk row (S6.P18) |
| 14 | Chat doors | 21 | 14 | 1 migration (S13.P27); 2 high-risk rows (S7.P24, S3.P18) |
| 15 | One tool loop and one tool contract | 13 | 5 | 1 high-risk row (S12.P29) |
| 16 | Reads at scale | 13 | 0 | none |
| 17 | The API parses from the contract | 19 | 0 | none |
| 18 | Document stores: one interface | 21 | 0 | 4 high-risk rows (S8.P20, S8.P24, S8.P26, S5.P23) |
| 19 | The store index and its schema | 19 | 1 | 6 migrations (S9.P13, S9.P15, S9.P16, S9.P17, S9.P19, S9.P20); 3 high-risk rows (S9.P13, S9.P14, S9.P17); a live pass that cannot be deferred (S9.P14) |
| 20 | Document acts | 17 | 1 | 2 high-risk rows (S10.P11, S10.P17) |
| 21 | Start-up, repairs and ownership | 16 | 0 | 1 migration (S11.P15); 3 high-risk rows (S11.P18, S11.P19, S11.P23) |
| 22 | Transfer | 12 | 0 | 1 high-risk row (S14.P22) |
| 23 | The CLI asks the server | 12 | 2 | none |
| 24 | The end of the API sweeps | 6 | 0 | none |
| 25 | Tests on the honest helpers | 9 | 0 | none |
| 26 | Layers and rules | 13 | 0 | 1 high-risk row (S17.P30) |

All 304 ledger bugs have a row that closes them. 26 of the 36 high ones close in stage 1, six in stage 3, two in stage 7 and two in stage 12.

## 4. The queue

### Stage 1: urgent fixes

The high-severity faults that need nothing built and stop for nobody, with one row they lean on (S8.P3). Lost data comes first, then wrong or refused work, then the two reads that hold the whole server. S2.P22, S4.P27, S12.P36 and S12.P37 are small guards split off from later work so that their faults close here.

| Row | Phase | Needs | Flags | Live | Closes | Done |
|---|---|---|---|---|---|---|
| S1.P1 | The strict reads that exist are strict |  | B |  | #1170 (L002) | 2026-12-28 |
| S1.P3 | Memories are not wiped or passed on a doubt |  | B |  | #1171 (L001), #1172 (L012), #1173 (L029) | 2026-12-28 |
| S2.P22 | A tool does not write over a sheet or a state it could not read |  | B |  | #1174 (L034), #1175 (L036) | 2026-12-28 |
| S4.P27 | A tool does not write over a file the turn is still moving or deleting |  | B |  | #1176 (L056), #1177 (L057) | 2026-12-28 |
| S4.P2 | No job runs through a wipe |  | B | deferrable | #1178 (L058) | 2026-12-28 |
| S4.P3 | An extraction embeds before it admits |  | B |  | #1179 (L059) | 2026-12-28 |
| S3.P1 | A claim or completion cannot land in another job's transaction |  | B | deferrable | #1180 (L054) | 2026-12-28 |
| S8.P2 | A move between kinds checks its source |  | B |  | #1181 (L158) | 2026-12-28 |
| S8.P3 | Uploads honor both preconditions |  | B |  | #1182 (L163), #1183 (L164) | 2026-12-28 |
| S8.P4 | Replace by upload keeps the file | S8.P3 | B W | deferrable | #1193 (L159), #1194 (L167), #1195 (L168) | 2026-12-28 |
| S9.P2 | The database's only copy is not dropped from the disk side |  | B |  | #1323 (L174), #1324 (L179) | 2026-12-30 |
| S9.P1 | Watchers and claims that hold |  | B |  | #1197 (L173), #1198 (L177), #1199 (L180) | 2026-12-28 |
| S9.P3 | What may be deconverted, and empty folders |  | B W |  | #1213 (L175), #1214 (L182) | 2026-12-28 |
| S10.P2 | An updater that refuses a block it cannot read |  | B |  | #1184 (L187) | 2026-12-28 |
| S10.P1 | A section edit keeps its lines |  | B |  | #1189 (L186) | 2026-12-28 |
| S12.P1 | A refused document tool call does not run |  | B |  | #1185 (L218) | 2026-12-28 |
| S12.P2 | No tool call from a cut-off reply runs, in any protocol |  | B |  | #1200 (L223), #1201 (L229), #1202 (L248) | 2026-12-28 |
| S12.P37 | Extraction does not mark a half-read stretch as read |  | B |  | #1305 (L219) | 2026-12-28 |
| S12.P36 | A room whose use cannot be counted is paused |  | B |  | #1212 (L221) | 2026-12-28 |
| S12.P4 | The help chat replays its history as the consoles do, and runs calls beside its answer |  | B |  | #1216 (L222), #1217 (L242) | 2026-12-28 |
| S14.P1 | A woken character's memories keep their chat, project and dates |  | B |  | #1187 (L266) | 2026-12-28 |
| S14.P2 | Characters can read an imported SillyTavern conversation |  | B |  | #1196 (L267) | 2026-12-28 |
| S15.P1 | The built-in stores are made again |  | B |  | #1188 (L283) | 2026-12-28 |
| S13.P1 | Counts come from one query |  | B | deferrable | #1191 (L250), #1192 (L260) | 2026-12-28 |
| S13.P6 | Global search reads one page of memories |  | B |  | #1186 (L251) | 2026-12-28 |

### Stage 2: gates and test foundations

One comment stripper, one helper for a fence and the gate over the gates; a cheap real instance, the typed stand-in for the repositories and the ratchet on mocks; the CLI inside the gates; and the log line that says when the event loop was held. Every later row is safer for them. S17.P1 has a `C` for one test file only.

| Row | Phase | Needs | Flags | Live | Closes | Done |
|---|---|---|---|---|---|---|
| S17.P1 | One comment stripper |  | C |  | #1190 (L301) | 2026-12-28 |
| S17.P2 | Each delete closes its own document | S17.P1 |  |  | #1356 (L302) | 2026-12-29 |
| S17.P3 | The write-return gate covers what the child loads |  |  |  | #1230 (L303) | 2026-12-28 |
| S17.P4 | One way to the container |  |  |  | #1430 (L304) | 2026-12-29 |
| S17.P5 | One helper for a fence, and the gate over the gates | S17.P1 |  |  |  | 2026-12-28 |
| S17.P7 | Stale allowances, first half | S17.P5 |  |  |  | 2026-12-30 |
| S17.P9 | Fences for the doors that have none | S17.P5 |  |  |  | 2026-12-29 |
| S17.P10 | A real instance from a template |  |  |  |  | 2026-12-28 |
| S17.P11 | fakeRepositories |  |  |  |  | 2026-12-28 |
| S17.P12 | The ratchet on repository mocks | S17.P11 |  |  |  | 2026-12-28 |
| S17.P21 | A path rule must be earned |  |  |  |  | 2026-12-28 |
| S16.P5 | The gates see the CLI | S17.P1, S17.P5 |  |  |  | 2026-12-28 |
| S13.P13 | The log says when the event loop was held |  | n |  |  | 2026-12-28 |

### Stage 3: high-severity fixes that carry a flag, and the rows they lean on

The other high faults that can be fixed now, held out of stage 1 because they carry a flag or need a row that does: the pictures a character delete takes, OpenRouter errors, the theme source list, the chat delete and the wipe, the replay door, and the repair of SillyTavern chats that are already here.

| Row | Phase | Needs | Flags | Live | Closes | Done |
|---|---|---|---|---|---|---|
| S1.P2 | Who uses a picture is asked of the row | S1.P1 | B |  | #1203 (L008), #1204 (L011), #1205 (L014), #1206 (L023) | 2026-12-28 |
| S6.P3 | Which messages use a file is read from the messages | S1.P2 | B |  | #1215 (L110) | 2026-12-28 |
| S11.P1 | A character delete takes only its own pictures | S1.P2, S6.P3 | B W ! |  | #1309 (L198; fixed by pull request 1357 on 2026-12-29 and the row builds on it), #1310 (L199), #1311 (L207) | 2026-12-31 |
| S13.P4 | A chat's pictures are listed in one query and deleted in batches | S1.P2, S6.P3, S11.P1 | B |  | L252 (#1519), L254 (struck) | 2026-12-31 |
| S12.P5 | OpenRouter errors are errors, and Ollama always closes its stream |  | B P |  | #1223 (L220) | 2026-12-28 |
| S15.P2 | One source list for the server and the CLI |  | B C |  | #1207 (L282) | 2026-12-28 |
| S11.P2 | A chat delete is one transaction |  | B |  | #1301 (L200), #1302 (L211) | 2026-12-28 |
| S11.P12 | The wipe is a table | S4.P2 | B ! |  | #1210 (L201) | 2026-12-28 |
| S13.P3 | Posting a line counts in SQL |  | B |  | #1211 (L259) | 2026-12-28 |
| S7.P32 | The replay loops let the server breathe | S13.P3 | B |  |  | 2026-12-28 |
| S14.P3 | An imported chat keeps its dates and can be searched |  | B |  | #1208 (L268), #1209 (L280) | 2026-12-28 |
| S7.P11 | The replay door, for restore and .qtap import | S7.P32, S13.P3, S14.P3 | B ! | deferrable | #1228 (L116) | 2026-12-28 |
| S7.P12 | The replay door, for SillyTavern and Continue Elsewhere | S7.P11, S14.P3 | B |  | #1315 (L114) | 2026-12-28 |
| S14.P15 | A repair says whether a restore must run it |  | B |  | #1306 (L281) | 2026-12-28 |
| S14.P17 | SillyTavern chats that are already here | S14.P2, S14.P3, S14.P15 | B M C | deferrable |  | 2026-12-31 |

### Stage 4a: fixes in place: document stores and their index

Medium and low faults in document stores and their index. S11.P6 comes first, so there is one gate for "build before you remove". The stage ends with the high-risk disk save.

| Row | Phase | Needs | Flags | Live | Closes | Done |
|---|---|---|---|---|---|---|
| S11.P6 | Remove and atomically are one option |  | B |  | #1229 (L203) | 2026-12-28 |
| S8.P5 | The portrait and the summary | S8.P4, S11.P6 | B |  |  | 2026-12-28 |
| S8.P1 | Which files are in a folder |  | B |  | #1236 (L160), #1237 (L169) | 2026-12-28 |
| S8.P6 | Sync names twins in the store |  | B |  | #1307 (L165) | 2026-12-28 |
| S8.P7 | One path is a file or a folder | S8.P1 | B |  | #1331 (L161) | 2026-12-31 |
| S8.P8 | A broken link can be deleted |  | B |  | #1348 (L170) | 2026-12-29 |
| S8.P9 | Album saves ask the guard |  | B |  | #1482 (L171) | 2026-12-31 |
| S8.P10 | A hard link is one or it fails |  | B |  | #1484 (L172) | 2026-12-31 |
| S8.P11 | A folder move is one transaction | S8.P1 | B |  | #1486 (L166) | 2026-12-31 |
| S10.P8 | An archived vault takes nothing new | S8.P9 | B W |  | L196 (#1563), #1565 | 2026-12-31 |
| S14.P9 | An overwrite never empties a store for nothing |  | B |  | #1333 (L275) | 2026-12-28 |
| S11.P8 | A store overwrite swaps at the end | S11.P6, S14.P9 | B ! |  | #1487 (L205) | 2026-12-31 |
| S9.P4 | Three small rules of the links repository |  | B C |  | #1490 (L183), #1490 (L184), struck (L185) | 2026-12-31 |
| S9.P5 | A caption reaches the album |  | B |  | #1491 (L181) | 2026-12-31 |
| S9.P6 | Chunks without a vector are tried again | S4.P3 | B |  | #1492 (L176) | 2026-12-31 |
| S8.P12 | A save keeps the old text until the new is whole |  | B ! | done on a copy | #1500 (L162) | 2026-12-31 |

### Stage 4b: fixes in place: document tools and the CLI

Medium and low faults in the document tools, in what they read, and in the CLI.

| Row | Phase | Needs | Flags | Live | Closes | Done |
|---|---|---|---|---|---|---|
| S10.P3 | A new document is made in one step |  | B W |  | L197 (#1585) | 2027-01-01 |
| S10.P4 | One document, one open row |  | B |  | L188 (#1598) | 2027-01-01 |
| S10.P5 | Listing and searching match paths by the store's rules |  | B |  | L189 (#1603), L190 (#1604) | 2027-01-01 |
| S10.P6 | Listing and searching say what they could not read |  | B |  | L191 (#1616), L192 (#1617) | 2027-01-01 |
| S10.P7 | A file that is not UTF-8 says so |  | B W C | deferrable | L195 (#1639) | 2027-01-01 |
| S10.P9 | An error names only tools the model has |  | B |  | L194 (#1630) | 2027-01-01 |
| S1.P4 | Stores, names and owners | S1.P1 | B |  | L016 (#1572), L017 (#1573), L024 (#1574), L030 (struck: fixed by S1.P10), L032 (#1575) | 2026-12-31 |
| S1.P6 | Help pages and history files |  | B |  | L026 (#1534), L027 (#1535), L028 (#1536) | 2026-12-31 |
| S11.P9 | Items: the file first, then what names it |  | B |  | L214 (#1541), L215 (#1542), #1525 | 2026-12-31 |
| S11.P10 | A private fix |  | B C |  | L210 | |
| S14.P11 | A restored disguise keeps its portrait |  | B |  | L279 (#1530) | 2026-12-31 |
| S16.P1 | Store lookups use the server's path rules |  | B C |  | #1436 (L292), #1437 (L298), #1438 (L300) | 2026-12-29 |
| S16.P2 | maintenance run leaves the server's sweep time alone, and says when a sweep failed |  | B C |  | #1428 (L293), #1429 (L297) | 2026-12-29 |
| S16.P3 | db sql says what else would change |  | B C |  | #1510 (L295) | 2026-12-31 |
| S16.P4 | A backup beside a running server is made by the server |  | B C | deferrable | L294 (#1544) | 2026-12-31 |
| S16.P6 | One door for writes, with the version checked | S16.P4 | B C W |  |  | 2027-01-01 |

### Stage 5a: fixes in place: lines, seats, rooms and the Courier

Faults in lines, seats, the Courier, disguises, room pauses and the consoles, wherever the fix needs nothing built. S5.P2 comes first because S7.P10 needs it.

| Row | Phase | Needs | Flags | Live | Closes | Done |
|---|---|---|---|---|---|---|
| S5.P2 | Check first, then act |  | B |  | #1220 (L085), #1221 (L089), #1222 (L095) | 2026-12-28 |
| S1.P8 | A failed read is not kept, and does not undress a disguise |  | B |  | L003 (#1558), L004 (#1559) | 2026-12-31 |
| S1.P7 | A scene close says which histories it could not file |  | B W |  | L007 (#1555) | 2026-12-31 |
| S7.P1 | Deleting a message |  | B W |  | L122 (#1580), L130 (#1581), L136 (#1582), L139 (#1583) | 2027-01-01 |
| S7.P2 | The Courier's paste |  | B W |  | L115 (struck as read; what was left: #1609), L129 (#1606), L148 (#1607), L157 (#1608) | 2027-01-01 |
| S7.P3 | The Courier's delta |  | B |  | L134 (#1538) | 2026-12-31 |
| S7.P4 | Pausing a room |  | B |  | L121 (#1567), L142 (#1568), L149 (#1569), L153 (#1570) | 2026-12-31 |
| S7.P5 | A room's turn that is still working counts |  | B W |  | L119 (#1577) | 2026-12-31 |
| S7.P6 | Seats, small fixes |  | B |  | #1342 (L127), #1343 (L133), #1344 (L146), #1345 (L147) | 2026-12-29 |
| S7.P7 | Who a Staff line is for |  | B W |  | L117 (#1622), L131 (#1623), L132 (#1624) | 2027-01-01 |
| S7.P8 | Two people with one name, two projects |  | B |  | L141 (#1619), L145 (#1620) | 2027-01-01 |
| S7.P9 | After a round, after a reply |  | B |  | L118 (#1632), L154 (#1633) | 2027-01-01 |
| S7.P10 | The model a by-hand job uses | S5.P2 | B |  | L125 (#1641), L126 (#1642), L150 (#1643) | 2027-01-01 |
| S3.P2 | An Inform is stored before its record is posted |  | B |  | L055 (#1611) | 2027-01-01 |
| S5.P5 | One empty picture does not lose the batch |  | B W |  | #1308 (L094) | 2026-12-28 |
| S5.P7 | The Console asks about the run before it reads the messages |  | B W |  | #1314 (L093) | 2026-12-29 |

### Stage 5b: fixes in place: replies, the copies a turn reads, and recall

Faults in tool loops and one-answer services, in the copies a turn reads, and in the searches a turn or a page makes.

| Row | Phase | Needs | Flags | Live | Closes | Done |
|---|---|---|---|---|---|---|
| S12.P3 | Stop halts the rest of a batch, and a stopped inline Brahma posts nothing |  | B |  | L237 (#1613), L239 (#1614) | 2027-01-01 |
| S12.P6 | Request-limit recovery files only a reply |  | B |  | L243 (#1514) | 2026-12-31 |
| S12.P7 | A classification that failed is unknown |  | B |  | L233 (#1552), L247 (#1553) | 2026-12-31 |
| S12.P9 | A plugin tool has five minutes, and Stop ends the wait |  | B |  | #1444 (L224; by a hand-off on 2026-12-30), #1685 (the limit on a plugin's listing of its tools, 2027-01-01) | 2027-01-01 |
| S12.P10 | Auto-Configure leaves a saved profile's own choices alone |  | B W |  | L230 (#1637) | 2027-01-01 |
| S12.P11 | Summon and the Wizard say what they left out |  | B W |  | L231 (#1628) | 2027-01-01 |
| S12.P12 | One door for a profile that is ready to call |  | B W |  | L246 (#1648), #1649 | 2027-01-01 |
| S6.P1 | A memory vector says which text it was made from |  | B |  | L100 (#1626) | 2027-01-01 |
| S6.P2 | One way to queue a full re-embed |  | B |  | L102 (#1646) | 2027-01-01 |
| S6.P4 | The stored compression is checked against the lines it covers |  | B |  | L097 (#1686; the window and the wipe by a hand-off on 2026-12-30, the check on 2027-01-01) | 2027-01-01 |
| S6.P5 | The turn builds the identity stack |  | B | deferrable | L098 (#1679); L101 struck | 2027-01-01 |
| S6.P6 | The job child drops its frozen archive |  | B |  | L099 (#1662) | 2027-01-01 |
| S6.P7 | Whole-instance writes and theme changes are announced |  | B W |  | L103 (#1674), L113 (#1675) | 2027-01-01 |
| S13.P5 | The console and help lists count in SQL |  | B |  | #1349 (L256) | 2026-12-29 |
| S13.P7 | Recall counts and scores by id |  | B | deferrable | #1361 (L257) | 2026-12-29 |
| S13.P8 | A conversation search scores before it reads |  | B |  | #1363 (L255) | 2026-12-29 |
| S13.P9 | The Conversations tab asks the index |  | B |  | L253 (#1651) | 2027-01-01 |
| S13.P10 | No request without a limit |  | B |  | #1445 (L261; the two limits by a hand-off on 2026-12-30, the `callHost` warning on 2027-01-01) | 2027-01-01 |

### Stage 6a: fixes in place: settings, the API, jobs and deletes

The remaining faults in settings, request bodies, jobs and deletes, with the small helpers their rows bring. S14.P8 comes before S11.P5, so that the reset can say which memories it replaces.

| Row | Phase | Needs | Flags | Live | Closes | Done |
|---|---|---|---|---|---|---|
| S1.P5 | Settings that decide something |  | B |  | #1224 (L018), #1225 (L019), #1226 (L020), #1227 (L031) | 2026-12-28 |
| S2.P1 | A settings patch door |  | B |  | #1231 (L037) | 2026-12-28 |
| S2.P2 | A door for changing one store file; the mailbox and the shared wardrobe move | S10.P2 | B |  | L047 (#1658), L052 (#1659) | 2027-01-01 |
| S2.P3 | Scenario updates change what they name | S2.P2 | B W |  | L045 (#1667), L051 (#1668), #1669 | 2027-01-01 |
| S5.P1 | An unreadable body is a 400 |  | B |  | #1327 (L083), #1328 (L087), #1329 (L088) | 2026-12-28 |
| S5.P3 | A failure says what failed |  | B |  | #1340 (L091), #1341 (L092) | 2026-12-28 |
| S5.P4 | Key import goes through the key store |  | B |  | #1350 (L086) | 2026-12-29 |
| S5.P6 | Stored bytes are always checked for freshness |  | B | deferrable | #1318 (L084) | 2026-12-28 |
| S5.P35 | A loopback-bound server answers only to the addresses it was told about |  | B |  | D13 | 2027-01-01 |
| S4.P1 | A merged request keeps what it asked for |  | B |  | #1218 (L068), #1219 (L071) | 2026-12-28 |
| S4.P4 | Confirmed text is tried again | S4.P3 | B |  | #1358 (L065) | 2026-12-29 |
| S4.P5 | Status sets with names | S5.P2 | B |  | #1232 (L076) | 2026-12-28 |
| S4.P6 | A verdict whose switch failed is applied later |  | B |  | L077 (#1663) | 2027-01-01 |
| S4.P7 | What was paid for is recorded, and the buffer is sealed | S4.P3 | B |  | #1316 (L062), #1317 (L072) | 2026-12-28 |
| S4.P8 | The staged-file path goes |  |  |  |  | 2026-12-28 |
| S17.P6 | Lists of compliant files become searches | S17.P5, S5.P6 |  |  |  | |
| S17.P8 | Stale allowances, second half | S17.P5 | C |  |  | 2027-01-01 |
| S11.P3 | A project or group is deleted whole |  | B |  | L202 (#1654), L209 (#1655), L216 (#1656), L217 (#1657) | 2027-01-01 |
| S11.P4 | A deleted character leaves its groups and rosters | S11.P1 | B |  | L206 (#1672), L213 (#1673) | 2027-01-01 |
| S11.P7 | An archived character keeps its bundle |  | B |  | L204 (#1666) | 2027-01-01 |
| S14.P8 | Importing a file twice adds no memory twice | S14.P1 | B |  | L274 (#1695) | 2027-01-02 |
| S11.P5 | Reset Built-in Characters replaces in place | S11.P4, S14.P8 | B |  | L208 | |
| S11.P11 | Superseded portraits of quiet chats | S1.P2 | B ! |  | L212 (#1705), L358 (#1706) | 2027-01-02 |

### Stage 6b: fixes in place: transfer, reads and start-up

The remaining faults in import, in heavy reads and in start-up, and two CLI rows that wait for S4.P5. S15.P12 stops for the owner.

| Row | Phase | Needs | Flags | Live | Closes | Done |
|---|---|---|---|---|---|---|
| S14.P4 | A SillyTavern import that fails leaves nothing | S14.P2, S7.P12, S11.P2 | B |  | L270 (#1703) | 2027-01-02 |
| S14.P5 | An imported room waits to be started |  | B W |  | L271 (#1635) | 2027-01-01 |
| S14.P6 | Skip leaves a group and its links alone |  | B |  | L277 (#1710) | 2027-01-02 |
| S14.P7 | Tags are matched by name |  | B |  | L273 (#1713) | 2027-01-02 |
| S14.P10 | A copied inform can be withdrawn |  | B |  | L278 (#1681) | 2027-01-01 |
| S14.P12 | Logs are read to the end, and a chat's memories once |  | B |  | #1359 (L272), #1360 (L276) | 2026-12-29 |
| S13.P2 | A digest is found by one scan |  | B |  | #1432 (L258) | 2026-12-29 |
| S13.P11 | memories?messageId= is retired |  | B |  | L262 (#1513) | 2026-12-31 |
| S13.P12 | The LLM log list has pages |  | B W |  | L263 (#1601) | 2027-01-01 |
| S15.P3 | State keys say whose fact they are | S15.P1, S11.P12 | B W |  | L288 (#1708) | 2027-01-02 |
| S15.P4 | Watchers follow a restore and a wipe | S9.P1 | B |  | L286 (#1682) | 2027-01-01 |
| S15.P5 | Restored themes are there at once |  | B |  | #1452 (L289) | 2026-12-30 |
| S15.P6 | A plugin folder that cannot be read keeps its plugins |  | B |  | #1450 (L287) | 2026-12-30 |
| S15.P7 | A failed load is not the answer | S15.P6 | B |  | #1451 (L291) | 2026-12-30 |
| S15.P8 | Refresh fetches, and there is one cache | S15.P2 | B C W |  | #1448 (L285), #1449 (L290) | 2026-12-30 |
| S15.P9 | The staged swap is a shared helper |  | n |  |  | 2026-12-30 |
| S15.P10 | A failed theme install leaves the old theme | S15.P2, S15.P5, S15.P9 | B C |  | #1447 (L284) | 2026-12-30 |
| S15.P11 | Every JSON state file goes through the store | S15.P2, S15.P9 | B |  |  | 2026-12-30 |
| S15.P18 | The CLI's theme commands ask a running server | S15.P8, S15.P10 | B C |  | #1453 | 2026-12-30 |
| S15.P12 | A key file that cannot be used is its own state |  | B W ! | deferrable |  | |
| S16.P7 | Rules held by a comment are imported | S16.P5, S4.P5 | C n |  |  | |
| S16.P8 | restore-key judges a database file as the server does | S16.P7 | B C |  |  | |

### Stage 7: the repository base: failure and the plain update

One vocabulary for failure, writes that say so, an update that writes the named columns, and enumerators that report what they skipped. The two high transfer faults, a backup and an export that hide gaps, close as soon as the enumerators exist.

| Row | Phase | Needs | Flags | Live | Closes | Done |
|---|---|---|---|---|---|---|
| S3.P3 | The filter layer refuses what it would answer wrongly |  |  |  |  | 2026-12-28 |
| S1.P9 | One vocabulary for failure | S1.P1, S3.P3, S17.P11 | B |  |  | 2026-12-28 |
| S1.P10 | Every row, and what was skipped | S1.P9 |  |  | #1410 (L030), #1411 (S1.P10-refit-partial-corpus), #1412 (S1.P10-reembed-leaves-out), #1413 (S1.P10-status-of-damaged-profile), #1414 (S1.P10-loose-file-loses-project) | 2026-12-29 |
| S14.P13 | A backup names every gap | S14.P12, S1.P10 | B | deferrable | #1433 (L265) | 2026-12-29 |
| S14.P14 | An export is whole or it fails | S14.P12, S1.P1, S1.P9, S1.P10 | B | deferrable | #1416 (L264), #1417 (L269) | 2026-12-29 |
| S1.P11 | An update that cannot be made says so | S1.P9 | B ! |  | #1351 (L015) | 2026-12-29 |
| S2.P4 | The base update writes the named columns | S1.P11 | B ! |  | struck (L041) | 2026-12-29 |
| S1.P12 | Message and store-file writes throw | S1.P9 | B |  | #1434 (L010), #1435 (L013) | 2026-12-29 |
| S1.P13 | No write hides its failure, and a job sees it | S1.P11, S1.P12, S4.P7 | B ! | deferrable | L009 | |
| S1.P14 | Settings keys and store pointers throw | S1.P5, S1.P9, S2.P1 | B |  |  | 2026-12-29 |
| S1.P15 | Preferences throw | S1.P14 | B |  |  | 2026-12-29 |
| S1.P16 | Vault documents and blobs throw | S1.P9 | B |  | #1372 (L005), #1373 (L006), #1374 (L022), #1375 (L025) | 2026-12-29 |
| S1.P17 | Reach says what it could not read | S1.P14, S1.P16 | B | deferrable | #1409 (L021) | 2026-12-29 |

### Stage 8: the database layer

The table registry, the table layer and one unit of work; the primitives S2 builds on them; repository writes that can join; the overwriting import as one unit; reads that name their columns; one mapping for errors. The two migrations of the main database run side by side.

| Row | Phase | Needs | Flags | Live | Closes | Done |
|---|---|---|---|---|---|---|
| S3.P4 | One door for the two async transactions; the unused operators go | S3.P1, S3.P3 | B |  | #1379 (S3.P4-reapply-overwrites-new-vector), #1380 (S3.P4-reapply-after-default-changed), #1381 (S3.P4-import-transaction-shared) | 2026-12-29 |
| S3.P5 | The table registry |  | n |  |  | 2026-12-28 |
| S3.P6 | The registry is checked against the snapshot | S3.P5 | n |  |  | 2026-12-28 |
| S3.P7 | Codecs come from the registry | S3.P5, S3.P6 |  |  |  | 2026-12-28 |
| S3.P8 | The migration for the indexes only use created |  | M | deferrable |  | 2026-12-29 |
| S11.P25 | No line without its chat | S11.P2 | B M ! | deferrable |  | |
| S3.P9 | No table is made on the main database at run time | S3.P7, S3.P8 |  | deferrable |  | |
| S3.P10 | The table layer and the unit of work | S3.P5, S1.P9 | n |  |  | 2026-12-28 |
| S3.P11 | The old collection stands on the new SQL and codecs | S3.P7, S3.P10 | n |  |  | 2026-12-29 |
| S3.P12 | Raw transactions on the main database use the unit of work | S3.P10 |  |  |  | 2026-12-29 |
| S3.P13 | The same for the mount-index and LLM-logs repositories | S3.P10 | n |  |  | 2026-12-29 |
| S2.P5 | The primitives | S2.P4, S3.P7, S3.P10, S1.P11 |  |  |  | |
| S3.P14 | Base repository writes can join | S3.P7, S3.P10, S1.P11, S1.P13, S2.P4 |  |  |  | |
| S3.P15 | Small multi-statement writes land whole, and their classes join | S3.P14 | B |  |  | |
| S3.P16 | Chat rows, messages and outfits join | S3.P15, S11.P2, S13.P3 | B |  |  | |
| S3.P17 | The overwriting import is one unit of work | S3.P16, S7.P11, S11.P6 | ! | deferrable |  | |
| S13.P14 | One walker | S13.P8 | n |  |  | 2026-12-29 |
| S13.P15 | Reads name their columns | S1.P9, S1.P10, S3.P5, S3.P10, S13.P5, S13.P6, S13.P7, S13.P8 | n |  | #1415 (L371) | 2026-12-29 |
| S5.P8 | Domain errors and one mapping | S1.P9, S1.P11 | B |  | #1376 (L090) | 2026-12-29 |

### Stage 9: reads throw everywhere

The sweeps by directory, then the switch by repository group, then the fallbacks are deleted (D6).

| Row | Phase | Needs | Flags | Live | Closes | Done |
|---|---|---|---|---|---|---|
| S1.P18 | Sweep: server/routes and lib/api | S1.P9 | n |  | #1366 (S1.P18-chat-update-reported-failed), #1367 (S1.P18-courier-reply-reported-failed), #1368 (S1.P18-custom-tool-character-missing), #1369 (S1.P18-impersonation-reported-failed), #1370 (S1.P18-project-store-fails-lists), #1371 (S1.P18-scenario-clears-scene) | 2026-12-29 |
| S1.P19 | Sweep: mount index, documents, files and photos | S1.P9, S1.P17 | n |  | #1418 (S1.P19-album-second-copy), #1419 (S1.P19-rolls-show-a-disguise), #1420 (S1.P19-folder-move-leaves-files), #1421 (S1.P19-collage-shows-uncensored), #1422 (S1.P19-upload-beside-the-old-file), #1423 (S1.P19-self-names-no-vault), #1424 (S1.P19-broken-vault-hides-albums), #1425 (S1.P19-search-shows-archived-vaults), #1426 (S1.P19-search-silent-about-a-store), #1427 (S1.P19-scan-passes-over-a-store) | 2026-12-29 |
| S1.P20 | Sweep: chat, services, characters and the turn | S1.P9 | n |  |  | 2026-12-29 |
| S1.P21 | Sweep: tools, consoles, research and search | S1.P9 | n |  | #1393 (S1.P21-run-tool-form-none), #1394 (S1.P21-lookups-none-found), #1395 (S1.P21-search-tool-sources), #1396 (S1.P21-document-tools-damaged-store), #1397 (S1.P21-help-stays-empty), #1398 (S1.P21-search-replace-unread), #1399 (S1.P21-broken-vault-spoils-tools) | 2026-12-29 |
| S1.P22 | Sweep: background jobs, memory, embedding, history and start-up | S1.P9 | n |  | #1387 (S1.P22-history-left-behind), #1388 (S1.P22-room-start-reported-failed), #1389 (S1.P22-clothes-not-announced), #1390 (S1.P22-backdrop-paid-and-dropped), #1391 (S1.P22-history-hidden-by-store) | 2026-12-29 |
| S1.P23 | Sweep: import, export, backup, item families, profiles and the rest | S1.P9 | n |  | #1400 (S1.P23-move-leaves-pictures), #1401 (S1.P23-carried-objects-pruned), #1402 (S1.P23-import-broken-store), #1403 (S1.P23-import-disguises), #1404 (S1.P23-pascal-line-lost), #1405 (S1.P23-image-profiles-sorted), #1406 (S1.P23-sillytavern-leaves-characters), #1407 (S1.P23-folder-copy-leaves-copies), #1408 (S1.P23-folder-copy-siblings), filed and still open | 2026-12-29 |
| S1.P24 | Mount-index repositories | S1.P17, S1.P18, S1.P19, S1.P20, S1.P21, S1.P22, S1.P23 | B |  |  | |
| S1.P25 | Chats, messages and what hangs on a chat | S1.P20, S1.P21, S1.P22, S1.P23 | B ! | deferrable |  | |
| S1.P26 | Characters, projects, groups and memories | S1.P20, S1.P21, S1.P22, S1.P23 | B |  |  | |
| S1.P27 | Everything else | S1.P18, S1.P19, S1.P20, S1.P21, S1.P22, S1.P23 | B |  |  | |
| S1.P28 | The default is the only way | S1.P24, S1.P25, S1.P26, S1.P27, S14.P14 |  |  |  | |

### Stage 10: the job model

One definition for each type, a commit under the claim, one job of a subject at a time. Room turns move to the server and their limits are counted there. The event-loop delay is measured, and only then do the child's document writes, replay rules and overlays go. Then memory writes leave the child (D5).

| Row | Phase | Needs | Flags | Live | Closes | Done |
|---|---|---|---|---|---|---|
| S4.P9 | One definition per type | S4.P1, S4.P5 | n |  |  | 2026-12-29 |
| S4.P10 | No claim, no writes | S4.P8, S3.P1 | B ! |  | #1365 (L073) | 2026-12-29 |
| S4.P11 | One job of a subject at a time | S4.P9, S4.P10 | B |  | #1382 (L063), #1383 (L067), #1384 (L075) | 2026-12-29 |
| S4.P12 | A host call names its job, and a rebuild replaces the last one | S4.P5, S4.P10 | B |  | #1377 (L064), #1378 (L078) | 2026-12-29 |
| S4.P13 | Duplicates are decided at commit | S4.P9, S4.P10, S4.P11, S3.P15 | B |  | L074 | |
| S4.P14 | A handler says how it ended | S4.P9, S4.P10, S1.P24, S1.P25, S1.P26, S1.P27 | B |  |  | |
| S4.P15 | The server runner | S4.P9, S4.P10, S4.P11, S13.P13 | n |  |  | 2026-12-29 |
| S4.P16 | Item pictures and history sweeps move | S4.P15, S3.P14, S3.P15 | B | deferrable |  | |
| S4.P17 | Room turns move | S4.P11, S4.P15, S4.P16 | B ! | deferrable | L060, L061, L069, L082 | |
| S12.P8 | A room's limits are counted by usage accounting | S12.P36, S3.P7, S3.P9, S11.P12, S14.P15 | B M C | deferrable |  | |
| S4.P18 | Measure, then the child refuses documents and store-backed rows | S4.P12, S4.P17 | B | required | L070 | |
| S4.P19 | The parent's document replay goes | S4.P18 |  |  |  | |
| S4.P20 | The child's document overlays go | S4.P19 |  |  |  | |
| S4.P21 | Demotion and retention by rule | S4.P12 | B |  | #1385 (L079), #1386 (L080) | 2026-12-29 |
| S4.P22 | The parent writes the vectors | S4.P12, S4.P21 | B |  | #1392 (L081) | 2026-12-29 |
| S4.P23 | A turn's memories and its mark commit together | S4.P3, S4.P12, S4.P13, S3.P10, S3.P14, S3.P15 | B ! | deferrable | L066 | |
| S4.P24 | Folds, closes and facts use the window too | S4.P4, S4.P23 | B |  |  | |
| S4.P25 | The child writes no memory | S4.P20, S4.P22, S4.P24 | B |  |  | |
| S4.P26 | Extraction waits by serial key | S4.P11, S4.P23, S4.P25 | B |  |  | |

### Stage 11: how an answer ended, and model JSON

The type that says how an answer ended, the cut-off notice and the loss rule for background tasks (D8). Then every model answer is read against a schema. S2.P6 sits here because S12.P21 needs it.

| Row | Phase | Needs | Flags | Live | Closes | Done |
|---|---|---|---|---|---|---|
| S12.P13 | ReplyEnding, the provider wrapper and the two readers | S12.P2, S12.P5 | n |  |  | |
| S12.P14 | The host judges by the ending | S12.P13 | B |  | L226 | |
| S12.P15 | A reply that was cut off says so | S12.P14 | B W | deferrable | L225 | |
| S12.P16 | parseModelJson | S12.P13, S12.P37 | n |  |  | |
| S12.P17 | A lost background answer is a loss | S12.P13, S12.P16 | B |  | L227, L244 | |
| S12.P18 | Extraction uses the schemas and the losses | S12.P17, S12.P37 | B |  |  | |
| S12.P19 | A sweep and a scene close do not move past a lost draft | S12.P17 | B |  | L228 | |
| S12.P20 | The other background parsers | S12.P17 | B |  |  | |
| S2.P6 | Decisions made before a slow call | S2.P5, S4.P16, S12.P10 | B |  | L039, L040, L044, L050 | |
| S12.P21 | The one-answer services | S12.P7, S12.P10, S12.P12, S12.P13, S12.P16, S2.P6 | B W |  | L232, L234 | |
| S12.P22 | Summon, the optimizer and the wizard | S12.P16, S12.P21 | B |  | L235, L236 | |

### Stage 12: keyed doors and one record per file

State, fact sheets, clothes and rosters change by key. An item save writes one file. Structured columns leave the update type. It follows the job model, so the job-child code that S2 would have needed is never written.

| Row | Phase | Needs | Flags | Live | Closes | Done |
|---|---|---|---|---|---|---|
| S11.P13 | Every id field answers for a delete |  | n |  |  | |
| S11.P14 | clearReferencesTo, first used by tags | S11.P13, S3.P7, S3.P10 | B |  | L046 | |
| S2.P7 | Adding tags, and the avatar maps | S2.P5, S11.P14 | B |  |  | |
| S2.P8 | One door for state | S2.P2, S2.P5, S2.P22, S4.P18, S4.P20 | B |  |  | |
| S2.P9 | One door for the fact sheet | S2.P8, S2.P22, S4.P18, S4.P20 | B |  | L035 | |
| S2.P10 | One door for the physical description | S2.P5, S2.P9 | B |  | L043 | |
| S2.P11 | Clothes and carried objects as changes | S2.P5, S3.P16, S4.P18, S4.P20 | B | deferrable | L042, L048 | |
| S2.P12 | A rollback counts the change just made | S2.P11 | B |  | L053 | |
| S2.P13 | The project roster, and conditional saves of store fields | S2.P2, S2.P5, S2.P10 | B |  | L049 | |
| S2.P14 | A write to a store file says what it assumes | S2.P2, S2.P3, S2.P8, S4.P20 |  |  |  | |
| S2.P15 | One item save writes one file | S2.P14, S4.P20 | B ! |  | L033 | |
| S2.P23 | One title, one item, in the Atlas and the Disguises | S2.P15 | B |  |  | |
| S2.P16 | Item files keep what Quilltap does not own | S2.P15, S10.P2 | B |  | L038 | |
| S2.P17 | Prompts, scenarios and subprompts keep it too | S2.P16 | B | deferrable |  | |
| S2.P18 | The last unreviewed store writes: vaults and owner stores | S2.P10, S2.P13, S2.P14 |  |  |  | |
| S2.P19 | The last unreviewed store writes: everything else | S2.P14, S2.P17 |  |  |  | |
| S2.P20 | Structured columns leave the update type: characters, projects, groups, profiles | S2.P7, S2.P8, S2.P9, S2.P10, S2.P13 |  |  |  | |

### Stage 13: change events and derived copies

Every repository names its topic, events go out after the commit, and stored copies carry stamps. It comes before the chat doors and the store rewrites, so that those raise events and never write the direct refreshes. S2.P21 sits here because it needs S6.P11's table of chat columns.

| Row | Phase | Needs | Flags | Live | Closes | Done |
|---|---|---|---|---|---|---|
| S6.P8 | The declaration and the base publish | S2.P5, S3.P14, S11.P14 |  |  |  | |
| S6.P9 | Topics for the records that had none | S6.P8 | B |  | L107 | |
| S6.P10 | A character announces itself | S6.P8, S6.P9, S2.P7 | B |  | L112 | |
| S6.P11 | The chat row announces by audience | S6.P8 | B W | deferrable | L105 | |
| S2.P21 | Structured columns leave the update type: chats and history filings | S2.P6, S2.P7, S2.P8, S2.P11, S2.P20, S4.P18, S4.P20, S6.P11 |  |  |  | |
| S6.P12 | Direct column writers | S6.P9, S6.P10, S6.P11 |  |  |  | |
| S6.P13 | The channel and the refresher table | S6.P8, S3.P4, S3.P10 | n |  |  | |
| S6.P14 | A store file is an event with a path | S6.P10, S6.P13, S4.P19 | B | deferrable | L096, L108 | |
| S6.P15 | One cache-invalidation door | S6.P6, S6.P13 | n |  |  | |
| S6.P16 | The lines counter and the stamp columns | S3.P6, S3.P16, S7.P11, S7.P12, S14.P15 | M C |  |  | |
| S6.P17 | The danger verdict knows which lines it covers | S6.P16 | B |  | L109, L111 | |
| S6.P18 | A change to a line refreshes its copies | S6.P13, S6.P16, S7.P11, S7.P12 | B ! | deferrable |  | |
| S6.P19 | A reconcile that finds stale copies | S6.P16, S6.P18 | B |  |  | |
| S6.P20 | A renamed character reaches the search chunks | S6.P14, S6.P19 | B | deferrable | L106 | |
| S6.P21 | A new title reaches the vault summaries | S6.P13 | B |  | L104 | |
| S6.P22 | A Search & Replace says which summaries it left | S6.P18 | B W |  |  | |
| S6.P23 | The stored identity stack goes | S6.P5, S6.P11, S6.P14, S3.P6, S13.P15 | B M W C |  |  | |
| S6.P25 | What the replaced paths leave behind | S6.P15, S4.P19, S4.P25 | n |  |  | |

### Stage 14: chat doors

Lines, replies, seats, turns by name, room changes, conversation deletes and the Staff post door. Then the job applier as one unit, which needs the keyed chat maps. S13.P27 runs only if S7.P14 measures more than 100 ms; otherwise it is struck.

| Row | Phase | Needs | Flags | Live | Closes | Done |
|---|---|---|---|---|---|---|
| S7.P13 | Row writers under the line door | S3.P16, S2.P6, S1.P12, S13.P3, S6.P13, S6.P16, S6.P18, S11.P2 | B |  |  | |
| S7.P14 | Edit, delete and re-attribute through the door | S7.P1, S7.P13, S6.P18 | B | deferrable | L124, L152 | |
| S7.P15 | Replaced words through the door | S7.P13, S6.P18 | B |  | L137 | |
| S7.P16 | Turn columns | S7.P13, S2.P5, S6.P11, S3.P16, S4.P17 | B |  | L143 | |
| S13.P27 | An index on a memory's source message, if it is needed | S7.P14 | M C |  |  | |
| S7.P17 | Keyed maps and the summary | S7.P16, S6.P5 | B |  | L151 | |
| S7.P18 | Name, project and pause | S7.P16, S5.P2, S6.P21 | B |  | L144 | |
| S7.P19 | The run block | S7.P4, S7.P16, S4.P17 | B |  | L123 | |
| S7.P20 | The seats module | S7.P6, S7.P16, S5.P8 | B |  | L140, L156 | |
| S7.P21 | Arrive, then speak | S7.P20 | B | deferrable | L128 | |
| S7.P22 | fileReply for the turn's own replies | S7.P13 | n |  |  | |
| S7.P23 | Regenerated versions and the Courier through fileReply | S7.P2, S7.P14, S7.P22 | B |  | L135 | |
| S7.P24 | Turns recorded by name | S7.P16, S7.P23 | B ! | deferrable | L155 | |
| S7.P25 | A turn closes on a fresh read | S7.P9, S7.P22 | B |  |  | |
| S7.P26 | changeRoom | S7.P5, S7.P20, S4.P17 | B W |  |  | |
| S7.P27 | Stopping a conversation before it is deleted | S7.P13, S7.P26, S11.P2 | B | deferrable | L138 | |
| S7.P28 | Taking a character stops the room's turn | S7.P19, S7.P26, S4.P17 | B |  | L120 | |
| S7.P29 | The Staff post door: the notification writers | S7.P7, S7.P13 | B |  |  | |
| S7.P30 | The Staff post door: the rest | S7.P29 | n |  |  | |
| S7.P31 | Close the row | S7.P12, S7.P14, S7.P15, S7.P17, S7.P18, S7.P19, S7.P21, S7.P23, S7.P24, S7.P25, S7.P27, S7.P28, S7.P30 | n |  |  | |
| S3.P18 | The job applier is one unit of work | S3.P13, S3.P16, S3.P17, S4.P8, S4.P10, S4.P13, S4.P18, S4.P20, S4.P25, S2.P10, S2.P11, S7.P17 | ! | deferrable |  | |

### Stage 15: one tool loop and one tool contract

Cancelling through the SDK, one loop for all five callers, and one definition for each tool.

| Row | Phase | Needs | Flags | Live | Closes | Done |
|---|---|---|---|---|---|---|
| S12.P23 | SDK 1.3.0: a signal and a stated ending | S12.P13 | P C |  |  | |
| S12.P24 | The host cancels what it stops waiting for | S12.P17, S12.P23 | B | deferrable | L245 | |
| S12.P25 | The core gets the protocol port, the verdict and Stop | S12.P3, S12.P14 | B |  | L238, L241 | |
| S12.P26 | The help chat runs on the core | S12.P4, S12.P25 |  |  |  | |
| S12.P27 | Carina runs on the core | S12.P12, S12.P25 | B |  | L240 | |
| S12.P28 | The Salon's text passes run on the core | S12.P25 |  |  |  | |
| S12.P29 | The Salon's native loop runs on the core | S12.P24, S12.P28 | ! | deferrable |  | |
| S12.P30 | The leftovers go | S12.P22, S12.P26, S12.P27, S12.P29 | n |  |  | |
| S12.P31 | defineTool, and run_custom as its first tool | S12.P1 | B |  | L249 | |
| S12.P32 | The document and picture tools | S12.P31 | n |  |  | |
| S12.P33 | Wardrobe, Inventory, memory, mail and logs | S12.P31 | B |  |  | |
| S12.P34 | The rest of the tools | S12.P31, S5.P5 | B |  |  | |
| S12.P35 | The lists come from the specs | S12.P32, S12.P33, S12.P34 | n |  |  | |

### Stage 16: reads at scale

Narrow transcript reads and the chat list door, on the code the chat doors left; the store listing that the volumes and the document enumerator stand on; the main repositories moved to tables.

| Row | Phase | Needs | Flags | Live | Closes | Done |
|---|---|---|---|---|---|---|
| S13.P16 | The transcript reads and the chat list door | S13.P3, S13.P4, S13.P5, S13.P15 | n |  |  | |
| S13.P17 | Transcript reads in the routes | S13.P16, S7.P14 | n |  |  | |
| S13.P18 | Transcript reads in the turn and the jobs | S13.P16, S7.P24, S7.P25 | n |  |  | |
| S13.P19 | The other transcript reads | S13.P16, S7.P12 | n |  |  | |
| S13.P20 | Chat lists in the routes | S13.P16 | B |  |  | |
| S13.P21 | Chat lists in the services and jobs | S13.P16, S4.P16 | n |  |  | |
| S13.P22 | A store is asked for its paths | S13.P15 | n |  |  | |
| S13.P23 | Memories without their vectors | S13.P14, S13.P15, S11.P12, S14.P14 | B |  |  | |
| S13.P24 | Long loops in memory, jobs and start-up | S13.P14, S4.P25 | n |  |  | |
| S13.P28 | No findAll on a large table | S13.P20, S13.P21, S13.P22, S13.P23, S1.P10, S1.P28 | n |  |  | |
| S3.P19 | Small main repositories use tables | S3.P14 | n |  |  | |
| S3.P20 | Chats, characters and memories use tables | S3.P16, S3.P19 | B |  |  | |
| S3.P21 | Jobs, embedding status and profiles use tables | S3.P19, S4.P13 | n |  |  | |

### Stage 17: the API parses from the contract

Strict bodies parsed from the contract, family by family; one route family for the consoles; expected values on projects, groups, templates, state, messages, items, standing facts and a chat's scene (D7).

| Row | Phase | Needs | Flags | Live | Closes | Done |
|---|---|---|---|---|---|---|
| S5.P9 | The contract parses, on three small families | S5.P8 | B |  |  | |
| S5.P10 | Sweep: settings and system | S5.P9, S2.P1 | B |  |  | |
| S5.P11 | Sweep: profiles, keys, plugins | S5.P9 | B |  |  | |
| S5.P12 | Sweep: memories | S5.P9, S5.P2, S3.P21, S13.P11 | B |  |  | |
| S5.P14 | Sweep: characters | S5.P9 | B W |  |  | |
| S5.P15 | Sweep: projects, groups, tags, templates, scenarios | S5.P9 | B |  |  | |
| S5.P16 | Sweep: item families | S5.P9 | B |  |  | |
| S5.P17 | Sweep: chat actions | S5.P9, S7.P14, S7.P18, S7.P20, S7.P26 | B W |  |  | |
| S5.P18 | Sweep: the rest of chats | S5.P9, S7.P14, S7.P18, S7.P20, S7.P27 | B |  |  | |
| S5.P19 | Sweep: themes and tools | S5.P9, S15.P12 | B | deferrable |  | |
| S5.P20 | One conversation route family | S5.P7, S5.P9, S7.P27, S13.P5 | B W |  |  | |
| S5.P21 | A request over everything says so | S5.P11, S5.P12, S5.P16, S5.P17 | B C W |  |  | |
| S5.P22 | Expected values, on projects, groups and templates | S5.P8, S5.P9, S5.P15, S2.P5, S2.P13 | B W |  |  | |
| S5.P24 | State, aesthetics, whole lists and option maps | S5.P10, S5.P11, S5.P14, S5.P15, S5.P18, S5.P22, S2.P1, S2.P8, S2.P19 | B W |  |  | |
| S5.P25 | Message edits and memories | S5.P12, S5.P18, S5.P22, S7.P14 | B W |  |  | |
| S5.P30 | Expected values, on Wardrobe and Inventory items | S5.P16, S5.P22, S2.P2, S2.P15, S2.P16 | B W | deferrable |  | |
| S5.P31 | Expected values, on Atlas entries and disguises | S5.P16, S5.P30 | B W |  |  | |
| S5.P32 | Accepting standing facts over a changed file | S5.P15, S5.P17, S5.P22, S2.P6 | B W | deferrable |  | |
| S5.P33 | Expected values, on a chat's scene | S5.P17, S5.P22, S2.P5, S7.P26 | B W |  |  | |

### Stage 18: document stores: one interface

Path types, one question about a path, one writer for content, the two volumes, and the end of the store-kind question. Symbolic links and held uploads are handled only here (D9, D10). Expected values on characters follow, on the required preconditions.

| Row | Phase | Needs | Flags | Live | Closes | Done |
|---|---|---|---|---|---|---|
| S8.P13 | The path types |  | n W C |  |  | |
| S8.P14 | Store code takes StorePath | S8.P13 | n |  |  | |
| S8.P15 | The rest of the tree uses StoreKey | S8.P14 | B |  |  | |
| S8.P16 | The contract suite | S8.P1, S8.P2, S8.P3, S8.P4, S8.P5, S8.P6, S8.P7, S8.P8, S8.P9, S8.P10, S8.P11, S8.P12 | n |  |  | |
| S8.P17 | lookAt and Place | S8.P14, S8.P16, S1.P16, S1.P24 | n |  |  | |
| S8.P18 | The document core and the tools ask lookAt | S8.P17 | B |  |  | |
| S8.P19 | Everyone else asks lookAt, and the old questions go | S8.P18 | n |  |  | |
| S8.P20 | placeContent for text and uploads | S8.P11, S8.P16, S8.P17, S2.P14, S3.P13, S4.P20 | n ! |  |  | |
| S8.P21 | placeContent for files on disk, second links and moves | S8.P20, S9.P2, S11.P8 | B |  |  | |
| S8.P22 | Preconditions are required in the repository | S8.P21, S1.P12, S2.P19, S4.P20 | B |  |  | |
| S8.P23 | The database volume | S8.P17, S8.P22 | n |  |  | |
| S8.P24 | One lock and one writer for a folder's disk | S8.P12, S4.P18 | B ! | deferrable |  | |
| S8.P25 | The folder volume | S8.P22, S8.P24 | n |  |  | |
| S8.P26 | One copy, one move, one hard link | S8.P23, S8.P25 | n ! | deferrable |  | |
| S8.P27 | Folders in the volumes | S8.P26, S13.P22, S1.P24 | B |  |  | |
| S8.P28 | Uploads and replaces go through put and replace | S8.P23, S8.P25 | B W |  |  | |
| S8.P29 | The document core stands on the volume | S8.P26 | n |  |  | |
| S8.P30 | The kind question leaves the domain and tool code | S8.P28, S8.P29 | n |  |  | |
| S8.P31 | The kind question leaves the routes, jobs and transfer code | S8.P30 | n |  |  | |
| S8.P32 | Remove what was replaced | S8.P31 | n |  |  | |
| S5.P23 | Expected values, on characters | S5.P14, S5.P15, S5.P22, S2.P13, S2.P17, S8.P22 | B W ! | deferrable |  | |

### Stage 19: the store index and its schema

The lease, the index writer, why a file is closed (D11), keys, status, and open documents by link id. Six migrations, each a stop. Then the old filter layer goes.

| Row | Phase | Needs | Flags | Live | Closes | Done |
|---|---|---|---|---|---|---|
| S9.P7 | The lease, for long work | S9.P1, S1.P24, S8.P24, S15.P4 | B | deferrable | L178 | |
| S9.P8 | The lease, for writers in the store code and the document core | S9.P7, S8.P27, S8.P28, S8.P29, S10.P8 | n |  |  | |
| S9.P9 | The lease, for everyone else, and the claims go | S9.P8, S4.P18, S10.P8, S11.P8 |  |  |  | |
| S9.P10 | The index writer, for the scanner, the watcher and the reindex | S9.P2, S9.P7, S2.P5, S3.P13, S6.P14, S8.P22 | n |  |  | |
| S9.P11 | The index writer, for disk changes, conversions and groups | S9.P10, S6.P14, S8.P21 | n |  |  | |
| S9.P12 | The index writer, for the rest, and named setters | S9.P11, S6.P14, S11.P8 | n |  |  | |
| S9.P13 | Why a file is closed is recorded, and any text file can close itself | S9.P12, S10.P2, S14.P15 | B M ! | deferrable |  | |
| S9.P14 | The memory of closed files goes | S9.P13 | B ! | required |  | |
| S9.P15 | Derived text names its source | S9.P12, S9.P13, S14.P15 | B M | deferrable |  | |
| S9.P16 | Album records get a table, and a caption one home | S9.P5, S9.P15, S13.P22, S14.P15 | B M C | deferrable |  | |
| S9.P17 | Keys, groups and tables at open | S9.P12, S9.P16, S14.P15, S3.P6, S4.P19 | M ! | deferrable |  | |
| S9.P18 | What the keys replaced goes | S9.P17 |  |  |  | |
| S9.P19 | Settings, results and counts apart | S9.P9, S9.P17 | M C W | deferrable |  | |
| S9.P20 | An open document knows its file | S9.P12, S4.P18, S6.P14, S8.P17, S10.P4, S11.P13, S14.P15 | B M | deferrable |  | |
| S9.P21 | The document core stops sweeping by path | S9.P20 | B |  |  | |
| S9.P22 | The other sweepers | S9.P21 | n |  |  | |
| S9.P23 | One inventory for both conversions | S9.P13, S9.P16, S9.P20, S1.P24, S3.P6 | B W |  |  | |
| S3.P22 | The dedicated-database repositories use tables | S3.P13, S3.P19, S9.P13, S9.P15, S9.P19 | B |  |  | |
| S3.P23 | The old filter layer is deleted | S3.P17, S3.P18, S3.P20, S3.P21, S3.P22 |  |  |  | |

### Stage 20: document acts

One order of gates, one enumerator and one act for each verb, on the finished store interface and index.

| Row | Phase | Needs | Flags | Live | Closes | Done |
|---|---|---|---|---|---|---|
| S10.P10 | The gates move below the tools | S10.P9 | n |  |  | |
| S10.P11 | One question for what a character may see | S10.P10, S9.P14, S1.P17 | ! |  |  | |
| S10.P12 | "Missing" is established | S10.P6, S1.P6, S5.P8, S8.P29 | B |  |  | |
| S10.P13 | One enumerator | S10.P5, S10.P6, S10.P11, S10.P12, S1.P17, S8.P27, S13.P22 | B | deferrable |  | |
| S10.P14 | The other listings use it | S10.P13 | B |  |  | |
| S10.P15 | The acts, starting with delete | S10.P8, S10.P10, S10.P12, S1.P2, S4.P18, S5.P8, S6.P3, S8.P29, S9.P21, S12.P1, S13.P4 | B W | deferrable | L193 | |
| S10.P16 | Move, rename and copy | S10.P15, S8.P29, S9.P21 | B |  |  | |
| S10.P17 | Write and edit | S10.P2, S10.P3, S10.P16, S5.P22, S8.P29 | B ! | deferrable |  | |
| S10.P18 | Open and close | S10.P4, S10.P17 | B |  |  | |
| S10.P19 | Folders | S10.P13, S10.P16, S8.P27 | B |  |  | |
| S10.P25 | Files moved into and out of a project | S5.P8, S8.P31 | n |  |  | |
| S10.P20 | The blob tools | S10.P14, S10.P17, S8.P18 | n |  |  | |
| S10.P21 | Front matter: stores, mail and history | S10.P2, S9.P13 | B |  |  | |
| S10.P22 | Front matter: characters, items and the rest | S10.P21, S2.P16, S2.P17 | B |  |  | |
| S10.P23 | Names go out through the outward door | S10.P15, S1.P8, S7.P29, S7.P30 | B |  |  | |
| S10.P24 | What the acts replaced goes | S10.P15, S10.P16, S10.P17, S10.P18, S10.P19, S10.P20, S10.P22, S4.P20 | n |  |  | |
| S13.P26 | doc_list_files has an end | S10.P13 | B |  |  | |

### Stage 21: start-up, repairs and ownership

Start-up phases that report, one table of repairs, deletes through one door with a record of intent, the exclusive scope and the safety copy. S11.P15 runs before S15.P16, which lists its start-up phase.

| Row | Phase | Needs | Flags | Live | Closes | Done |
|---|---|---|---|---|---|---|
| S15.P13 | A phase returns an outcome | S15.P1, S15.P12 |  |  |  | |
| S15.P14 | No phase drops what it knows | S15.P7, S15.P13, S1.P10 | B |  |  | |
| S15.P15 | What start-up could not do is shown | S15.P14 | B W | deferrable |  | |
| S11.P15 | The record of intent | S11.P12, S11.P13, S3.P9, S3.P10, S6.P8, S15.P13 | M | deferrable |  | |
| S15.P16 | One table of repairs, used by start-up | S15.P1, S15.P4, S15.P5, S15.P14, S9.P6, S9.P17, S11.P15 | B |  |  | |
| S15.P17 | A restore and a wipe run the table | S15.P3, S15.P16, S4.P2, S14.P3 | B | deferrable |  | |
| S11.P16 | deleteEntity, and the small kinds | S11.P14, S11.P15, S1.P28, S3.P14, S6.P8 | B |  |  | |
| S11.P17 | Projects, groups and histories on deleteEntity | S11.P3, S11.P16 | n |  |  | |
| S11.P18 | Chats on deleteEntity | S11.P2, S11.P16, S3.P16, S6.P11, S7.P27 | ! |  |  | |
| S11.P19 | Characters on deleteEntity | S11.P1, S11.P4, S11.P18, S2.P13, S4.P25, S13.P4 | B ! | deferrable |  | |
| S6.P24 | Message subjects go | S6.P3, S11.P1, S11.P19 |  |  |  | |
| S11.P20 | What the door replaced is deleted | S11.P17, S11.P18, S11.P19 | n |  |  | |
| S11.P21 | A held letter is delivered once | S11.P15 | B |  |  | |
| S11.P22 | The exclusive scope | S11.P12, S4.P2, S4.P15, S15.P17 | B W | deferrable |  | |
| S11.P23 | A failed restore puts the old data back | S11.P22, S15.P13, S15.P17, S16.P4 | B W ! | deferrable |  | |
| S11.P24 | Offer to delete a project's or group's store | S11.P17 | B W |  |  | |

### Stage 22: transfer

An import that ends with a restore's repairs, the older repairs judged, ids that say what they name, arrival descriptors for every kind, and a backup written as it is read.

| Row | Phase | Needs | Flags | Live | Closes | Done |
|---|---|---|---|---|---|---|
| S14.P27 | An import ends with the same repairs as a restore | S15.P17, S6.P7 | B | deferrable |  | |
| S14.P16 | Every older repair is judged | S14.P15 | B |  |  | |
| S14.P18 | Ids say what they name |  | n |  |  | |
| S14.P19 | The id table is derived | S14.P10, S14.P18, S11.P13 | B |  |  | |
| S14.P20 | Arrival descriptors: tags, templates, projects, groups and their links | S14.P6, S14.P7, S14.P19, S11.P6, S3.P6 | B |  |  | |
| S14.P21 | Arrival: characters and memories | S14.P8, S14.P20, S11.P5 | B |  |  | |
| S14.P22 | Arrival: chats and what hangs on them | S14.P3, S14.P4, S14.P5, S14.P10, S14.P21, S7.P12, S3.P17, S6.P18, S12.P8, S9.P20, S11.P25 | ! | deferrable |  | |
| S14.P23 | Arrival: profiles, settings and the other small kinds | S14.P20, S15.P3 |  |  |  | |
| S14.P24 | Arrival: document stores and stored files | S14.P9, S14.P11, S14.P20, S14.P27, S8.P31, S9.P19, S11.P8 | B | deferrable |  | |
| S14.P25 | What the descriptors replaced goes | S14.P21, S14.P22, S14.P23, S14.P24 |  |  |  | |
| S14.P26 | A backup is written as it is read | S14.P13, S13.P14, S13.P15 |  | deferrable |  | |
| S13.P25 | Long loops everywhere else | S13.P14, S13.P22, S8.P27, S14.P26 | n | deferrable |  | |

### Stage 23: the CLI asks the server

The maintenance registry run by the server, and store previews that are the first half of the act.

| Row | Phase | Needs | Flags | Live | Closes | Done |
|---|---|---|---|---|---|---|
| S16.P9 | The pass is a registry | S1.P13, S1.P28, S9.P6, S11.P15, S12.P8 | B |  |  | |
| S16.P10 | The database sweeps can be planned | S16.P9, S9.P18 | B |  |  | |
| S16.P11 | The file and chat sweeps can be planned | S16.P10, S13.P14, S13.P24 | n |  |  | |
| S16.P12 | The maintenance route | S16.P11, S5.P9 |  |  |  | |
| S16.P13 | The CLI's maintenance commands ask the server, and the SQL engine goes | S16.P5, S16.P12 | B C | deferrable | L296 | |
| S16.P14 | Writes and copies start with a plan | S8.P26, S8.P28, S9.P8 | n |  |  | |
| S16.P15 | Deletes start with a plan | S16.P14, S8.P27, S1.P2 | n |  |  | |
| S16.P16 | The four plan actions | S16.P15, S5.P9 |  |  |  | |
| S16.P17 | stores write and stores copy ask for their preview | S16.P16 | B C |  | L299 | |
| S16.P18 | stores delete and stores rmdir ask for their preview | S16.P17 | B C | deferrable |  | |
| S16.P19 | The act keeps to what the preview showed | S16.P18, S8.P28, S5.P22 | B C |  |  | |
| S16.P20 | The rules files and the last leftovers | S16.P13, S16.P18 | C n |  |  | |

### Stage 24: the end of the API sweeps

The library routes, once the store and document code under them has settled; the last allowlist entry; then repeats, operations below the route, and the last of the old wrappers.

| Row | Phase | Needs | Flags | Live | Closes | Done |
|---|---|---|---|---|---|---|
| S5.P13 | Sweep: library | S5.P9, S8.P31, S10.P19, S10.P25 | B |  |  | |
| S5.P34 | Captions, and the end of the allowlist | S5.P13, S5.P22, S5.P23, S5.P24, S5.P25, S5.P30, S5.P31, S5.P32, S5.P33, S9.P16 | B W |  |  | |
| S5.P26 | A create can be repeated | S5.P9, S5.P10, S5.P11, S5.P12, S5.P13, S5.P14, S5.P15, S5.P16, S5.P17, S5.P18, S5.P19, S5.P20 | B W | deferrable |  | |
| S5.P27 | Operations: settings, profiles, plugins, memory, the lock | S5.P10, S5.P11, S5.P12, S5.P19, S3.P21, S6.P2, S15.P12 | n |  |  | |
| S5.P28 | Operations: pictures, templates, rosters, imports, chat files | S5.P5, S5.P13, S5.P14, S5.P15, S5.P18, S2.P13, S14.P20 | B |  |  | |
| S5.P29 | The old way goes | S5.P10, S5.P11, S5.P12, S5.P13, S5.P14, S5.P15, S5.P16, S5.P17, S5.P18, S5.P19, S5.P20, S5.P27, S5.P28, S7.P14, S7.P18, S7.P20, S7.P27, S8.P28, S10.P18, S10.P19, S10.P25, S11.P20 | B |  |  | |

### Stage 25: tests on the honest helpers

The suites move to the stand-in and the real instance once the code they test has stopped moving. Then silence stops being the default in tests.

| Row | Phase | Needs | Flags | Live | Closes | Done |
|---|---|---|---|---|---|---|
| S17.P13 | Suites move: tools, document editing, research | S17.P10, S17.P11, S17.P12, S1.P28 |  |  |  | |
| S17.P14 | Suites move: memory, embedding, history | S17.P10, S17.P11, S17.P12, S1.P28 |  |  |  | |
| S17.P15 | Suites move: services, chat, disguises, storyteller | S17.P10, S17.P11, S17.P12, S1.P28 |  |  |  | |
| S17.P16 | Suites move: document stores and files | S17.P10, S17.P11, S17.P12, S1.P28 |  |  |  | |
| S17.P17 | Suites move: import, export, backup | S17.P10, S17.P11, S17.P12, S1.P28 |  |  |  | |
| S17.P18 | Suites move: background jobs | S17.P10, S17.P11, S17.P12, S1.P28 |  |  |  | |
| S17.P19 | Suites move: Pascal, inventory, wardrobe, atlas, characters, projects, image generation | S17.P10, S17.P11, S17.P12, S1.P28 |  |  |  | |
| S17.P20 | The old helpers go, and silence is no longer the default | S17.P13, S17.P14, S17.P15, S17.P16, S17.P17, S17.P18, S17.P19, S3.P23 |  |  |  | |
| S17.P33 | The child's fence, after the child has shrunk | S17.P3, S17.P11, S4.P20, S4.P25, S4.P26 |  |  |  | |

### Stage 26: layers and rules

The layering baseline goes to nothing, and each rules section names what holds it.

| Row | Phase | Needs | Flags | Live | Closes | Done |
|---|---|---|---|---|---|---|
| S17.P22 | Migrations and the whole server in the map | S17.P21 | n |  |  | |
| S17.P23 | The rules the data layer reads | S17.P21, S17.P22, S8.P13, S9.P12, S9.P13, S10.P22 | n W |  |  | |
| S17.P24 | The transcript is a domain | S17.P21, S7.P31 | n W |  |  | |
| S17.P25 | The child's plumbing | S17.P21, S4.P20, S4.P25 | n |  |  | |
| S17.P26 | Asking for a job from below | S17.P25, S4.P9, S4.P13, S4.P26 |  |  |  | |
| S17.P27 | Leaves of lib/services that domains use | S17.P21, S12.P8, S12.P14, S12.P30, S7.P30 | n |  |  | |
| S17.P28 | Pascal, the key file and the transfer readers | S17.P21, S15.P12, S14.P14, S14.P25 | n |  |  | |
| S17.P29 | What domains took from the API layer | S5.P8, S5.P29, S10.P24 |  |  |  | |
| S17.P30 | The store hydrators | S17.P23, S1.P26, S2.P18, S3.P20 | n ! | deferrable |  | |
| S17.P31 | Effects go back to the caller | S17.P24, S17.P25, S17.P26, S17.P27, S17.P28, S17.P29, S17.P30, S6.P13, S6.P23, S7.P30, S10.P24, S12.P35 |  |  |  | |
| S17.P32 | No cycles, no baseline | S17.P23, S17.P24, S17.P25, S17.P26, S17.P27, S17.P28, S17.P29, S17.P30, S17.P31, S4.P20, S11.P18, S12.P35 |  |  |  | |
| S17.P34 | What holds each rule: data, stores, platform | S17.P5, S1.P28, S2.P21, S3.P23, S4.P26, S5.P34, S6.P25, S8.P32, S9.P23, S10.P24, S11.P20, S13.P28, S14.P25, S15.P17, S16.P20 |  |  |  | |
| S17.P35 | What holds each rule: the rest | S17.P34, S7.P31, S12.P35 |  |  |  | |

### Follow-ups: cases the landed rows left

Rows added during the run. Each gathers cases that landed rows left behind and that no later row owns: from the rows' own reports, their second readers, and the audit of the landed commits. They go ahead of ordinary rows, after the rows that a long chain of other rows waits on and after the stage 1 fixes.

| Row | Phase | Needs | Flags | Live | Closes | Done |
|---|---|---|---|---|---|---|
| S1.P29 | Cases left by S1.P3 | S1.P3 | B |  | #1246 (L305), #1247 (L306) | 2026-12-28 |
| S2.P24 | Cases left by S2.P22 | S2.P22 | B |  | #1239 (L307) | 2026-12-28 |
| S4.P28 | Cases left by S4.P3, S4.P27, S4.P2 | S4.P3, S4.P27, S4.P2 | B |  | #1249 (L308) | 2026-12-28 |
| S4.P29 | Cases left by S4.P3 | S4.P3 |  |  |  | 2026-12-28 |
| S3.P24 | Cases left by S3.P1 | S3.P1 |  |  |  | 2026-12-28 |
| S8.P33 | Cases left by S8.P2, S8.P3 | S8.P2, S8.P3 | B |  | #1242 (L309), #1243 (L310) | 2026-12-28 |
| S10.P26 | Cases left by S10.P1 | S10.P1 | B |  | #1240 (L311), #1241 (L312) | 2026-12-28 |
| S17.P36 | Cases left by S17.P1, S17.P11 | S17.P1, S17.P11 | B |  | #1248 (L313) | 2026-12-28 |
| S17.P37 | Cases left by S17.P1, S17.P5, S17.P10 | S17.P1, S17.P5, S17.P10 |  |  |  | 2026-12-28 |
| S13.P29 | Cases left by S13.P6, S13.P13 | S13.P6, S13.P13 | B |  | #1244 (L314), #1245 (L315) | 2026-12-28 |
| S13.P30 | Cases left by S13.P13, S13.P3 | S13.P13, S13.P3 |  |  |  | 2026-12-28 |
| S14.P28 | Cases left by S14.P1, S14.P2, S14.P3 | S14.P1, S14.P2, S14.P3 | B |  | #1256 (L316), #1257 (L317), #1258 (L318), #1259 (L319) | 2026-12-28 |
| S15.P19 | Cases left by S15.P1, S15.P2 | S15.P1, S15.P2 | B |  | #1253 (L320), #1254 (L321), #1255 (L322) | 2026-12-28 |
| S12.P38 | Cases left by S12.P1, S12.P2 | S12.P1, S12.P2 | B |  | #1260 (L323), #1261 (L324), #1262 (L325), #1263 (L326), #1264 (L327), #1265 (L328), #1266 (L329) | 2026-12-28 |
| S12.P39 | Cases left by S12.P2, S12.P4, S12.P5 | S12.P2, S12.P4, S12.P5 | B |  | #1266 (L329), #1280 (L330), #1281 (L331), #1282 (L332), #1283 (L333), #1284 (L334) | 2026-12-28 |
| S12.P40 | Cases left by S12.P5, S12.P2 | S12.P5, S12.P2 | B |  | #1312 (L335), #1313 (L336) | 2026-12-29 |
| S8.P34 | Cases left by S8.P4, S8.P1 | S8.P4, S8.P1 | B |  | #1267 (L337), #1268 (L338), #1269 (L339), #1270 (L340), #1271 (L341) | 2026-12-28 |
| S9.P24 | Cases left by S9.P3 | S9.P3 | B |  | #1250 (L342), #1251 (L343), #1252 (L344) | 2026-12-28 |
| S1.P30 | Cases left by S1.P2, S1.P5 | S1.P2, S1.P5 | B |  | #1276 (L345), #1277 (L346), #1278 (L347), #1279 (L348) | 2026-12-28 |
| S11.P26 | Cases left by S11.P12, S11.P6 | S11.P12, S11.P6 | B |  | #1289 (L349), #1290 (L350), #1291 (L351), #1292 (L352) | 2026-12-28 |
| S7.P33 | Cases left by S7.P32, S7.P11 | S7.P32, S7.P11 | B |  | #1272 (L353), #1273 (L354), #1274 (L355), #1275 (L356) | 2026-12-28 |
| S7.P34 | Cases left by S7.P11 | S7.P11 |  |  |  | 2026-12-28 |
| S6.P26 | Cases left by S6.P3 | S6.P3 | B |  | #1303 (L357), #1304 (L359) | 2026-12-28 |
| S3.P25 | Cases left by S3.P5, S3.P6 | S3.P5, S3.P6 | B |  | #1298 (L360) | 2026-12-28 |
| S4.P30 | Cases left by S4.P1, S4.P5 | S4.P1, S4.P5 | B |  | #1285 (L361), #1286 (L362), #1287 (L363), #1288 (L364) | 2026-12-28 |
| S4.P31 | Cases left by S4.P5 | S4.P5 |  |  |  |  |
| S2.P25 | Cases left by S2.P1 | S2.P1 | B |  | #1296 (L365), #1297 (L366) | 2026-12-28 |
| S10.P27 | Cases left by S10.P2, S10.P1 | S10.P2, S10.P1 | B |  | #1293 (L367), #1294 (L368), #1295 (L369) | 2026-12-28 |
| S17.P38 | Cases left by S17.P11, S17.P5, S17.P10, S17.P3 | S17.P11, S17.P5, S17.P10, S17.P3 |  |  |  | 2026-12-28 |
| S13.P31 | Cases left by S13.P6, S13.P3, S13.P1, S13.P13 | S13.P6, S13.P3, S13.P1, S13.P13 | B W |  | L370, L371, L372 |  |
| S13.P32 | Cases left by S13.P13 | S13.P13 |  |  |  | 2026-12-28 |
| S14.P29 | Cases left by S14.P1, S14.P3, S14.P2 | S14.P1, S14.P3, S14.P2 | B |  | #1299 (L373), #1300 (L374) | 2026-12-28 |
| S15.P20 | Cases left by S15.P2, S15.P1 | S15.P2, S15.P1 | B |  | L375 |  |
| S12.P41 | Cases left by S12.P2, S12.P36, S12.P4, S12.P1, S12.P5 | S12.P2, S12.P36, S12.P4, S12.P1, S12.P5 | B |  | #1319 (L376), #1320 (L377), #1321 (L378), #1322 (L379) | 2026-12-28 |
| S8.P35 | Cases left by S8.P4, S8.P1 | S8.P4, S8.P1 | B |  | L380, L381, L382 |  |
| S9.P25 | Cases left by S9.P3 | S9.P3 | B |  | #1238 (L383) | 2026-12-28 |
| S1.P31 | Cases left by S1.P2, S1.P5 | S1.P2, S1.P5 | B |  | #1325 (L384), #1326 (L385) | 2026-12-28 |
| S11.P27 | Cases left by S11.P12 | S11.P12 | B |  | L386 |  |
| S7.P35 | Cases left by S7.P11 | S7.P11 |  |  |  | 2026-12-28 |
| S6.P27 | Cases left by S6.P3 | S6.P3 | B |  | #1347 (L387) | 2026-12-29 |
| S3.P26 | Cases left by S3.P5, S3.P3, S3.P6 | S3.P5, S3.P3, S3.P6 | B |  | L388 |  |
| S4.P32 | Cases left by S4.P1 | S4.P1 |  |  |  |  |
| S2.P26 | Cases left by S2.P1 | S2.P1 |  |  |  |  |
| S8.P36 | Cases left by S8.P4 | S8.P4 | B |  | L389 |  |
| S3.P27 | Cases left by S3.P6 | S3.P6 | B |  | L390 |  |
| S4.P33 | Cases left by S4.P2 | S4.P2 |  |  |  |  |
| S9.P26 | Cases left by S9.P25 | S9.P25 | B |  | L391 |  |
| S2.P27 | Cases left by S2.P24 | S2.P24 | B |  | L392 |  |
| S10.P28 | Cases left by S10.P26 | S10.P26 | B |  | L393, L394 |  |
| S17.P39 | Cases left by S17.P36 | S17.P36 |  |  |  | 2026-12-28 |
| S13.P33 | Cases left by S13.P29 | S13.P29 |  |  |  | 2026-12-28 |
| S8.P37 | Cases left by S8.P33 | S8.P33 | B |  | L395, L396, L397, L398 |  |
| S8.P38 | Cases left by S8.P33 | S8.P33 |  |  |  |  |
| S1.P32 | Cases left by S1.P29 | S1.P29 | B |  | L399, L400 |  |
| S4.P34 | Cases left by S4.P28 | S4.P28 | B |  | L401 |  |
| S2.P28 | Cases left by S2.P24 | S2.P24 | B |  | L402 |  |
| S10.P29 | Cases left by S10.P26 | S10.P26 | B |  | L403 |  |
| S17.P40 | Cases left by S17.P36 | S17.P36 | B |  | L404 |  |
| S13.P34 | Cases left by S13.P29 | S13.P29 | B |  | #1332 (L405) | 2026-12-28 |
| S8.P39 | Cases left by S8.P33 | S8.P33 | B |  | L406, L407 |  |
| S1.P33 | Cases left by S1.P29 | S1.P29 |  |  |  |  |
| S4.P35 | Cases left by S4.P30 | S4.P30 | B |  | L408 |  |
| S12.P42 | Cases left by S12.P38 | S12.P38 | B |  | #1334 (L409), #1335 (L410), #1336 (L411), #1337 (L412), #1338 (L413), #1339 (L414) | 2026-12-28 |
| S12.P43 | Cases left by S12.P39, S12.P38 | S12.P39, S12.P38 | B |  | L415 |  |
| S9.P27 | Cases left by S9.P24 | S9.P24 | B |  | L416, L417 |  |
| S15.P21 | Cases left by S15.P19 | S15.P19 | B |  | L418 |  |
| S14.P30 | Cases left by S14.P28 | S14.P28 | B |  | #1352 (L419), #1353 (L420), #1354 (L421), #1355 (L422) | 2026-12-29 |
| S8.P40 | Cases left by S8.P34 | S8.P34 | B |  | L423 |  |
| S1.P34 | Cases left by S1.P30 | S1.P30 | B |  | L424, L425, L426 |  |
| S1.P35 | A private fix | S1.P8 | B |  | private | 2026-12-31 |
| S1.P36 | A private fix | S1.P4 | B |  | private | 2026-12-31 |
| S1.P37 | A private fix | S1.P35 | B |  | private |  |
| S1.P38 | A private fix | S1.P35 | B W |  | private |  |
| S3.P28 | Cases left by S3.P24 | S3.P24 |  |  |  |  |
| S17.P41 | Cases left by S17.P37, S17.P38 | S17.P37, S17.P38 |  |  |  |  |
| S11.P28 | Cases left by S11.P26 | S11.P26 | B |  | L427, L428, L429, L430 |  |
| S7.P36 | Cases left by S7.P33 | S7.P33 |  |  |  | 2026-12-28 |
| S10.P30 | Cases left by S10.P27 | S10.P27 |  |  |  |  |
| S12.P44 | Cases left by S12.P38, S12.P39 | S12.P38, S12.P39 | B |  | L431, L432, L433 |  |
| S9.P28 | Cases left by S9.P24 | S9.P24 | B |  | L434 |  |
| S9.P29 | Cases left by S9.P2 | S9.P2 | B |  | #1472 |  |
| S9.P30 | A private fix | S9.P6 | B C |  | private | 2026-12-31 |
| S9.P31 | A sync into a switched-off store is refused |  | B C |  | #1499 | 2026-12-31 |
| S9.P32 | A switched-off store takes no write of any kind | S9.P31 | B ! |  | #1507 | 2026-12-31 |
| S9.P33 | Switching a store off freezes it *(parts)* | S9.P32 | B W C ! | may not be deferred | #1512, #1527, #1529 | 2026-12-31 |
| S9.P34 | A private fix | S9.P30 | B |  | private | 2027-01-02 |
| S4.P36 | A chat returned to Moderated ends its unfinished danger checks | S4.P6 | B |  | #1665 (item 1) | 2027-01-01 |
| S15.P22 | A missing mount index stops the start |  | B W ! |  | #1690 | 2027-01-02 |
| S15.P23 | A deliberate way to start without the mount index | S15.P22 | B C |  |  |  |
| S7.P38 | In Turns mode a round is everyone, every round |  | B |  | #1233 |  |
| S14.P31 | Cases left by S14.P28 | S14.P28 | B |  | L435, L436 |  |
| S14.P32 | Skip adds what is missing from a store and changes nothing that is there | S14.P6 | B |  | #1701 | 2027-01-02 |
| S3.P29 | Cases left by S3.P24 | S3.P24 |  |  |  |  |
| S17.P42 | Cases left by S17.P37, S17.P38 | S17.P37, S17.P38 |  |  |  |  |
| S7.P37 | Cases left by S7.P33 | S7.P33 | B |  | #1330 (L437) | 2026-12-28 |

## 5. Stops for the owner

Until 2026-12-28 the rows below stopped for the owner. By D17 and D18 they no longer wait, and what the owner gets instead is said under each heading. A row still stops when it meets one of the cases the command lists: a decision the spec did not make, a security finding, or checks failed twice.

### Migrations

Each of these is built and checked, then held while the coordinator runs the migration on the scratch instance and on a copy of a large instance, with row counts before and after; then it lands (D18). The owner gets the table of results before next starting one of their own instances on this code, which is when the migrations run there.

| Row | Stage | Migration | What it does |
|---|---|---|---|
| S14.P17 | 3 | `date-imported-chat-seats-v1` | Main database. In a chat that carries its SillyTavern record, dates the first seats from the oldest line; in any chat, corrects a date of the last message that is more than an hour late. Landed 2026-12-31. Proved on copies: 1 of 182 chats and 9 of 1,440 had seats dated, as predicted from the data beforehand; no date of a last message moved; no other column and no line changed; it did not run a second time. |
| S3.P8 | 8 | `add-created-at-indexes-v1` | Main database. Adds the `createdAt` indexes an instance lacks (up to 35; 27 were only ever made by use). No row changes. |
| S11.P25 | 8 | `chat-rows-belong-to-a-chat-v1` | Main database. Deletes the rows of `chat_messages` and `chat_documents` whose chat is gone, then copies both tables to add the foreign key to `chats`. It needs room on the disk for the copy. Also high risk. |
| S12.P8 | 10 | `add-autonomous-run-usage-v1` | Main database. Creates one table and adds a starting row for each run under way. |
| S6.P16 | 13 | `add-chat-lines-version-columns-v1` | Main database. Adds four columns to `chats` and marks the copies that exist as up to date, so nothing is rendered or classified again. |
| S6.P23 | 13 | `drop-compiled-identity-stacks-v1` | Main database. Drops one column of `chats` that nothing reads any more. |
| S13.P27 | 14 | `add-memories-source-message-index-v1` | Main database. Adds one index. No row changes. Runs only if S7.P14 measures more than 100 ms. |
| S9.P13 | 19 | `record-link-policy-facts-v1` | Mount index. Adds two columns and records for every link why it is closed. It may close files that were open; it opens none. It says how many it closed. Also high risk. |
| S9.P15 | 19 | `add-link-derived-source-v1` | Mount index. Adds one column that names the source of a link's extracted text, and clears old extracted text that a document no longer uses. |
| S9.P16 | 19 | `move-album-records-v1` | Mount index. New table. Moves album records and captions out of `extractedText`. Nothing is dropped. |
| S9.P17 | 19 | `mount-index-foreign-keys-v1` | Mount index. Two new tables. Rebuilds the index tables with foreign keys, deletes what hangs on links that are gone, and moves links whose file or store is gone to a holding table. Also high risk. |
| S9.P19 | 19 | `split-store-status-v1` | Mount index. New table. Moves eight status columns off the store row and rebuilds that table without them. |
| S9.P20 | 19 | `add-chat-document-link-id-v1` | Main database. Adds the link id to open documents and fills it. Two rows of one chat that are one file become one. |
| S11.P15 | 21 | `add-pending-operations-table-v1` | Main database. Creates one empty table. |

### High-risk rows

The work is done and checked, a second reader and a separate risk reader pass it, and it lands (D17). The owner reviews these rows afterwards from the coordinator's list; nothing is pushed, so any of them can be reverted first.

| Row | Stage | Phase | Why it is high risk |
|---|---|---|---|
| S11.P1 | 3 | A character delete takes only its own pictures | The option starts to delete pictures that it never deleted before. |
| S11.P12 | 3 | The wipe is a table | It is the wipe behind Delete All Data and a replace restore. |
| S7.P11 | 3 | The replay door, for restore and .qtap import | Every restore and import goes through it. |
| S11.P8 | 4a | A store overwrite swaps at the end | It swaps the whole content of a store. |
| S8.P12 | 4a | A save keeps the old text until the new is whole | It changes how every save to a folder store reaches the disk. |
| S11.P11 | 6a | Superseded portraits of quiet chats | A daily delete with nobody watching. |
| S15.P12 | 6b | A key file that cannot be used is its own state | A mistake locks an instance out at start-up, or writes over a key. |
| S1.P11 | 7 | An update that cannot be made says so | Every edit goes through it. |
| S2.P4 | 7 | The base update writes the named columns | Every save goes through it. |
| S1.P13 | 7 | No write hides its failure, and a job sees it | A turn that used to finish with one write missing now fails. |
| S11.P25 | 8 | No line without its chat | It copies the table that holds every transcript. |
| S3.P17 | 8 | The overwriting import is one unit of work | A mistake loses a transcript. |
| S1.P25 | 9 | Chats, messages and what hangs on a chat | Every turn reads through these. A missed optional read ends turns. |
| S4.P10 | 10 | No claim, no writes | Every job commits through it. |
| S4.P17 | 10 | Room turns move | Every room turn, and the server's one thread. |
| S4.P23 | 10 | A turn's memories and its mark commit together | Every memory a chat forms goes through it. |
| S2.P15 | 12 | One item save writes one file | It decides which files on a shelf are written and which are deleted. |
| S6.P18 | 13 | A change to a line refreshes its copies | Folds, edits and the withdrawal share one lock. A mistake stops every long chat from folding. |
| S7.P24 | 14 | Turns recorded by name | A mistake breaks the order of every group chat. |
| S3.P18 | 14 | The job applier is one unit of work | Every job's writes go through it. |
| S12.P29 | 15 | The Salon's native loop runs on the core | A mistake breaks every turn that uses tools. |
| S8.P20 | 18 | placeContent for text and uploads | All text and uploads in stores are written through it. |
| S8.P24 | 18 | One lock and one writer for a folder's disk | One lock and one writer for everything on a folder store's disk. |
| S8.P26 | 18 | One copy, one move, one hard link | Every copy, move and hard link between stores. |
| S5.P23 | 18 | Expected values, on characters | A false refusal interrupts writing in the most used editor. |
| S9.P13 | 19 | Why a file is closed is recorded, and any text file can close itself | A mistake shows a closed file to characters. |
| S9.P14 | 19 | The memory of closed files goes | It removes the code that now remembers which files were closed. |
| S9.P17 | 19 | Keys, groups and tables at open | It copies every table that holds a store's index. |
| S10.P11 | 20 | One question for what a character may see | It decides what a character may see. |
| S10.P17 | 20 | Write and edit | A mistake loses a person's text. |
| S11.P18 | 21 | Chats on deleteEntity | Every chat delete goes through it. |
| S11.P19 | 21 | Characters on deleteEntity | Every character delete goes through it. |
| S11.P23 | 21 | A failed restore puts the old data back | It puts whole databases back over the live ones. |
| S14.P22 | 22 | Arrival: chats and what hangs on them | A mistake loses a transcript. |
| S17.P30 | 26 | The store hydrators | Every read of a character passes through it. |

### The two live passes that cannot be deferred

- **S4.P18** (stage 10). Two rooms at once with large vaults and long transcripts, and a history sweep, beside a Salon chat, on the scratch instance. The row goes on if no single block is longer than 250 ms beyond the longest one a Salon turn makes on the same data. If one is, the job stops and takes it to the owner with a remedy. If the scratch server cannot start, S4.P18 waits, and so does every row that needs it. 121 rows stand on it, directly or through another row.
- **S9.P14** (stage 19). Closed files of every kind of name, read through a character's document tools, before and after a restart. It needs S9.P13's migration to have run on the scratch instance. If S9.P13's own pass was deferred, S9.P14 waits, and with it S10.P11 and the 16 rows that stand on that one. The rest of the queue goes on.

The other 71 live passes may be deferred.

### Steps only the owner can take

| When | What |
|---|---|
| After commits | Pushing `main`. An issue closes when its `Fixes #N` commit reaches GitHub. After a push the coordinator asks once whether to add the closing comments. |
| Every `M` row | The restart that runs the migration on the owner's own instance. |
| A live pass | If the owner's dev server holds what the scratch server needs, the owner stops it for the pass or says to defer. For the two passes above, only the first will do. |
| A `W` row | Saying so if the app is in use. A save under `web/src` reaches the open page at once. |
| S15.P12, before it is released | Checking in the desktop shell how the new "key unavailable" stop is shown. The shell already reads the same 409 for two other stops. |
| Releases | Cutting them. The job never tags, never pushes a protected branch and never starts a release. SDK 1.3.0 (S12.P23) is published by the release, never by hand. |

## 6. Rules that span specs

### A new table owes five answers

A row that adds a table gives these in the same change:

1. **Registry:** its entry in the table registry (S3.P5).
2. **Wipe:** its rule in the wipe plan (S11.P12).
3. **Realtime:** its topic, or `null` with a reason (S6.P8).
4. **Arrival:** what a restore and an import do with its rows (S14.P20's registry).
5. **`DDL.md`**, with the bootstrap snapshot rebuilt (`npm run build:schema-bootstrap`).

Where the registry, plan or table named does not exist yet, the row's entry says which later row adds the line.

| New table | Row | Wipe | Realtime | Arrival |
|---|---|---|---|---|
| `autonomous_run_usage` | S12.P8 | clear | `null`; the line is added by S6.P8 | in a backup, not in an export; S14.P20 lists it, S14.P22 converts it |
| `doc_mount_album_records` | S9.P16 | clear | `null`: written with its link | in a backup, and inside the store in an export; S14.P24 |
| `doc_mount_link_groups` | S9.P17 | clear | `null`: changes only with a link | does not travel; made again from the links that arrive; S14.P24 |
| `doc_mount_quarantine` | S9.P17 | clear | none: no repository writes it | does not travel; S14.P24 |
| `doc_mount_store_status` | S9.P19 | clear | `mountPoints`, by store id | does not travel; counted again; S14.P24 |
| `pending_operations` | S11.P15 | clear | `null`: no screen lists it | does not travel; stated in S14.P20's registry, which lands after it |

### The order of steps in a restore

Many rows edit `lib/backup/restore/restore.ts`. Each puts its step in this order. The step numbers are the ones in the code's comments on `HEAD`.

1. **The archive is read and checked.** A backup from a newer Quilltap is refused (S15.P3), beside the check for unread parts. The repairs of older rows run in memory (S14.P15, S14.P17). For Import as New Data, tags that are already here give their ids to the remapper, and then every row is remapped (S14.P7, S14.P19). Nothing has been written yet.
2. **The instance is held still**, for a replace. Jobs are suspended (S4.P2), and later the exclusive scope opens here (S11.P22). Inside it, the folder watchers stop (S15.P4), and the fold of change events opens (S6.P18).
3. **The safety copy** is taken and its marker written (S11.P23).
4. **The wipe.** The job queue goes first (S4.P2), then the tables by the wipe plan (S11.P12). It runs only for a replace.
5. **The rows.**
   - Tags first (step 1, S14.P7).
   - Chats (step 7). An arriving room is settled before its chat is created (S14.P5). The transcript goes in by the replay door (S7.P11), which stamps the danger verdict (S6.P16). A room's usage rows follow its chat (S12.P8).
   - Stores, without the old status columns (S9.P19); folders from the top down; content; hard-link groups; links; then what hangs on a link (S9.P17), album records included (S9.P16). The repair of missing folders comes straight after the links (step 22d-i, S14.P15).
   - Open documents, after the links. Their repair follows them (S9.P20).
   - Conversation chunks (step 22k), then their stamp (S6.P16).
   - Settings (step 22o), through the rule for whose fact each one is (S15.P3). Straight after them, the built-in stores are made if they are missing (S15.P1).
6. **The store files.** The item pictures are pointed at their files in one loop, once the blobs are in (steps 22f-ter and 22f-quater, S14.P11).
7. **The repairs that need every row and file**, after the last step that writes a store file (step 22q-bis, S14.P15). They run in the order of their migrations: the older closed-file repairs, then S9.P13's, S9.P15's and S9.P16's. The starting rows for room usage (S12.P8) belong here too.
8. **Themes.** The folders go in by the staged swap (step 24, S15.P10), and the registry is loaded again (S15.P5).
9. **The end.** The full re-embed of a compact backup (step 24a, S6.P2). The renders of restored chats (S14.P3), until S15.P17 takes them over. The store counts (S9.P19). After step 26, `afterDataReplaced` (S15.P17), and then the summary. The watchers are brought into line (S15.P4), in a `finally`.
10. **Closing.** The safety copy's marker is closed (S11.P23), the fold closes (S6.P18), and the hint that everything changed is sent (S6.P7). The scope ends last, and `startBehind()` follows it (S15.P17, S11.P22).

If anything from the wipe on throws, the safety copy is put back (S11.P23). S14.P20 to S14.P25 change what each step calls and not where it stands.

### One table of special writes

`SPECIAL_WRITES` in `lib/repositories/method-classification.ts` is the only list of its kind. It holds two facts for each method: that the write travels to the parent at once, outside the job's batch, and that it may fail quietly. S4.P7 makes the table with the first fact. S1.P13 adds the second. No spec keeps a list beside it.

### The order of locks

The store lease, then the disk lock (the store, then its files), then the path lock on the index, then the database transaction. Code that holds one never asks for one further out. S9 §5.1 has the single exception, for a job's store-backed update, and says why it is safe.

### Private security rows

Private security rows run between public rows of the stage that touches the same files. They are recorded only as "private findings: see `.claude/plans/`". Nothing else about them goes into this file, a spec, an issue, the CHANGELOG or a commit message.

A ledger item marked private is not filed. L210 is the one such item: S11.P10 closes it, its place in the spec holds only the phrase above, and it never gets an issue.

S9.P30 is a second such row, added on 2026-12-31 at the owner's word, for a finding made while S9.P6 was read. It has no ledger number and never gets an issue.

### A traced item whose test passes is struck

Every ledger item was found by reading. Its failing test is written and run before the fix. If the test passes on `HEAD`, the item is struck: the spec's §4 and §9 say so, the row's Closes cell marks it, and no issue is filed. The rest of the row goes on.

### Where two specs touch the same thing

The second row to arrive finds the work partly done. Each brief names the ones that apply.

- **A stored column that cannot be decoded** has one error class, `UnreadableColumnError`. S3.P10 defines it, on S1.P9's `UnreadableError`, and S2.P5 imports it. S1 uses the same name.
- **The version of a store's index entry.** S8.P17 writes the function that makes a `StoreVersion` from a row, and calls it `versionOfRow`. S9 uses it under that name, and S8.P22's repository checks and S9.P10's index writer both compare what it makes.
- **Why a store write may overwrite.** S2.P14 makes the `OverwriteReason` type and its gate. S8 moves the type to `lib/database/repositories/doc-mount-expect.ts`, S8.P22 adds the reason `delete-by-request`, and S8.P22 and S8.P32 extend the gate.
- **Carried objects.** S2.P11 replaces `setEquippedInventory` and `removeEquippedInventoryId` with `changeEquippedInventory`. It lands after S4.P18, whose list of refused writes it updates, and before S6.P11, which finds the new name.
- **A job's old reads.** L033, L035 and L042 were traced in the job child. S4.P17 moves room turns to the server first, so their tests are written for the server, where the same fault is a shorter gap.
- **A count that fails while a line is saved.** From S13.P3 the line is saved and the stored count is left alone. S3.P16 puts both in one transaction, so a failed count then refuses the line, and S3.P16 changes that test.
- **An old vector put back when an embedding profile is applied again** belongs to S3.P4.
- **The stored identity stack.** S6.P5 stops reading it, so the candidate about it in S2 and S7 falls away, and S7.P17 has nothing to do for it.
- **The child's memory index is read-only** from S4.P22. S6.P25 does not do it again.
- **A drive that does not answer.** S13.P10 limits requests to the outside only. A file call that hangs cannot be cancelled in Node, so S10.P13 must not count on a limit there. S10 §3 leaves it unhandled, and an issue is filed for it when stage 20 starts.
- **The stand-in for the repositories.** S3.P19 to S3.P23 change where a repository gets its connection. S3.P19, the first to land, also changes the one function in `__tests__/helpers/fake-repositories.ts` that gives `failReads` its failing connection; the others check it.
- **A key that is switched off** has no ledger id. S12.P12 writes the test, files the issue if it fails, and gives it the next free id.
- **Start-up phases of S11.** S11.P15 and S11.P23 each add a phase. Both go on the excused list of S15.P16's table: S15.P16 lists the first, and S11.P23 adds its own.

## 7. Waiting on the owner

A deferred live pass goes here, with its row, what to check and what is ready for it.

**Done on 2026-12-28**, on throwaway copies of the scratch instance and of a large instance, with no provider plugin loaded and every outbound connection refused (none was attempted):

- **S4.P2** — Passed. A restore with **Replace Existing Data** over about 2,350 waiting and 12 running jobs left only a new job in the queue, took away the lines and the memory added after the backup, and a new job then ran. **Delete All Data** over about 2,470 waiting jobs left every counted table empty, and it stayed empty after a new job. Not covered: a running job whose own result adds a message or a memory, which needs a model.
- **S3.P1** — Passed in part. With about 2,400 jobs at a limit of twelve and two made to fail, no job completed twice, both failing jobs were tried again and nothing stayed marked as running. A failure while results are being saved could not be staged on a running server; that case rests on the integration test.
- **S13.P1** — Passed. On the copy of the large instance, before the row against after it, two runs each (medians): the character list 660 ms to 33 ms, the export picker's characters 1,272 ms to 21 ms, its chats 3,416 ms to 94 ms, a character's page 79 ms to 10 ms. The home page, the Console, the delete dialog and search, which the row does not touch, were unchanged.
- **S8.P4** — Passed in part. The file keeps its id and every chat that shows it gets the new bytes. A fault was found beside it and has a follow-up row (S8.P36): a picture pinned to a chat is served by its path with a one-hour cache and no validator, so a browser can go on showing the old picture.
- **S13.P13** — Passed. A backup, a restore and Delete All Data each wrote an "Event loop held" line naming the request and the run, and a new Almanack shows "Longest Pause of the Server".
- **S7.P11** — Passed. A chat held open in a browser tab, never reloaded, showed the replaced transcript after an overwriting `.qtap` import and again after a **Replace** restore, and showed the next line posted each time.

Two more faults came out of these passes, each with a follow-up row: a backup leaves out wear records that have no wearer and reports itself complete (S3.P27), and a result the job child sends just before it is stopped may not be read (S4.P33, to be confirmed).

**Done on 2027-01-01**, in a browser on the scratch instance, at the owner's request:

- **S12.P12** — Passed. A key that is switched off shows its badge and **Switch on** on both cards, and the chat says so.
- **S6.P7** — Passed for a theme, a color mode, an uninstall and an overwriting import, with two windows and no reload. A restore was not run; it sends the same topic.
- **S6.P5** — Passed. The edited personality is in the next request, and the first system message is byte-identical across a switch of voice.
- **S10.P7** — Passed: the notice for a Latin-1 file, and the refusal to save it back.
- **S13.P29** — Passed: `100+`, and the end of the list says there are more.
- **S5.P6** — Passed for the tile, the viewer and the download's address (fetched; the button was not pressed).
- **S13.P7** — Passed. `quilltap recall-replay` before and after the row, over ten turns of five chats: the same memories in the same order, scores within 0.001.
- **S14.P14** — Passed: an export of every type, and one chat imported back.
- **S1.P17** — Passed for a chat turn, an autonomous turn, a document edit and delete, and a settings save. The start with the mount index moved aside found a fault: the start goes on with a new empty index and shows an instance with no characters and no warning (#1690, row S15.P22). Nothing is lost if the file is put back before anything is written.
- Also looked at and passed: the delete and regenerate questions of S7.P1, the leftover files of S8.P12, a vault frozen in mid-run (S9.P33), the refusal over a spent daily budget (S7.P4), and a scene closed "not without a hitch" (S1.P7). Two smaller faults were filed from the looks and have no row: #1691 (the memory questions open scrolled past their warning) and #1692 (key cards overflow their provider's card in a split pane).

**Still waiting:**

- Nothing.

## 8. Log

Decisions made or changed during the run, rows struck or added, and stage reports. Newest first.

- 2026-12-31 — S9.P5 landed. It changes the parser of a picture's album record, which its phase did not name: a caption is everything after the caption sentence, where it was the first line. A reader ran the old and the new parser over every shape of record that any version has written; the sentence is always the last part of a record, so nothing but a caption of several lines reads differently.
- 2026-12-31 — S9.P6 landed after two reworks and three readings. Beyond its phase: text that failed before is tried again 25 pieces a pass while the provider has accepted nothing since (a pass with no limit made 30,000 calls a day for 10,000 failing chunks); the reads of the store pass are strict and the queueing after a change cannot refuse the change; the partial reindex leaves a chunk with no vector to the pass, so **Re-embed Mismatched** no longer retries such text. On the copies a first start would queue 4 of 918 chunks and 41 of 15,971. Left: #1493 to #1498.
- 2026-12-31 — Row S9.P30 added (a private fix; private findings: see `.claude/plans/`). The owner asked for it to be done inside the refactor. It runs after S8.P12, in stage 4a. The queue has 545 rows.
- 2026-12-31 — Row S9.P31 added for #1499. The owner ruled that a sync into a store that is switched off is refused. It runs after S9.P30, in stage 4a. The queue has 546 rows.
- 2026-12-31 — Row S9.P32 added for #1507. The owner ruled that a store that is switched off takes no write of Quilltap's own records either. It is high-risk: it changes what many features do when their store is off. It runs after S9.P31, in stage 4a. The queue has 547 rows. The planner faults a reader found while S9.P31 was read are #1508.
- 2026-12-31 — S9.P31 landed after one rework. Its first version stopped a run when the store was switched off during it; a reader showed that a stop between the two halves of one change loses text on the next run (#1508), so a sync that has begun to change files finishes, and the store is asked at the start and once more just before the first change. A dry run of a store that is off, and a sync towards the disk, are refused too; the owner has been asked whether to allow them.
- 2026-12-31 — S11.P9 landed after two rework rounds, with two decisions. The spec's own order for a forced archetype delete was reversed during the run: the instances are baked first and the archetype goes only if it is unchanged, since the other order could lose text. And the owner decided that an item whose id another file in the same store carries is not deleted or moved until that file is dealt with: a delete removes only what the person named. Deletes of one archetype run one at a time. #1525 is closed with it.
- 2026-12-31 — S7.P3 landed from a hand-off, cut eight commits earlier and applied to the day's main without a conflict. A reviewer ran each case on the real functions (lines added while one seat waits; two seats waiting, pasted in either order; an older bundle pasted last; a checkpoint an older version wrote) and a round trip through a restore and an import in both forms. No column changed. Left for filing: a staged tool result keeps the browser's date, and a line that lands while a full bundle is being built is not handed over.
- 2026-12-31 — S9.P33, part 1 landed (points 1, 2, 3, 6 and 7): a store that is switched off is frozen, read by Quilltap, characters and search and written by nobody; a dry run of a sync, a sync towards the disk and an export pass; an overwriting import is refused; the built-in stores refuse to be frozen; the switch reads Frozen. Two kinds of switched-off store are not frozen and stay out of sight: one an import is still building, and a folder store that no scan has ever finished. Every reader of a store's bytes asks the read door, and such a store is not looked at on disk; a recorder of disk calls holds that in the tests. The owner decided the same day that a restore brings a switched-off folder store back out of sight until it is unfrozen. Private findings: see .claude/plans/. Part 2 (points 4 and 5) is open, so the row is.
- 2026-12-31 — S1.P6 landed. All three items were real. A fourth of the same class was fixed with them (a failed read of the help pages' section counts). The reader found a caller the row had not adapted: a scene close lost every history's proposal when one history's file could not be read; it now reads each file before the first model call and names the one it left out. When S9.P33 lands, a frozen store's history files are read like any other.
- 2026-12-31 — S14.P11 landed after two rework rounds. Only Disguises were faulty, and only in Import as New Data. The readers found faults beside it and in the row's own first versions: an item whose file had a copy in the same store was given the copy's picture (older, in all four families); a batch per store made one refused outfit cost every garment's picture; a give-up after twenty refusals dropped good items; and the report counted what the writes answered, not what the store held. The restore now writes through the start-up pass's writer, halves a refused batch until the refused item stands alone, and reads the store back before it reports. The step took 124 s for 50 stores of 40 garments and takes under 4 s.
- 2026-12-31 — S9.P32 landed after two rework rounds and a take-over by the coordinator. The readers of each round proved faults that the round before had not: a save of several files refused halfway; a garment's delete or move refused after other things had changed; and, in a background job, a give whose two halves were replayed apart, so that the object was lost or doubled when a vault went off before the replay. A change of several buffered writes now carries one mark (`asOneChange`) and is replayed whole or left out whole. What it leaves is listed in the spec and filed; S9.P33 follows with the rest of what the owner settled.
- 2026-12-31 — S13.P4 landed, with a decision of the spec's own changed during the run: a damaged list of attachments on a line of a chat being deleted no longer stops the pictures of a character delete. Since S11.P1 a picture that a line merely names is never offered, so the stop protected nothing and refused a delete that worked before. L254 was struck: S11.P1 had already taken the transcripts out of the preview. Measured by a reader: 2,000 pictures in 300 chats, 4.1 s against 37.9 s.
- 2026-12-31 — S12.P6 landed from a hand-off, with the owner's ruling of the same day: a Stop after words keeps them. A reviewer ran the four endings of a recovery on the real turn stream (an answer, no words, a Stop before the first word, a Stop after words) and planted three faults, each caught. Left for filing: a recovery that fails after words shows them and saves only the standard text; a recovery reply is saved without the seat's clean-up.
- 2026-12-31 — S13.P11 landed from a hand-off: the list mode by `messageId` is gone from the route and the contract. A reviewer put the old route and contract back and three of the four new tests failed; nothing in the app, the CLI or the plugins sent the parameter. `messageId` beside `characterId` or `chatId` is ignored, as before.
- 2026-12-31 — S16.P7, a part: a hand-off has the CLI read four small rules from the server's own modules through the core bundle (text file types, finished job statuses, log levels, the test for a file evicted to the cloud). A reviewer ran 21 CLI command lines with the old and the new code: the same output each time. The row stays open for the rules its brief left out.
- 2026-12-31 — S17.P6, a part: a hand-off turned the store-reference check into a search of the whole tree, scripts and the CLI included, with a fence against a lookup by current name alone. The row stays open for path containment and stored bytes. The pre-commit hook was changed the same day, at the owner's word, to leave a linked worktree's processes and watches alone: a commit on `main` had ended a hand-off's test run.
- 2026-12-31 — S17.P8, a part: a hand-off moved six of its gates onto `defineFence` (database, mount-index's sync boundary, plugins, process and the CLI's chokepoints) and removed five stale allowances; the list of old-style tests fell from 119 to 113. The row stays open for `server/` and `web-gates/`.
- 2026-12-31 — The owner settled what switching a document store off means, in a conversation held for it: it freezes the store. A frozen store stays readable by Quilltap, characters and search; nothing is written into it and nothing meant for it is silently lost; read-only operations pass; an overwriting import is refused; removals wait for switch-on; the three built-in stores refuse to be switched off; the switch is named Frozen. Row S9.P33 added for #1512, after S9.P32, which is the half that stops every write. It reverses S9.P31's refusal of a dry run and of a sync towards the disk. Hiding a store from some characters is a separate enhancement, #1509. The queue has 548 rows.
- 2026-12-31 — S16.P3 landed after one rework. The spec's example was wrong: `chat_messages` has no foreign key, so a chat deleted by SQL keeps its messages; the preview lists what the database ties to the chat, and the help says to delete a chat in the app. The reading of SQLite's plan answers "unknown" when it cannot be trusted. Left: #1511.
- 2026-12-31 — S12.P6, before it is built: the owner ruled that a Stop during request-limit recovery keeps the words already on screen; only a Stop before the first word files nothing. The spec's P6 entry and its §8 are changed to match.
- 2026-12-31 — S8.P12 landed after two reworks and four readings. Decisions beyond its phase: the owner ruled that a save of any kind through a hard link into a store that is switched off or being converted is refused; Document Mode answers a refusal of the write door with a 423, because the editor shows words of its own for a 409; the safety copy is a real copy and never a clone; a leftover temporary file is named by the scan and not deleted. Costs measured: a save takes about 5 ms where it took a fraction of one, a two-name file about 40 ms in a store of 3,000 files, and a disk needs room for a second copy of the file. Left: #1501 to #1504.
- 2026-12-31 — S9.P4 landed. L185 is struck: its test passed on the code as it stood, because S8.P4 had already made the write of extracted text conditional on the content it was taken from. The test stays as a guard.
- 2026-12-31 — S11.P8 landed after two rounds of rework and three risk readings. An overwriting import now builds a store's new content in a store of its own and swaps it in at the end; the first build of the row, and then its first mending, could each leave a store empty under a message that said it had been left alone (a store that the file lists twice; then such a store whose second read fails). The row now holds one rule in two places: a store that is left alone is never swapped. The last reading failed every database statement of an import in turn, about 335 of them, and each store ended whole, old or new, and was reported truly. Two things changed on purpose and are the owner's to overrule: a change made to a store while a file is imported over it (its content, name, patterns or on/off setting) refuses that store's overwrite, and one damaged record in the file stops its store's overwrite, where before the rest was written. Cases left: #1488, #1489.
- 2026-12-31 — S8.P11 landed. Its phase said to read with a statement of its own inside `db.transaction`, because it was to run before S3.P13; S3.P13 had landed, so the move is one `unitOfWork` on the mount index from the start. The room check of S8.P7 is inside that unit for a folder move.
- 2026-12-31 — S8.P9 and S8.P10 landed. S8.P10 changes what two earlier rows had held in tests (S1.P12 and S1.P19): a hard link made on disk whose record in the index fails is now undone and reported as a failure, as decision 11 of the S8 spec asks, where those tests expected it to stand. The new name is removed only while it is a second name of the same file; a file's last name, and a file another program has put there, stay.
- 2026-12-31 — S8.P7 landed, brought up to date with `main` from the commit kept on 2026-12-28. Its refusal is now a domain error of its own (S5.P8): 409 when something is in the way, and still 500 for a create-only write that another file beat. Before it landed a reader found that a file could no longer be moved into a new folder of its own name; the row allows that again. Cases left: #1480 (Convert can still make a pair) and #1481 (the CLI's preview). Neither copy of an instance that the run tests on holds such a pair.
- 2026-12-31 — S14.P17 landed, the second migration of the set. Its rule for what is an import is narrower than the spec's: besides having no seat at its oldest line, the chat must not be a continuation, its earliest seat must be no later than the chat itself, no old line may name a seat that has gone, and the chat must carry its SillyTavern record. The last was added after the risk reader showed that on an instance restored by a version before 4.16.0 a chat that was never imported could have a late joiner dated back. An old import with no record stays as it was. Found on the way: #1479 (a directory-sync test that fails under load).
- 2026-12-31 — S11.P1 landed, rebuilt on the code of pull request 1357. Its risk reader found, before it landed, that a picture set as the profile picture, and one that a line of another chat shows as an image, would have been deleted with the character; the row now keeps both. The second was a choice the spec had not made (it counted attachments only), and the coordinator took the cautious side: a line of a chat that stays, which shows the picture as an image, protects it. A document that only mentions a picture by its address does not (#1478). The row was tried on a copy of the scratch instance: one character deleted with its eleven chats, and of all stored files only the one picture uploaded in those chats and the chats' own summaries were gone. Cases left: #1476 to #1478.
- 2026-12-30 — S9.P2 landed, brought up to date with `main` from the commit kept on 2026-12-28. Its readers found one regression before it landed (a file moved out of a deconverted store stayed listed there), which the row fixes. Five cases it leaves are filed as #1472 to #1475; #1472 is a fault in what the row itself changed, so it has a row, S9.P29 (D22).
- 2026-12-30 — The owner slowed the run (D24): one row at a time for the rest of the week, with no lane runs. A row is built, read by its two readers, gated on `main`, landed and pushed before the next one starts, and the coordinator looks at each push's CI while the next row is built.
- 2026-12-29 — The owner reviewed the run before the fifth lane run and ruled on three things (D21 to D23): the foundations go first, a case that a landed row leaves is filed as an issue and not queued, and basic rows that no foundation touches may go to a coding tool outside the run. By then 67 of the 164 rows of stages 1 to 6 had landed, 7 of the 299 of stages 7 to 26, and 42 of the 80 follow-up rows. Ten rows that the fourth run had finished and parked were landed by hand, which made 116 of 543. The fifth run takes stages 7 to 10 with the rows they need, 59 rows. Five of them wait for the next run: S4.P18 requires a live measurement of the server's event loop once room turns run there (S4.P17), and S4.P19, S4.P20, S4.P25 and S4.P26 need S4.P18. At most two rows of a spec are now in flight at once, three in S1, and the landing settles conflicts in documents and count lists itself. The machine slept for six hours of the night of the fourth run.
- 2026-12-29 — The fourth lane run was ended early, by the coordinator, after it had landed 40 rows, because rows built before two counting gates landed (hidden repository failures, S1.P9; repository mocks made by hand, S17.P12) had no rule for meeting them: three gates on `main` went red and were each mended by one follow-up commit, and finished rows were turned away when they were brought up to date. The rule is now in the run's command file and in every row's notes. For the fifth run: a conflict in the generated API reference is settled on `main` by its generator; a rebased row that fails a test `main` fails without it makes the run gate `main` first; "close the class" has a second way, which keeps a row inside its phase; the lane's test step also runs the 83 gates that read the source through a helper; the gate on `main` runs after every eight rows; twelve lanes. D20: the owner ruled that the daily clean-up of a quiet chat may delete only superseded story backdrops and outfit avatars; L358 moves from S6.P26 to S11.P11. S13.P31 is cut back to its three items, gets flag W, and its wider work is a head start for S1.P21.

- 2026-12-28 — The third lane run landed eighteen rows in about seventy minutes with the lighter lane gate (a row took ten minutes to write and four to gate, against seventeen and fourteen before), and then halted itself. Its second gate on `main` was red on one integration test that slept a quarter of a second for a background refresh of the index and then asserted on it; the fix-forward found no row at fault and, by its brief, stopped. The lanes finished the rows they held and parked them. The test and three like it now wait for the condition they assert (`__tests__/integration/helpers/background-work.ts`); six of the seven parked rows were landed by hand and the whole gate passed on `main` over all eighteen. From the next run a failure that is only timing is mended in the test by the fix-forward, or the gate is run once more as it stands; no new lane gate starts while the gate on `main` runs; and a lane runs only the web specs a row touches. One row (S6.P26) stopped for a ruling from the owner on what the daily clean-up of a quiet chat may delete; it lands without that item. The order among ready rows changed, because follow-up rows had kept the stage 1 rows carried since the first run, and the rows the longest chains wait on, from starting.
- 2026-12-28 — The second lane run was stopped after 52 minutes, with eight rows landed, because the machine's processors were the limit: with ten lanes each running the whole unit and integration suites for every row, every step took about twice as long as in the first run, and ten lanes landed no more than eight had. A lane's gate now runs lint, both type checks and a test step that runs the suites depending on the files the row changes, every test that reads source files and the architecture tests; the whole suites run on `main` for every batch, which is now their first run over a row. The work of the seven rows that were under way was kept and is carried on. The six deferred live passes were run on instance copies (§7). D19 was taken (a store every instance must have cannot be deconverted). Three follow-up rows were added for faults the live passes found, and 9 more for the cases the eight landed rows and their readers left.
- 2026-12-28 — An independent audit read the 41 commits of the first lane run and confirmed 87 findings: one high, 22 medium and 64 low (six more were refuted). About one row in four had passed its second reader and still broke something beside it: a new error that a screen draws as "nothing found", a pair changed on one side only, a sibling tool or screen left behind. Two things change. Every row now has two readers side by side: the ordinary one, and one whose only question is what the change breaks for code and people that worked before it (a flagged row already had its risk reader). And the coordinator's notes for a row are read from a private file when the row starts, so a case found while a run is going still reaches the rows that have not started. The second lane run was stopped ten minutes in, with nothing landed, so that its rows start with the 189 notes drawn from the first run's leftovers. 37 follow-up rows were added for the cases no later row owns (the table at the end of §4), with 78 new ledger items; the audit's high finding is among them and goes first.
- 2026-12-28 — The first lane run started 48 rows in eight lanes and landed 41 of them in three and a quarter hours, closing 51 issues; 50 of the 463 rows have now landed. The gate on `main` ran eight times and was red once, when two rows that had each passed alone disagreed over a test table; it was mended forward. Since then a lane starts from the last state of `main` that passed the whole gate, and a row counts as landed for the rows that need it only once it has passed that gate. Seven rows stopped, each with one defect its second reader still held open after a single rework round; their work is kept and the next run carries each on, in any lane, with up to three rework rounds. The next run uses ten lanes, and a migration row is proven inside the run, one at a time, on copies of the scratch instance and of a large instance before it lands. Six follow-up rows were added for cases the first landed rows left (the table at the end of §4), with six new ledger items, L305 to L310.
- 2026-12-28 — The owner's fourth card: D17 (a high-risk row lands after two readers and is reviewed afterwards) and D18 (a migration is proven on the scratch instance and on a copy of a large instance, then lands). The 46 flagged rows had stood in front of 251 of the 454 rows then left.
- 2026-12-28 — Lanes (D16). Nine rows had landed at about nineteen minutes each, and the owner asked that whatever can run in parallel does. Rows are now built in eight lanes (plain clones outside the checkout, not worktrees) and land on `main` one at a time, with the gate on `main` after every six. Stages 1 to 3 no longer hold back a ready row of a later stage; the Needs column still binds. The audit no longer waits for a stage to end. The command's Lanes section has the rules.
- 2026-12-28 — The first stretch, one row at a time, landed eight more rows of stage 1 (S1.P3, S2.P22, S4.P27, S4.P2, S4.P3, S3.P1, S8.P2, S8.P3), closing thirteen issues, and stopped at S9.P2 when its second reader found the same fault still open on one path after the rework. That row's work was carried into a lane and goes on there. Half of L054 was struck: its completion case passed before the fix.
- 2026-12-28 — The owner's word on test instances: no dev server of theirs runs during the job, so `W` rows and live passes need no check-in, and the scratch server may be started as needed. A copy of a larger instance, made somewhere else, may be used for tests at scale, with provider calls kept to inexpensive models and the copy's folder-backed stores switched off so that nothing reaches real folders. Nothing read from a copy is recorded beyond counts and timings.
- 2026-12-28 — A known gap: a file call that hangs on a folder store's drive cannot be cancelled in Node, and no row covers it (S10 §3). It is filed as an issue when stage 20 starts.
- 2026-12-28 — S5.P35 added for D13 and placed in stage 6a. The queue now has 463 rows.
- 2026-12-28 — The owner's third card: D13 (which addresses a loopback-bound server answers to), D14 (front matter that does not parse) and D15 (who commits in an unattended stretch). That makes fifteen decisions.
- 2026-12-28 — The index and this runbook written. The queue was checked by script: each phase once (462 then), and no row before one it needs.
- 2026-12-28 — The specs reconciled. Fourteen phases were added: S2.P22, S2.P23, S4.P27, S5.P30 to S5.P34, S7.P32, S10.P25, S11.P25, S12.P36, S12.P37 and S14.P27. None was withdrawn. Six high items gained an early guard and close in stage 1: L034 and L036 (S2.P22), L056 and L057 (S4.P27), L221 (S12.P36) and L219 (S12.P37). L114 could not be split and closes with the replay door (S7.P12). L252 stays with S13.P4, though S6.P3 removes most of its cost just before.
- 2026-12-28 — The order changed from the cross-check's proposal. S5.P2 moved ahead of S7.P10. S2.P6 moved next to S12.P21, which needs it. S2.P21 moved after S6.P11. S11.P15 moved between S15.P13 and S15.P16. S11.P25 was placed beside S3.P8, so that the two migrations of the main database come together. S1.P2 and S6.P3 moved to stage 3, where the rows that need them are. S5.P30 to S5.P33 joined stage 17, S5.P34 stage 24 and S10.P25 stage 20; S14.P27 opens stage 22. The three long stages of fixes in place were split: 4a and 4b, 5a and 5b, 6a and 6b.
- 2026-12-28 — The specs cross-checked against each other: 40 overlaps, 32 missing needs, 17 contradictions and 18 gaps, each with a ruling.
- 2026-12-28 — The seventeen specs written, with 448 phases, over a ledger of 304 distinct bugs (36 high, 155 medium, 113 low).
- 2026-12-28 — The first twelve of the fifteen decisions taken by the owner, D1 to D12 (see [the index](refactor-5-1.md#decisions)).
- 2026-12-28 — The audit: 33 read-only lanes over the backend, each with a second reader. 433 bug candidates returned, 406 confirmed, 16 refuted, 11 unproven.
- 2026-12-31 — S16.P4 landed after one rework round. Its readers found that a copy made through a read-only connection could not roll back the journal a killed process leaves, which would have stopped a cutover migration's safety copy; the copy door now recovers such a file first. What the row leaves is #1545 (snapshot folders are never cleaned up, no limit or free-space check on snapshot calls, Ctrl-C during an offline copy) and #1546 (`db integrity` beside a running server). The live pass ran on a copy of the scratch instance: the CLI asked the running server for all three copies, and with the server stopped it took the lock and copied.
- 2026-12-31 — S12.P7 landed after two rework rounds, with two decisions made during the run (the spec's §8 has both). A check that keeps failing is asked again less and less often, up to once a day, and while the classifier fails for everyone only one chat with failures is tried per scan: without a bound, one chat cost 432 classifier calls a day. And evidence of danger in a reply stands however untidy the rest of it is; "unknown" replaces only an answer that would otherwise read as clear. Both moderation plugins now fail on an empty result. What the row leaves is #1554.
- 2026-12-31 — S1.P7 landed. It was built outside the run from a written brief (D23) and reviewed here against that brief: the server code and the tests match it, and the dialog, which the brief gave only as rules, passes the brief's spec. Choices the brief made that the spec's entry did not: a failure is `{ scope, label, reason }`; a second try is its own action, `scene-close-refile`, under a lock per close; "already filed" is the sum of the item counts of a close's entry rows; a refile never touches standing facts; the sweep cursors move also for a history that failed.
- 2026-12-31 — S9.P33's second part landed after two rework rounds and a take-over, and the row is done. Decided by the owner during it: a restore brings every store back with the switch the backup had, so a built-in store that was frozen in the backup comes back frozen, is said so, can be unfrozen, and after that cannot be frozen again. Found by its readers and closed in the row: a note about a dropped write named garments and objects that nobody had touched, to the whole room; a note now names only what the call was about, and only to readers who had seen it. Which garments exist is asked of the wardrobe's own reader. What the row leaves is #1557.
- 2026-12-31 — S1.P8 landed after two rework rounds. It is wider than its entry, because a loader that only throws would have left new harm behind: a seat that joins, returns, is merged or is continued has the disguises read before anything is saved; a stored prompt whose compile failed is dropped, so that the turn builds its own; a chat's opening that could not read is resumed at the next open, send or run start; and a failed read now keeps its kind when it crosses from the server to the job child, so that a job may pass over one room or one chat and go on. A tool's answer for a failed read is one plain sentence with no driver's words. What the row leaves is #1560. Private findings: see .claude/plans/.
- 2026-12-31 — Row S1.P35 added: a private fix found while S1.P8 was read (private findings: see .claude/plans/). The queue has 549 rows.
- 2026-12-31 — S1.P35 landed after two rework rounds (private findings: see .claude/plans/).
- 2026-12-31 — S10.P8 landed after two rework rounds and a take-over; it gained the W flag (an Archived badge, the file menus, the rehydrate dialog's warnings). Its spec named a flag, `allowArchived`; the Frozen rows had replaced such flags with scopes, so a rehydrate writes under a scope of its own, and S9.P8 and S9.P9, which still name the flag in the store-index spec, take over the scope instead. Decided during the run: what a person moved out of an archived vault is not brought back by a rehydrate, which says so; and the undo of a folder move or copy that failed part-way may put back into a shut store exactly what it took out (same file, content, caption, tags and filings), naming anything it leaves. The owner has been asked whether that undo may open a frozen store; excluding frozen stores is one line (`lib/mount-index/write-through.ts`). A character's own record file cannot be deleted or moved out of an archived vault. What the row leaves is #1564.
- 2026-12-31 — S7.P4 landed after two rework rounds and a take-over. Decided during the run, because each turn is paid for: the row also fixes older budget faults its readers counted (a scheduled room kept starting runs after the daily budget was spent; paused time left out twice after an unclean restart; a manual start used up more than one scheduled slot). A Start or Resume by hand over a spent daily budget is refused with a message and changes nothing; a scheduled start over one begins no run, moves its slot on and tells an opened room once that day. What it left is #1571.
- 2026-12-31 — Row S1.P36 added: a private fix found while S1.P4 was built (private findings: see .claude/plans/). The queue has 550 rows.
- 2026-12-31 — S1.P4 landed after two rework rounds and a take-over. L030 was struck: S1.P10 had already fixed it, and its test passed before any change. Decided during the run: a project or group without a usable pointer never adopts a store that another project, group or character points at, a built-in store, or the own-named store of another owner that has lost its pointer; it gets its own back, another linked store nobody holds, or a new one. The row also made the character Repair action and the seeding of an absent `properties.json` read strictly. What it left is #1576.
- 2026-12-31 — S7.P5 landed after two rework rounds; it gained the W flag (a spec for the refusal in the disguise dialog; no web source changed). It adds a refusal code, `TURN_IN_PROGRESS`, because the dialog turns `RUN_IN_PROGRESS` into "Pause it", which is wrong for a paused room. Decided during the run: a hand-back of a job that could not be written is remembered by claim and made again at the next start of the dispatcher, and, after the processor has given up on its child, when a start is asked for, at most once a minute while any stays owed. What it left is #1578.
- 2026-12-31 — S1.P36 landed after two rework rounds and a take-over (private findings: see .claude/plans/).
- 2027-01-01 — S7.P1 landed after two rework rounds and a take-over. The reason given for decision 1 of the chat-doors spec was found false during the run: a memory is stamped with its holder's own last line of the turn, not with the turn's last line, so "the whole turn's memories" is far more than the deleted line's in a long turn. Owner's ruling, 2027-01-01: "Have it delete all the turn's memories, but have it warn the user." Built: the delete question says how many of the turn's memories belong to other lines; a saved choice to delete still asks when there are any; the answer carries the number that was warned of, and the question comes back if it has grown. Decided during the run: a deleted opener's replies are read with the turn before, whose memories stay; a regenerated line does not ask. What it left is #1584.
- 2027-01-01 — S10.P3 landed after two rework rounds; it gained the W flag (the Writing Assistant's card shows why an overwrite was refused). Both places its spec listed as unverified were real faults. Decided during the run: an overwrite reads first and creates only when nothing is there, because create-first trips the gate `steps-after-a-change.test.ts`; the refusal of an overwrite whose file changed meanwhile carries the code `CHANGED_ELSEWHERE`, the one S5.P22 plans; a custom tool's filing that is refused when the job's writes are applied is told by Pascal to those who read the roll, naming no title or place, and never by the Librarian. What it left is #1586.
- 2027-01-01 — The owner's rulings on four questions the rows of 2026-12-31 had left. The undo of a failed move or copy of several files (`putting-back`, S10.P8) may open a frozen store, which is frozen again afterwards; the scope never changes the store's switch, so nothing was built. Three were about private findings, and two of them need work: rows S1.P37 and S1.P38 added, each a private fix (private findings: see .claude/plans/). The queue has 552 rows.
- 2027-01-01 — S10.P4 landed after one rework round. It is one door, `openDocumentRow`, in place of three callers, and the gate refuses any other call of `chatDocuments.openDocument`. Decided during the run: in a folder store the disk says whether two spellings are one file, where the spec said a fold; a row is given another path by one conditional write (`chatDocuments.givePlace`) that says where the row was seen, so that a job's replay does not undo a rename made during its turn; a new document is recorded with its folders as the store spells them; opens in one chat run one at a time. What it left is #1599.
- 2027-01-01 — S16.P6 landed after one rework round; it gained the W flag (the page an older server shows). The stored version is read by one shared module, `lib/startup/highest-app-version.ts`, which the server's guard, the door, `doctor` and `db backups` all use. Decided during the run: the key is loaded before the lock is claimed, because loading may ask for a passphrase; after a crash the version is read on a writable connection, so that `db optimize` and `maintenance run` still work in that state; a fourth fence allows only `db backup` a session that does not ask the version. The owner's ruling, 2027-01-01: the older server's page no longer offers the command that lowers the stored version. What it left is #1600.
- 2027-01-01 — Decision 26 (the owner): one reader for a row that is flagged neither `!` nor `M`, and a brief for a coding tool outside the run is written without building the row first. S13.P12 landed: it had been built twice to prove such a brief, so it landed from the second build, with one reader and no hand-off. Every listing of LLM logs is now ordered by date and then id, and a failed read of a chat's list is an error the panel shows. What it left is #1602.
- 2027-01-01 — S10.P5 landed with no rework. Decided during the run: on disk no names are compared, and the search starts at the place the disk gives for the path, as the listing does, so on a disk that keeps letter case apart `lore` does not find `Lore/`; a hidden folder is searched when the path names it; a one-level listing of a database store names a folder that has files and no row of its own; the first part of a name is no longer a path. What it left is #1605.
- 2027-01-01 — S7.P2 landed after one rework round. L115 was struck as it was read: a write that fails has thrown since S1.P12, and its test passed before any change; what was left of it, a paste into a turn that had just been cancelled, was real and is fixed (#1609). Decided during the run: everything that may refuse a paste comes before the reply is saved; a profile, character or chat that could not be read refuses the paste, and the turn stays waiting; the chat is paused again when the save fails after the unpause; a blank paste is refused; the cancel unpauses before it deletes; the person is told where a paste was cut by a notice that stays. What it left is #1610.
- 2027-01-01 — S3.P2 landed with no rework, the first row read by one reader (D26). Decided during the run: posting and withdrawing an Inform run one at a time in a chat, because with the rows stored first another window could withdraw the batch before its record existed; when the record cannot be posted the Informs still deliver, the rows lose the message id, and the route publishes the `chats` hint itself. What it left is #1612.
- 2027-01-01 — S12.P3 landed with no rework. The door all five tool loops share asks the turn's stop, the run's stop and its caller's signal before each call, a parallel step included. Decided during the run: a call left unrun by the caller's own signal has a sentence of its own; a salvaged answer names its cause (the turn budget, the output limit, or an empty reply); the stop travels through Carina as a new error kind, and `ask_carina` tells the calling model so; the Salon and the help chat do not file a final answer when a Stop left calls beside it unrun. What it left is #1615.
- 2027-01-01 — S10.P6 landed after one rework round. Decided during the run: a store asked for by name whose folder is away, or cannot be listed, is a failure, and among several stores it is named as unread while the others answer; a store that is away shows none of the uploads it keeps in the database; whether a character may be told of an unread place goes by the index row and the hiding rules, never by a second look at the failing disk; below a folder that may not be entered the answer names that folder; the store's folder is asked for once more after a walk in which anything failed. Run Tool's file list had the same fault and is fixed with it. What it left is #1618.
- 2027-01-01 — S7.P8 landed with no rework. One door, `findReceivingSeat` (`lib/characters/outward/receiving-seat.ts`), answers who a hand-over by name means for `inventory_give`, the inventory-give route and `wardrobe_create`. Decided during the run: an archived character is left out when another goes by the name, as the giver is; one character on two seats is not two people; `wardrobe_create` takes a character id, which Run Tool sends when two share a name; `whisper` leaves the caller out the same way; remove-chat answers 409 also for a chat in no project. What it left is #1621.
- 2027-01-01 — S7.P7 landed with no rework. Decided during the run: the audience of an announcement is named only when an announcing character is given, so posting an announcement and sending an Inform no longer read names they do not use; the operator's part in a whisper is judged by the single user's id; the sweep of an untargeted row of the kind is in `sweepPriorWhispers` itself; a private custom tool run or its error with no seat behind it goes to the operator alone, as Carina's answer does. Rows stored before the change stay as they were. What it left is #1625.
- 2027-01-01 — S6.P1 landed after one rework round. Every vector handed to the memory index says which text it was made from, and one made from text that has since changed is refused. Its reader showed that a provider is waited for while neighbours of another vector length are scored, so a fold reads its survivor again just before it re-embeds, and admission reads the fold target again before it plans; two sibling faults closed with it (entities another writer had set were overwritten; a cold memory brought back by a count was sent to the job child with its older vector). What it left is #1627.
- 2027-01-01 — S12.P11 landed from a hand-off: the first row built outside the run from a brief that was written without building the row (D26). One reader; the brief's tests came back unchanged and nothing was blocking. What the brief had missed: the route itself refuses a run when one source file no longer exists, so the row's promise that a left-out file never ends a run holds only after that check. What it left is #1629.
- 2027-01-01 — S10.P9 landed after one rework round (a sentence of the help page promised more than the row does). Decided during the run: the offer a document tool sees is the turn's offer cut to its effect ceiling (`offerWithinCeiling`), because the turn's own list keeps tools the ceiling takes away; `offer` is optional, and without one no tool is named, which is what a person on a route or in Run Tool gets; a resolver's error carries its advice apart from its message. Text that is not a tool's own answer, and the handlers outside the document tools, still name tools unasked: #1631.
- 2027-01-01 — The owner's ruling for S12.P10, before the row is built: Auto-Configure run from the card also replaces a temperature or Top P that is still at the form's starting value, and keeps and names one the person changed. New profiles are saved with the starting values, so filling only empty settings would have kept them on most profiles. The spec's entry and its decision say so.
- 2027-01-01 — S7.P9 landed with no rework. A Storyteller round answers the context of the last turn that saved a line, so a last speaker who passed, failed or was stopped no longer costs the round its memories, summary and scene. The pause is read again as a turn closes (`readPauseNow`), so a Resume during a reply lets the chain go on; a failed read keeps the pause the turn began with. Decided during the run: the scene and the render follow a round in which anybody spoke; a round that was played and cannot be closed logs the error and goes on to its after-round work. What it left is #1634.
- 2027-01-01 — S14.P5 landed from a hand-off, the second built from a brief written without building the row. One reader; the brief's tests came back unchanged and nothing was blocking. The brief had missed a fence (`room-busy-chokepoint.test.ts`), so the tool stopped and asked the owner before adding an allowance, which the reader judged right. Decided in the brief: every autonomous room that arrives as a copy is stopped and named in a warning; on a Replace only a room that was running changes. What it left is #1636.
- 2027-01-01 — S12.P10 landed from a hand-off, the third built from a brief written without building the row. One reader, nothing blocking. What the brief had missed: an older test outside the block it replaced calls the changed function; and the analysis's own 0.7 and 1 are labelled as estimates, so "only a figure a model suggested" is not wholly true until S12.P21. What it left is #1638.
- 2027-01-01 — S10.P7 landed with no rework; its pass in a browser is deferred. Decided during the run: the refusal is in `storeMountFile`, asked again just before a file on disk changes, with a code of its own (`NOT_UTF8`, 400) so that a client does not take it for a conflict and offer to write over the file; `stores read --rendered` of such a file in a folder gives text with a flag and a warning; an upload a folder store keeps in the database counts as the file there. What it left is #1640.
- 2027-01-01 — S7.P10 landed after one rework round (two sentences of the API reference still gave the old rule; it now has one section that every by-hand action points to, and a test that the section names them). One resolver, `resolveChatBackgroundModel`, answers which profile by-hand work runs on: the first present model seat with a live profile, then the default profile, then the first. Decided during the run: there is no `NO_CHEAP_MODEL` answer, since a model is always found for an anchor; the title job keeps the profile of the turn that asked while it exists; beyond the entry's list, the fold catch-ups, the episode job after a scene close is removed and the history drafting profile ask it too; `reclassify-danger` with no profile answers 400 and keeps the verdict. What it left is #1644.
- 2027-01-01 — The owner's ruling for S13.P9, before the row is built: on the Conversations tab a search that holds any letter of a script written without spaces keeps the scan that finds any part of the text, and every other search asks the index by whole words. The search bar has no such check; that is #1645. The row is out with a coding tool outside the run.
- 2027-01-01 — S6.P2 landed after one rework round (a sentence of the restore help page was false for Import as New Data). Every full re-embed is asked for through `queueFullReembed`, which also marks the embedding status rows itself, so that nothing is marked when nothing is queued. Decided during the run: the door answers what it queued, and the callers' answers say so; a failed read of the vocabulary or of the memory count throws; `POST /api/v1/system/jobs` refuses the re-embed for a Built-in default with no vocabulary; the scope of mismatched sizes has a door of its own beside it. What it left is #1647.
- 2027-01-01 — S12.P12 landed after one rework round. `openModelRoute` answers whether a chosen profile is ready to call (its provider, key and parameters, or a reason in one sentence); `resolveChatBackgroundModel` (S7.P10) chooses which profile. A key that is switched off is used by nothing (#1649), its card has a button to switch it on, and held embedding jobs are released when it is. Its reader showed that a Salon turn whose own key was off never reached its fallback: the turn's key is now settled inside the step that leads to the failover, and a turn with nobody to stand in is refused before it is recorded. Decided during the run: a key that could not be read is its own outcome and goes on to the stand-ins; the automatic stand-in checks the key of the profile it picks; model lists, probes and the key's own Test refuse a key that is off. The app has no control that switches a key off. What it left is #1650.
- 2027-01-01 — S13.P9 landed: the fourth row built outside the run, from a brief written without building it. The returned commit held the brief's eleven files and its tests unchanged, and its reader found nothing blocking; two sentences the brief itself had given were narrowed at the landing (the help page's claim about the search bar, which is true of its Messages category only, and a comment). Searching a character's conversations asks the message index; the scan by any part stays for single letters, punctuation and scripts written without spaces, 20 chats to a statement. What it left is #1652.
- 2027-01-01 — S11.P3 landed after one rework round. `deleteStoreOwner(kind, id)` in `lib/projects/delete-owner.ts` deletes a project or a group in one main-database transaction, by value and without reading its store; what must be read is read strictly first, and a failed read stops the delete with nothing changed. Its reader showed that no test held the debt of a project's files being written inside that transaction; the rework added the refused step, and the same for a tag. `deleteWithItsId` (S9.P33) now takes an id off files after the row has gone, so a tag whose delete fails keeps its files too. A project or group with a broken store can be deleted, but the lists still leave it out, so the changelog says "through the API". What it left is #1660.
- 2027-01-01 — S2.P2 landed with no rework. `editDatabaseDocument` (`lib/mount-index/database-store.ts`) is the door for changing one store file: a strict read, a conditional write, one retry, and a deleted file is never made again; `markAlerted` uses it and no longer throws. `writeDocumentAtFreeName` is create-only and takes the next free name; letters and the shared wardrobe move use it. `__tests__/helpers/job-replay.ts` is written. Beyond the entry: a `quiet` flag so a refused mark is not announced to the room, and the sender of a letter refused at the replay is told. Its reader's two notes (a document deleted between two tries answers a conflict, not `absent`; a strict scope with no effect) are in #1661 with the rest of what it left.
- 2027-01-01 — S6.P6 landed with no rework. `invalidateFrozenArchive` drops the archive in the server and tells the job child to drop its copy, through a new invalidate target and one listener the dispatcher registers. Two more cases of the same rule were closed: memories deleted by a job in the child were announced in neither process (Re-extract Memories, the pass after a scene close), and an archive being read while its character's archives were dropped was cached with the old rows. Three partial-failure cases, older than the row, are in #1664.
- 2027-01-01 — S4.P6 landed with no rework. A chat judged dangerous whose move to Unmoderated failed, or whose server stopped between the commit and the move, is moved by the next scheduled danger scan from the stored verdict (`awaitsClassifierSwitch`), with no classifier call and no job. `applyConciergeFlip` now clears the verdict and the refusal ledger before it writes Moderated, so the scan cannot undo a return to Moderated after a partial failure. Open, and for the owner: a check still running when a chat is returned to Moderated stores its verdict afterwards and moves the chat (older than the row; #1665 item 1).
- 2027-01-01 — S11.P7 landed with no rework. In `archiveCharacter` the commit has its own `try`; after a throw it asks `characters.findArchiveHolder` who holds the new bundle (the door the rules name, which throws when it cannot tell) in place of the strict raw read the entry names. Held: the archive goes on. Not held: the bundle is discarded. Unreadable: the bundle is kept and the error is reported. The mirrored fault in the wake (`rehydrateCharacter`) was reproduced and left; it is item 1 of #1670 and wants a row.
- 2027-01-01 — S2.P3 landed with no rework. An update of a General, project or group scenario is laid over the file as it is when it is written, through `editDatabaseDocument`, and changes only the fields it names; Set as default, Archive and Restore send only their flag; a new scenario is create-only. The spec's unverified item (two scenarios created at once under one name) was shown by a failing test and filed as #1669. `setDefault` is gone from the store location. A conflict from the door answers 409 with a plain sentence. The scenario editor still sends every field; that and the rest of what it left are in #1671.
- 2027-01-01 — S11.P4 landed after one rework round. After the row goes, a deleted character leaves its groups, every project roster (`removeFromRosters`) and other characters' partner fields (`characters.removePartnerFromAll`); each step stands alone and a failure is logged. Memory ids are read raw and throwing before the chats go and again after; a failed read, retirement or exclusive-chat delete stops the delete and the character stays. Its reader found that the new stop made Reset Built-in Characters lose a built-in and its id when the second one's memories could not be deleted; the rework lets the reset go on under `keepReferences`. Not flagged W, but two Angular views now read the groups again after a delete. What it left is #1676.
- 2027-01-01 — S6.P7 landed after one rework round. The realtime topic `all` is sent as the last act of restore, Delete All Data, import and the picture repair, also when the run stopped halfway; a window reads every prefix again on it, and an open Salon reads its chat whole. `themeRegistry` publishes `themes`, and `ThemeService` listens for `themes` and `settings`. L113's server half had landed on 2026-12-30; the window half was shown and fixed here. Its reader found that `help/settings.md` still said a theme does not reach another window; corrected, with a test that holds the sentence. A two-window look is waiting on the owner. What it left is #1677.
- 2027-01-01 — S5.P35 landed with no rework: the owner's decision D13. With a loopback bind the origin gate accepts an IP address in Host only when it is loopback or when `BASE_URL` or `QUILLTAP_ALLOWED_HOSTS` names it; any other bind, the Docker image's included, goes on accepting every IP address. It has no ledger item and no bug issue. A reverse proxy on the same computer that is opened by a bare IP address now needs that address in `QUILLTAP_ALLOWED_HOSTS`; the 403 names it. What it left is #1678.
- 2027-01-01 — S6.P5 landed after one rework round. `seatIdentityStack` builds a seat's identity stack from what is stored now; `buildTurnSystemPrompt` and the in-scene restatement use it, and no turn reads the copy kept on the chat (a fence holds that). L101 was struck: its test passed on `main`, because an earlier row already drops every stored stack when an operator seat arrives. Beyond the entry: the blocks after the stack no longer name the voice chosen for the turn, so switching who the operator speaks as leaves the first system block byte-identical. Its reader found the help pages and the changelog promised the edit "in every chat", which is false for a Courier seat in delta mode; the pages now name the exception, and a test holds it. The live look is waiting on the owner. What it left is #1680.
- 2027-01-01 — S14.P10 landed with no rework. An import as duplicates gives a chat's Inform rows one new batch id of their own (`remapChatInform`), an overwrite keeps its own, and the two repository reads and `handleCancelInform` are scoped by chat, so each of two chats that hold one batch id withdraws only its own rows. An older fault beside it, a failed delete answered as a withdrawal, is item 1 of #1683.
- 2027-01-01 — S15.P4 landed after one rework round. `reconcileMountWatchers` (`lib/mount-index/watcher.ts`) reads the stores strictly, starts each missing watcher and stops or restarts each one whose store is gone, switched off or changed; `startMountWatchers` is a call of it, so a failed read at start-up is an error and not "no stores". A wipe stops every watcher first and waits up to 30 s for files being indexed; a restore (both modes) and Delete All Data reconcile in their `finally`, before the realtime topic `all` (S6.P7). Its reader found the changelog promised a warning the code did not give for a missing or stalled folder; the rework made the reconcile answer which stores failed, were unreachable or unread, and the summary names them. The job child holds no watcher. What it left is #1684.
- 2027-01-01 — S6.P4 landed after one rework round: the check that the hand-off of 2026-12-30 left. A stored compression carries `coveredCount` and `coveredDigest` (role, text and seat of each covered line); every look-up compares them with the conversation as it stands, so an edit, a delete, a new version, an insertion or a re-attribution is found at use and no writer has to withdraw anything. A failed check drops the entry and the turn goes on as with no summary. Its reader found that a re-attribution did not drop the summary, although L097 names it; the rework put the seat in the digest. What it left is #1687.
- 2027-01-01 — S12.P9's remainder stopped for the owner before anything was built. The fault is real and filed (#1685): one plugin that never finishes `getToolDefinitions`, `getToolEffects` or `getToolHierarchy` holds every reply that offers plugin tools, `GET /api/v1/tools`, and a call to another plugin's tool; Stop does not end the wait while a turn's offer is built. The entry's 30 seconds is wrong for the code, as §9 of its spec already said: the bundled MCP connector connects and lists inside `getToolDefinitions`, by default up to 30 s plus 30 s and by setting up to 120 s plus 120 s, so a flat 30 s would drop a healthy slow server's tools from a reply. To decide: what the limit covers, its value, and whether a plugin that timed out is skipped for a while and shown on its card. The builder's probe tests are kept in the private notes.
- 2027-01-01 — The owner's ruling for S12.P9 (#1685): a reply waits 30 seconds for a plugin's listing of its tools (`getToolDefinitions`, `getToolEffects`, `getToolHierarchy`, at one door in the tool registry) and then goes ahead without that plugin's tools. The listing is left running, and a late answer serves a later reply, so a healthy slow MCP server loses its tools for the first reply or so and not for good. Stop ends the wait, and the plugin's card shows the timeout. The row is open again.
- 2027-01-01 — The owner's rulings of the evening, on the list of choices the rows had made for them: the refusal over a spent daily budget (S7.P4), never adopting another owner's store (S1.P4), and the follow-up choices of S9.P30 and S7.P1 all stand. Two rows are added, which makes 554. S4.P36: returning a chat to Moderated ends that chat's unfinished danger checks, so a check still running cannot store a verdict afterwards and move the chat back (#1665, item 1; the spec had not decided it, because it drops queued work). S9.P34: a private fix, approved as a row.
- 2027-01-01 — S13.P10 landed with no rework: the `callHost` warning that the hand-off of 2026-12-30 left. A call from the job child to the server still has no time limit; after 60 seconds without an answer it logs one warning that names the request, and a second with the whole wait when the answer or the failure comes. Everything else the entry asks was already in the tree, and the spec's unverified item (a failed npm search read as "no plugins found") was shown to have been real and fixed with L261. No new issue.
- 2027-01-01 — S17.P8 landed after one rework round; test files only. Six more gates are on `defineFence`, and stale allowances and stale `exclude` entries are gone from the gates for the server, document stores, plugins, processes, pages and the CLI. Its reader found that three allowances removed as stale were still needed: the fence searched for one method name and the files read every row by another. The rework made the search go by the shape of the name, put the three back, and found one more of the kind in the CLI's gate (the download manager's own `https` request, whose allowance the hand-off of 2026-12-31 had removed). What it left is #1689; it proposes a check for a stale `exclude` to S17.P42.
- 2027-01-01 — Row S15.P22 is added, which makes 555: a start with the mount index database missing must stop and say so, where it now makes a new empty one and shows an instance with no characters (#1690, found in the looks on the scratch instance). The owner asked for it to be built next, ahead of the queue, after S12.P9 and S4.P36. It is flagged high-risk, because a mistake in it keeps a sound instance from starting. The looks that were waiting on the owner are done and recorded in section 7.
- 2027-01-01 — S12.P9 landed with no rework: the limit the owner ruled on. `toolRegistry.listPluginTools` is the one door to a plugin's `getToolDefinitions`, `getToolEffects` and `getToolHierarchy`, and a fence fails on a call beside it. A reply, a tool call's search for its owner and `GET /api/v1/tools` wait 30 seconds in all for the plugins, asked side by side; Stop ends the wait; one listing runs at a time for a plugin and its settings and is left running, and a late answer is kept for later replies. A plugin is listed whole or not at all. The card's notice is cleared only by a listing that comes in time. What it left is #1693; item 1 there (one plugin's settings can fail a turn's tools) is worth a row.
- 2027-01-01 — S4.P36 landed with no rework: the owner's ruling on item 1 of #1665. When a person returns a chat to Moderated, `applyConciergeFlip` deletes that chat's unfinished danger checks (waiting, failed, paused, held and running) through `backgroundJobs.deleteUnfinishedOfChat`, then clears the verdict and the refusal ledger and writes the state, all in one turn on the main connection. A check that was running has no job row when it ends, so its whole batch is dropped. The jobs are deleted and not cancelled, because a running job cannot be cancelled and one marked dead would count as a failed check. The scan does not re-queue the chat at once. #1665 stays open for its other items; what this row left is #1694.
- 2027-01-01 — The run is paused at the owner's word after S4.P36. S15.P22 (#1690), which the owner put ahead of the queue, is the first row of the next session and has not been started.
- 2027-01-02 — The run is taken up again, one builder at a time at the owner's word. S9.P34 landed (a private fix; private findings: see `.claude/plans/`). A reader found that five of its tests could not fail, because each read the file before the edit under test; the read is taken out, and each now fails without the change.
- 2027-01-02 — S14.P8 landed, built outside the run from a brief. Its reviewer found a case the brief had missed: an older file imported into an archived character took the ids of the archived memories, and the wake then kept those rows and left out the archive's own, so an edit could be lost. The owner ruled that memories aimed at an archived character are skipped with a warning, and a second commit from the same tool did that. Left: #1696, #1697.
- 2027-01-02 — S15.P22 landed after one rework round, with two readers, a re-reader and a look in a browser on a copy of the scratch instance. The readers showed that the first version locked an instance after a restore that was cut short (the first start made the built-in stores, the second took them for the old fault), stopped an instance that had lost one character's vault, and left the desktop shell waiting two minutes with no reason; the rework added the mark of an unfinished restore, a narrower test of a file made by an earlier start, and the two fields the shell reads. The look found that the step which encrypts a plain database rewrote an empty file before the check saw it; an empty file is now left as it is. Left: #1698, #1699, #1700.
- 2027-01-02 — Row S15.P23 added, which makes 556: the owner ruled that a person who has lost the mount index and has no backup of it gets a deliberate way to start without it (for example a CLI command that makes a new one after saying what is lost), as a row of its own after S15.P22. Until then such an instance does not start.
- 2027-01-02 — Row S14.P32 added for #1701, which makes 557: under Skip an import still wrote the file's documents into a store that is already here, so a document edited since the export went back to the exported text with no warning (found while the brief for S14.P6 was written). The owner ruled that under Skip a file that is in the export and missing from the store here is added, and one that is here is never touched. It runs after S14.P6, which changes the same importer.
- 2027-01-02 — S14.P4 landed after one rework round. Its reader showed that a new character whose document store could not be filled left that store behind at every try, unnamed, because the create step removed its own row and left the store; the rework mended that in the create step of every store-backed owner (a character, a project, a group), which now removes the store it made and never one it found or adopted. A re-reader failed each kind of create at each step beside an older owner of the same name, and that owner's store and document were untouched. One case of the phase was struck: S1.P23 had already fixed a second mapping whose character is gone. Left: #1704.
- 2027-01-02 — S11.P11 landed after two rework rounds, with two readers and a re-reader. The readers showed that the first version could still delete a picture made with the image tool (one moved by hand into a folder named for backdrops), and scanned every message for each quiet chat every day though nothing was deleted (21 seconds a run for 50 chats over 100,000 messages); the re-reader then showed two wrong deletes in the check made just before each delete (a message that took the row number of a deleted one, and a file uploaded over the old backdrop). Decided during the run: a picture made, stored or filed less than a day ago is never a candidate, which closes a gap older than the row (a backdrop stored a moment before its job binds it). A sweep now costs at most one pass over the messages. The first sweep after this row clears the backlog of superseded portraits, and they cannot be brought back: a backup first is wise. Left: #1707.
- 2027-01-02 — S15.P3 landed after one rework round. The registry holds 21 state keys, not the 15 of the spec: the mark of an unfinished restore (S15.P22) and a list of characters owed the head-and-shoulders pass are among them. Its reader showed that the first version, after an Import as New Data and at the first start after Delete All Data, would have run that pass over the instance's own characters, one model call each; decision 7 of the spec asks for it only for characters that arrive without the text, so a restore now lists the characters it writes and the next start asks only about those. A backup whose own pass had run owes only those still owed in it. Left: #1709.
- 2027-01-02 — S14.P6 landed, built outside the run from a brief and read by one reviewer, who failed to find a group that is written and not recorded as written (the way this fix could have taken members away). What the writing of the brief found beside it is #1701, which has row S14.P32, and #1702.
- 2027-01-02 — Row S7.P38 added for #1233, which makes 558: in Turns mode every round after the first leaves out the character who spoke last. The owner asked whether the refactor fixes it; no row did. The chat-doors rows that record turns by name and close a turn on a fresh read (S7.P24, S7.P25) rewrite the functions it touches, so it runs before them, and they keep its rule. It is built outside the run from a brief.
- 2027-01-02 — An enhancement that is not a row landed beside the run: an autonomous room can be merged into a chat (#1234), built by a tool outside the run from the issue and read by one reviewer. The merge of a running room is refused. Left: #1712.
- 2027-01-02 — S14.P7 landed after one rework round and a take-over of two small points by the coordinator. Its reader showed that a row could end up holding one tag twice (a tag matched by its id and another by its name), and that editing an older tag whose name differs from another only in spaces or in Unicode form answered with a server error. Decided during the run, by the rule that a read which feeds a write is the strict one: when the tags that are here cannot be read, Import as New Data stops before its first write; a `.qtap` import goes on without the file's tags and says so. Left: #1714.
- 2027-01-02 — S14.P32 landed, built outside the run from a brief. Its reviewer found a case the brief had missed and the change had made worse: a character that was deleted leaves its vault behind, and an import with Skip pointed the new character at that vault, so it came back as the leftover had it. The owner ruled that a character the import creates gets its vault from the file as a new store, and the leftover is not touched; a second commit from the same tool did that. Left: #1711, #1715.
