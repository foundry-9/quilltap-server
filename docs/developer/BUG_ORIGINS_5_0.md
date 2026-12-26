# Where the bugs fixed and filed since 5.0.0 came from

Every bug issue fixed in 5.0.1, 5.0.2 or 5.0.3, or filed between the 5.0.0 release (2026-12-25) and 2026-12-26, with the commit that introduced the fault and how long the fault had existed when it was found. Compiled 2026-12-26. 270 issues.

## Summary

| Found | Issues | Fixed in |
|---|---|---|
| The 5.0.0 release checklist's bug hunt, before release | 136 | 5.0.1 |
| While working on 5.0.1 | 83 | 5.0.2 (81), 5.0.3 (2) |
| While working on 5.0.2 | 39 | 5.0.2 (33), 5.0.3 (6) |
| While working on 5.0.3 | 12 | open |

| When the faulty code was written | Issues |
|---|---|
| 2026-04-01 or earlier (3.3 and before; squashed history) | 52 |
| April to July 2026 (4.0 to 4.7) | 77 |
| August to October 2026 (4.8 to 4.11) | 55 |
| November 2026 (4.12 to 4.16) | 44 |
| 6 to 20 December 2026 (4.17 to 4.20) | 22 |
| The 5.0 cycle and its bugfix releases | 11 |
| Not dated | 9 |

Median age when found: 142 days. A quarter were older than 242 days. The oldest was 401 days.

How they were found: 136 by the bug hunt, 132 while fixing or reviewing another fix, 2 from the logs of a running instance. 200 were found by reading alone and not reproduced. Severity: 240 Low, 28 Medium, 2 High.

## Method and limits

- **Older code (blame), 140 issues.** The lines each fix commit changed (tests, docs and built bundles left out) were traced with `git blame -w -M -C` on the fix's parent, with the 5.0.0 merge on `bugfix` grafted onto `main` so blame reaches real commits and not the squashed release. The origin is the commit that wrote most of those lines. That is the last commit to touch them, so the age is a lower bound. Where one commit fixed several issues, they share its origin.
- **Checked by hand, 121 issues.** Where blame landed on a port-week commit or an earlier 5.0.x fix, and for the 12 open issues, the fault was looked for in the 4.20.0 tree (the React UI included) and dated there. Confidence is as recorded at the time: 76 high, 45 medium, 4 low. These were not verified a second time.
- **Squashed history.** Origins named `release: X.Y.Z` are squashed releases. The date is the squash's, and the fault may be older.
- **Not dated, 9 issues.** The fix added only new files, or no origin was found.

## Categories

| Category | Meaning | Issues |
|---|---|---|
| older code (blame) | Fault in code that predates the port; dated by blame | 140 |
| carried over from React | Fault was in the React UI at 4.20.0 and the port kept it as it was | 54 |
| older server code | Fault in server, library, plugin or CLI code that predates the port; dated by hand | 40 |
| older, missed by a narrow fix | An older fault that an earlier 5.0.x fix handled for one case only | 17 |
| regression from a 5.0.x fix | An earlier 5.0.x fix broke a case that worked before it | 7 |
| new in 5.0 (not the port) | Introduced by 5.0 work other than the UI port | 3 |
| new in the port | Introduced by the port to Angular | 1 |
| not dated | No origin found | 8 |

## What the faults have in common

Added 2026-12-26. The categories above say when each fault was written. This section says what kind of fault each one is and why it was not caught sooner, from the Root cause and Why it survived sections of the issues. The questions these classes lead to, and what to do about each, are in [rules/fault-classes.md](rules/fault-classes.md).

Each issue was read once and given one class. A second reader would move some between neighboring classes (Time and Context above all), so read the counts as proportions.

| Class | Meaning | Issues | Found by the hunt | Found while fixing |
|---|---|---|---|---|
| Sibling paths | A rule, guard or door applied on some paths and not on their siblings: another way in, another surface, provider or tool, a client list and a server list, text that describes code | 60 | 26 | 34 |
| Time | The world changed while the work ran: a write from a stale read, a check and a separate act, a double submit, an answer that arrives late | 44 | 20 | 24 |
| Unusual input | Valid but unusual: empty, two of what is usually one, a boundary, another platform, a link, one thing under two names | 38 | 22 | 16 |
| Failure read as empty | A failed, refused or cut-off read taken for nothing, for "clear" or for success; an error lost; a silent cut | 28 | 19 | 9 |
| Context | Code run where its assumptions do not hold: the job child, a second window, no chat, rows from an older version, a restore | 24 | 7 | 17 |
| Derived copy | A cache, index, mirror, title, vector or other window not refreshed on some write path | 24 | 10 | 14 |
| Unwired | Written and never read; a wrong constant or label | 11 | 10 | 1 |
| Accessibility and display | Contrast, headings, forced colors | 10 | 7 | 3 |
| Order | A destructive step before the one that can fail; a change left half done | 8 | 3 | 5 |
| Guard | A dedupe, wait or filter that drops, blocks or starves legitimate work | 7 | 2 | 5 |
| Blocking | Unbounded synchronous work on the server's one thread | 5 | 3 | 2 |
| Other | Logic faults with nothing in common | 11 | 7 | 4 |

Sibling paths and Derived copy are two halves of one fault, a fact with several writers and several copies, and together they are 84 issues (31%). With Time, Failure read as empty, Order, Context, Unusual input and Blocking they are 231 of the 270.

Eighteen issues have a single cause: tools written for a Salon turn in the server process were offered to autonomous rooms, whose turns run in the job child with their writes buffered until the turn ends (#869, #967, #1005, #1007, #1045, #1072, #1100, #1106, #1108, #1110, #1111, #1114 to #1117, #1120, #1121, #1136). Fifteen are counted under Context and three under Time.

### Why they were not caught

Counted by keyword in the 270 Why it survived sections, so approximate. An issue can be in several rows.

| The section says | Issues |
|---|---|
| What the tests covered: another case, a mock in place of the part that fails, or the faulty result asserted | 124 |
| An earlier fix or refactor, by number: it covered a neighboring case and stopped, or it made this fault reachable | 80 |
| The usual case hides it: rare input, small data, a fast local server, macOS | 62 |
| Nothing reports it: no error, a result that looks right, or it heals later | 52 |
| It needs a timing window, or two actions at once | 48 |
| A comment, a spec, a help page or a developer document recorded the gap, was worded to match it, or stated something no longer true | 28 |

Of the 80 that name an earlier fix, 6 are among the 136 the bug hunt found and 74 are among the 134 found during the work on 5.0.1 to 5.0.3. More than half of what the fix rounds turned up was a neighbor of something already fixed.

### The issues in each class

- **Sibling paths (60):** #870, #875, #876, #878, #881, #889, #912, #913, #915, #930, #936, #940, #947, #949, #952, #953, #955, #957, #958, #960, #964, #970, #974, #989, #992, #999, #1006, #1008, #1014, #1018, #1023, #1024, #1025, #1027, #1030, #1033, #1035, #1039, #1052, #1055, #1067, #1073, #1081, #1082, #1083, #1085, #1089, #1092, #1096, #1097, #1103, #1104, #1105, #1107, #1112, #1124, #1128, #1131, #1132, #1133
- **Time (44):** #869, #872, #873, #877, #879, #880, #883, #887, #892, #893, #894, #895, #897, #900, #907, #929, #935, #939, #941, #963, #1005, #1007, #1009, #1012, #1047, #1048, #1050, #1051, #1056, #1057, #1058, #1061, #1062, #1070, #1076, #1090, #1095, #1101, #1102, #1109, #1119, #1123, #1127, #1130
- **Unusual input (38):** #882, #888, #890, #891, #898, #903, #906, #909, #925, #926, #928, #931, #932, #937, #938, #944, #945, #948, #950, #961, #991, #997, #1013, #1016, #1017, #1034, #1054, #1065, #1071, #1075, #1087, #1088, #1094, #1126, #1134, #1135, #1137, #1138
- **Failure read as empty (28):** #871, #884, #885, #896, #904, #905, #908, #916, #919, #920, #921, #933, #943, #946, #969, #973, #977, #1000, #1001, #1029, #1046, #1049, #1059, #1060, #1066, #1080, #1084, #1091
- **Context (24):** #886, #922, #967, #972, #978, #987, #1002, #1045, #1069, #1072, #1100, #1106, #1108, #1110, #1111, #1114, #1115, #1116, #1117, #1118, #1120, #1121, #1129, #1136
- **Derived copy (24):** #874, #899, #902, #910, #918, #927, #951, #954, #994, #995, #1015, #1032, #1036, #1040, #1063, #1064, #1074, #1078, #1079, #1086, #1093, #1098, #1122, #1125
- **Unwired (11):** #914, #917, #923, #959, #971, #982, #990, #993, #1003, #1004, #1037
- **Accessibility and display (10):** #979, #980, #981, #983, #984, #985, #986, #1042, #1043, #1044
- **Order (8):** #911, #942, #968, #1019, #1020, #1099, #1113, #1139
- **Guard (7):** #901, #956, #1010, #1011, #1026, #1041, #1053
- **Blocking (5):** #965, #966, #976, #1031, #1077
- **Other (11):** #924, #934, #962, #975, #988, #996, #998, #1021, #1022, #1028, #1038

## The table

Age is in days, from the origin commit to the day the issue was filed.

| Issue | Found | Fixed in | Category | Origin | Origin date | Age | Confidence | Title |
|---|---|---|---|---|---|---|---|---|
| #869 | 2026-12-24 | 5.0.1 | older code (blame) | `f731ed8d5` release: 4.6.1 | 2026-06-06 | 201 | blame | An autonomous turn's document edit can overwrite an edit you saved while it ran |
| #870 | 2026-12-24 | 5.0.1 | older code (blame) | `de5ef68e1` feat: Four-state character participation system (active/sile | 2026-03-23 | 276 | blame | Courier characters miss informs in delta bundles, and informs and letters repeat forever |
| #871 | 2026-12-24 | 5.0.1 | not dated |  |  |  |  | An MCP server that is down at first use, or restarted, stays dead |
| #872 | 2026-12-24 | 5.0.1 | carried over from React | `0587d1e96` Add character progressions (#57) | 2026-09-08 | 107 | high | Saving one progression can put back old values of a character's other progressions |
| #873 | 2026-12-24 | 5.0.1 | older code (blame) | `7624332c0` feat: one character page in Aurora; autosave everywhere | 2026-11-06 | 48 | blame | Undoing an edit while its save is in flight keeps the edit |
| #874 | 2026-12-24 | 5.0.1 | older server code | `2432b9057` release: 4.10.0 | 2026-10-14 | 71 | medium | Changing a character's tags or using Rename leaves character lists out of date |
| #875 | 2026-12-24 | 5.0.1 | carried over from React | `658374fa1` Add Groups feature (#23) | 2026-06-08 | 199 | high | A group's page discards unsaved edits when you go back to the list |
| #876 | 2026-12-24 | 5.0.1 | carried over from React | `4367a52f9` release: 4.4.0 | 2026-05-18 | 220 | high | Wardrobe "Try on" drops outfit changes staged for other characters |
| #877 | 2026-12-24 | 5.0.1 | carried over from React | `6dad60923` release: 2.7.0 | 2026-04-01 | 267 | high | SillyTavern character import can be submitted twice, creating two characters |
| #878 | 2026-12-24 | 5.0.1 | carried over from React | `b917f81c7` feat: Multiple system prompts per character | 2025-12-16 | 373 | high | A refused system prompt shows its error behind the open dialog |
| #879 | 2026-12-24 | 5.0.1 | carried over from React | `8e855996c` Running histories and scene closing (all five phases of the  | 2026-12-14 | 10 | high | A late standing-facts proposal is filed after its world change was withdrawn |
| #880 | 2026-12-24 | 5.0.1 | carried over from React | `9991afc66` feat: Add comprehensive image generation system with multipl | 2025-11-22 | 397 | medium | Send does not wait for an upload, and the picture joins the next message |
| #881 | 2026-12-24 | 5.0.1 | carried over from React | `62c63dc31` fix(chats): impersonation overlays the seat instead of mutat | 2026-08-07 | 139 | high | A whisper sent from a taken-over seat is hidden from the person who sent it |
| #882 | 2026-12-24 | 5.0.1 | carried over from React | `7e79245b6` feat(terminal): add in-chat terminal sessions (Ariel) | 2026-05-01 | 237 | high | A terminal that reconnects prints its whole scrollback again |
| #883 | 2026-12-24 | 5.0.1 | carried over from React | `411ffe68b` release: 4.6.0 (squashed) | 2026-06-04 | 203 | medium | Paging on during a save to an album makes the next picture claim it, and × deletes it |
| #884 | 2026-12-24 | 5.0.1 | carried over from React | `fab56c313` release: 4.3.0 | 2026-04-27 | 241 | high | A refused document rename or delete in a chat shows no message |
| #885 | 2026-12-24 | 5.0.1 | carried over from React | `52eb0eb89` Make qtap links clickable across chat and markdown surfaces | 2026-07-02 | 175 | high | A qtap:// link that failed once stays dead until the page is reloaded |
| #886 | 2026-12-24 | 5.0.1 | older code (blame) | `1e2aef31c` feat(library): Library views for pictures; one delete door ( | 2026-12-12 | 12 | blame | Deleting a folder in the avatar picker does not mention its non-picture files |
| #887 | 2026-12-24 | 5.0.1 | carried over from React | `c34986421` scriptorium: folder browser for document stores | 2026-10-31 | 54 | high | A Library rename can be sent twice, showing an error after a rename that worked |
| #888 | 2026-12-24 | 5.0.1 | carried over from React | `4b73f0a2b` feat: Convert/Deconvert Scriptorium document stores between  | 2026-04-17 | 251 | high | Deconvert's button stays disabled for a Windows path |
| #889 | 2026-12-24 | 5.0.1 | older code (blame) | `1e2aef31c` feat(library): Library views for pictures; one delete door ( | 2026-12-12 | 12 | blame | A recursive folder delete removes files that are in use without asking |
| #890 | 2026-12-24 | 5.0.1 | carried over from React | `b0fc6973f` Overhaul roleplay-template formatting | 2026-06-13 | 194 | high | A roleplay template's prefix button does nothing inside a list |
| #891 | 2026-12-24 | 5.0.1 | older code (blame) | `5d616727e` feat(workspace): tabbed two-pane workspace (flag-gated) | 2026-06-22 | 185 | blame | Following a link to the same project, group or store twice leaves the list showing |
| #892 | 2026-12-24 | 5.0.1 | not dated |  |  |  |  | Closing the search dialog right after typing leaves a stale search for next time |
| #893 | 2026-12-24 | 5.0.1 | carried over from React | `7e554c860` Brahma Console: Writing Assistant mode and attachments | 2026-11-12 | 42 | high | A Console attachment removed while still uploading stays on the server |
| #894 | 2026-12-24 | 5.0.1 | carried over from React | `c00fed49c` feat(themes): theme editor, drafts and live preview (Calliop | 2026-11-14 | 40 | high | Atelier: a quick Undo is itself undone by the autosave |
| #895 | 2026-12-24 | 5.0.1 | carried over from React | `c00fed49c` feat(themes): theme editor, drafts and live preview (Calliop | 2026-11-14 | 40 | high | Atelier: an outside change to a theme draft can be silently overwritten |
| #896 | 2026-12-24 | 5.0.1 | carried over from React | `67ae4f83d` feat: Lantern/Aurora default aesthetics + resolve the Ariel  | 2026-06-08 | 199 | high | The aesthetic editor opens empty after a failed load and can save over the stored text |
| #897 | 2026-12-24 | 5.0.1 | carried over from React | `6d0a73d9f` release: 2.5.0 | 2026-04-01 | 267 | high | Tags: a failed style stays on screen, and a color picked just before leaving is not saved |
| #898 | 2026-12-24 | 5.0.1 | carried over from React | `489b228b6` bugfix: started 4.10.0 bug branch | 2026-10-14 | 71 | high | Clearing a number field whose minimum is 0 saves 0 |
| #899 | 2026-12-24 | 5.0.1 | carried over from React | `c718ce549` release: 4.8.0 | 2026-08-12 | 134 | medium | After a .qtap import, Settings shows old values, and a later edit can undo the import |
| #900 | 2026-12-24 | 5.0.1 | older code (blame) | `c6cfb20c8` feat: Disguises — a face a character can wear in a chat | 2026-12-02 | 22 | blame | A finishing avatar job can put a character's old face back in another chat |
| #901 | 2026-12-24 | 5.0.1 | older code (blame) | `c957a3653` Refactor 4.13: dedupe rule and query translator fixes (#208) | 2026-11-11 | 43 | blame | A second portrait request with a new outfit or model is dropped but reported as queued |
| #902 | 2026-12-24 | 5.0.1 | older code (blame) | `f90228573` refactor(files): the files table is retired (S7.P11) | 2026-12-13 | 11 | blame | A thumbnail keeps showing the old picture after a file is overwritten in place |
| #903 | 2026-12-24 | 5.0.1 | older code (blame) | `8ecec26a2` feat(salon): pin Scriptorium docs to chat via Librarian anno | 2026-04-26 | 242 | blame | Attaching a generated picture from a store pays to describe it again |
| #904 | 2026-12-24 | 5.0.1 | older code (blame) | `d58548051` feat(memory): consolidation and hot/cold tiers | 2026-10-08 | 77 | blame | Memory consolidation revises a long digest from a copy cut at 1,200 characters |
| #905 | 2026-12-24 | 5.0.1 | older code (blame) | `d58548051` feat(memory): consolidation and hot/cold tiers | 2026-10-08 | 77 | blame | A consolidation digest about only new notes overwrites the existing digest |
| #906 | 2026-12-24 | 5.0.1 | older code (blame) | `d58548051` feat(memory): consolidation and hot/cold tiers | 2026-10-08 | 77 | blame | Contradiction handling in consolidation can leave no hot memory for a fact |
| #907 | 2026-12-24 | 5.0.1 | older code (blame) | `2432b9057` release: 4.10.0 | 2026-10-14 | 71 | blame | An embedding job can put the old text's vector on a memory edited while it ran |
| #908 | 2026-12-24 | 5.0.1 | older code (blame) | `2432b9057` release: 4.10.0 | 2026-10-14 | 71 | blame | One failed read of a character's memory index is cached as an empty index |
| #909 | 2026-12-24 | 5.0.1 | older code (blame) | `ac6348c5f` Memory refactor Phase D: extraction — one context, four pass | 2026-10-13 | 72 | blame | The memory regenerate dry run undercounts matches in long chats |
| #910 | 2026-12-24 | 5.0.1 | older code (blame) | `428d6f26b` Consolidation writes as deltas; unified transcript renderer  | 2026-11-11 | 43 | blame | Background jobs keep a memory's old vector after it is edited or deleted |
| #911 | 2026-12-24 | 5.0.1 | older code (blame) | `c6cfb20c8` feat: Disguises — a face a character can wear in a chat | 2026-12-02 | 22 | blame | A tag on an archived character cannot be deleted, and trying strips it from others |
| #912 | 2026-12-24 | 5.0.1 | older code (blame) | `eab57653a` release: 0.9 | 2025-11-19 | 400 | blame | SillyTavern chat import and export lose track of which swipe was chosen |
| #913 | 2026-12-24 | 5.0.1 | older code (blame) | `c6cfb20c8` feat: Disguises — a face a character can wear in a chat | 2026-12-02 | 22 | blame | Editing an unrelated system prompt can move a character's default prompt |
| #914 | 2026-12-24 | 5.0.1 | older server code | `a56c2b48a` release: 3.1.0 | 2026-04-01 | 267 | high | Summon From Lore generates an example chat and then throws it away |
| #915 | 2026-12-24 | 5.0.1 | older code (blame) | `eab57653a` release: 0.9 | 2025-11-19 | 400 | blame | SillyTavern import saves the user's own characters as AI-controlled |
| #916 | 2026-12-24 | 5.0.1 | older code (blame) | `a76eecba0` feat(aurora): per-item analysis for the optimizer + vault su | 2026-04-24 | 244 | blame | The Character Optimizer silently drops or cuts long suggestions |
| #917 | 2026-12-24 | 5.0.1 | older code (blame) | `cca34317f` feat: Add message content search to global search (Cmd+K) | 2026-02-27 | 300 | blame | Search results never name the characters in a chat |
| #918 | 2026-12-24 | 5.0.1 | older server code | `afe691aca` feat(summary): single broadcast summary + edit-aware invalid | 2026-04-29 | 239 | high | Re-attributing messages leaves the running summary crediting the old speaker |
| #919 | 2026-12-24 | 5.0.1 | older code (blame) | `6f962c048` release: 1.6 | 2025-11-29 | 390 | blame | A refused image import or upload shows only "Internal server error" |
| #920 | 2026-12-24 | 5.0.1 | older code (blame) | `67ae4f83d` feat: Lantern/Aurora default aesthetics + resolve the Ariel  | 2026-06-08 | 199 | blame | An invalid request body deletes the saved image aesthetic and reports success |
| #921 | 2026-12-24 | 5.0.1 | older code (blame) | `6f9f3912d` fix: health endpoint returns valid JSON during locked/startu | 2026-03-19 | 280 | blame | /api/health answers 200 when the database fails or start-up has not succeeded |
| #922 | 2026-12-24 | 5.0.1 | carried over from React | `880ac2482` release: 3.3.0 | 2026-04-01 | 267 | medium | After an auto-lock with two tabs, the second tab refuses the right passphrase |
| #923 | 2026-12-24 | 5.0.1 | older server code | `cf06f8b13` release: 2.1 | 2025-12-07 | 382 | high | A backup made by a production server says it was made by version 2.0.0 |
| #924 | 2026-12-24 | 5.0.1 | older code (blame) | `c957a3653` Refactor 4.13: dedupe rule and query translator fixes (#208) | 2026-11-11 | 43 | blame | The danger scan keeps re-queuing summaries for long chats with few turns |
| #925 | 2026-12-24 | 5.0.1 | older code (blame) | `f3892158d` feat(realtime): push interface updates over a WebSocket, tic | 2026-08-26 | 120 | blame | While the instance is locked, the realtime client reconnects every second |
| #926 | 2026-12-24 | 5.0.1 | older code (blame) | `4f5047241` search: look in the open Salon chat first; ?msg= links scrol | 2026-10-30 | 55 | blame | Searching the open chat never finds text containing _, * or a backtick |
| #927 | 2026-12-24 | 5.0.1 | older code (blame) | `f3892158d` feat(realtime): push interface updates over a WebSocket, tic | 2026-08-26 | 120 | blame | A document moved or deleted by a background job does not refresh its store view |
| #928 | 2026-12-24 | 5.0.1 | older code (blame) | `76427aad3` chore(chat-message): extract native-tool loop from orchestra | 2026-05-14 | 224 | blame | Agent Mode asks for a second reply when the last allowed round already gave one |
| #929 | 2026-12-24 | 5.0.1 | older server code | `839575d89` Feature: operator intervention in Pascal custom tools | 2026-10-22 | 63 | high | Dealing a held roll overwrites edits made to state or fact sheets during the hold |
| #930 | 2026-12-24 | 5.0.1 | older code (blame) | `db60f277d` feat: Add RNG tool for dice rolls, coin flips, and spin the  | 2026-02-02 | 325 | blame | Spin the bottle and annotations use a disguised character's real name |
| #931 | 2026-12-24 | 5.0.1 | older code (blame) | `e00bfcc9c` release: 2.6.0 | 2026-01-02 | 356 | blame | Two pictures made in one reply each show on both tool cards |
| #932 | 2026-12-24 | 5.0.1 | older code (blame) | `9d4ea529e` Terminal Mode: per-session shell bootstrap (data dir, CLI al | 2026-06-03 | 204 | blame | zsh terminals on macOS start with no history and throw theirs away |
| #933 | 2026-12-24 | 5.0.1 | older code (blame) | `de5ef68e1` feat: Four-state character participation system (active/sile | 2026-03-23 | 276 | blame | A greeting that fails is silent, and the chat is still marked as opened |
| #934 | 2026-12-24 | 5.0.1 | older code (blame) | `83f4368a8` feat(salon): user-controlled characters take turns in the ro | 2026-05-24 | 214 | blame | Regenerating an earlier line uses up that character's turn in the current round |
| #935 | 2026-12-24 | 5.0.1 | older code (blame) | `82da2e7b1` merged main into release | 2026-01-23 | 335 | blame | Two overlapping compression passes can file an older summary under the newer message count |
| #936 | 2026-12-24 | 5.0.1 | older code (blame) | `4fbdad186` Feature: The Inventory — objects a character carries (#100) | 2026-10-18 | 67 | blame | Duplicating an Inventory instance strips the picture it inherits |
| #937 | 2026-12-24 | 5.0.1 | older server code | `6f102676d` release: 4.8.2 | 2026-08-13 | 133 | medium | A default outfit whose pieces are all archived is still worn at the start of a chat |
| #938 | 2026-12-24 | 5.0.1 | older code (blame) | `545e299bb` Scenarios from anywhere: location, browser, and source track | 2026-10-12 | 73 | blame | Changing only the case of a scenario's name is refused as a conflict with itself |
| #939 | 2026-12-24 | 5.0.1 | older code (blame) | `b15fe9404` Feature: Storyteller mode and declared tool effects | 2026-10-22 | 63 | blame | Two near-simultaneous "run" requests both play the same storyteller round |
| #940 | 2026-12-24 | 5.0.1 | older server code | `c528dba47` Canonical mount-point file write pipeline + per-file REST it | 2026-06-10 | 197 | high | Writing without force replaces an uploaded text file instead of refusing |
| #941 | 2026-12-24 | 5.0.1 | older code (blame) | `7b5549e98` refactor: database and document-store layers, with the bugs  | 2026-12-01 | 23 | blame | A file created while a store scan is running is dropped from the index |
| #942 | 2026-12-24 | 5.0.1 | older code (blame) | `519575a7a` feat(cli): 4.5.0 release candidate | 2026-05-20 | 218 | blame | A hard link in a folder store can report failure after it has been made |
| #943 | 2026-12-24 | 5.0.1 | older code (blame) | `3af5dc254` fix: a disabled store's watcher stops; log rotation keeps it | 2026-12-07 | 17 | blame | The reason for a fatal exit never reaches the log file |
| #944 | 2026-12-24 | 5.0.1 | older code (blame) | `c762b5974` release: 2.8.0 | 2026-04-01 | 267 | blame | On a Linux host with an /app folder, the server ignores --data-dir and QUILLTAP_DATA_DIR |
| #945 | 2026-12-24 | 5.0.1 | older code (blame) | `93c5af6ad` Fix bugs 235–241 from the memory refactor dogfood; file bug  | 2026-10-13 | 72 | blame | An empty PORT makes the server listen on a random port while the lock file says 3000 |
| #946 | 2026-12-24 | 5.0.1 | older code (blame) | `d14ceac2b` fix: enforce the autonomous room spend cap | 2026-11-29 | 25 | blame | The Almanack reports an unreadable LLM-logs database as an empty, old one |
| #947 | 2026-12-24 | 5.0.1 | older code (blame) | `d14ceac2b` fix: enforce the autonomous room spend cap | 2026-11-29 | 25 | blame | The Almanack shows the wrong median latency after a profile's model is changed |
| #948 | 2026-12-24 | 5.0.1 | not dated |  |  |  |  | MCP tool schemas lose $defs, and Gemini drops parameters named like schema keywords |
| #949 | 2026-12-24 | 5.0.1 | older code (blame) | `76427aad3` chore(chat-message): extract native-tool loop from orchestra | 2026-05-14 | 224 | blame | "Cut off at the token limit" is lost for OpenRouter, llama.cpp and Ollama replies |
| #950 | 2026-12-24 | 5.0.1 | older code (blame) | `95e024f9b` refactor: one lock core for the server and the CLI (S3.P8) | 2026-12-08 | 16 | blame | The CLI cannot reach a server started on one specific address with --host |
| #951 | 2026-12-24 | 5.0.1 | older server code | `561e9ec36` refactor: consolidate API action dispatch and backend cleanu | 2026-03-11 | 288 | high | Upgrading a multi-file plugin keeps its old inner files until a restart |
| #952 | 2026-12-25 | 5.0.1 | older code (blame) | `f731ed8d5` release: 4.6.1 | 2026-06-06 | 202 | blame | Writing text over an SVG kept in a photo album erases its album record |
| #953 | 2026-12-25 | 5.0.1 | older code (blame) | `f731ed8d5` release: 4.6.1 | 2026-06-06 | 202 | blame | A forced re-index of a kept SVG drops its search chunks |
| #954 | 2026-12-25 | 5.0.1 | older code (blame) | `a76240c27` feat: add Project Scriptorium Phase 1 — conversation renderi | 2026-04-11 | 258 | blame | Editing or regenerating a message leaves the Scriptorium transcript stale |
| #955 | 2026-12-25 | 5.0.1 | older code (blame) | `8bf3cb5f3` Unify episodic recall + character outfit work | 2026-07-21 | 157 | blame | The recall replay diagnostic reads every version of a regenerated reply |
| #956 | 2026-12-25 | 5.0.1 | older code (blame) | `c957a3653` Refactor 4.13: dedupe rule and query translator fixes (#208) | 2026-11-11 | 44 | blame | A second memory request for a turn is dropped while the first job is running |
| #957 | 2026-12-25 | 5.0.1 | older code (blame) | `82da2e7b1` merged main into release | 2026-01-23 | 336 | blame | A title regenerated by hand can be made from whispers |
| #958 | 2026-12-25 | 5.0.1 | older code (blame) | `de5ef68e1` feat: Four-state character participation system (active/sile | 2026-03-23 | 277 | blame | A character without history access can read a later summary of earlier events |
| #959 | 2026-12-25 | 5.0.1 | not dated |  |  |  |  | The help page says absence changes what a character sees, but a turn does not filter it |
| #960 | 2026-12-25 | 5.0.1 | older code (blame) | `31d8813c8` Fix failover anchor, API input, imports, tab close, Unicode  | 2026-11-11 | 44 | blame | Saving a vault item can replace an uploaded file that has the same name |
| #961 | 2026-12-25 | 5.0.1 | older code (blame) | `67fcbcabb` feat: declarative .qtap-theme bundle format for theme distri | 2026-03-06 | 294 | blame | Theme asset and font routes percent-decode the plugin name twice |
| #962 | 2026-12-25 | 5.0.1 | older server code | `23da0b322` feat(scriptorium): quilltap sync | 2026-09-21 | 95 | high | After a sync with --no-delete, a later run copies the deleted file back |
| #963 | 2026-12-25 | 5.0.1 | older server code | `4da0bf2ef` feat(photos): character photo albums via vault photos/ folde | 2026-05-15 | 224 | high | Two album saves of the same name at the same instant can collide |
| #964 | 2026-12-25 | 5.0.1 | older code (blame) | `c00fed49c` feat(themes): theme editor, drafts and live preview (Calliop | 2026-11-15 | 40 | blame | A rotated photo used in a theme is stored sideways when the theme is installed |
| #965 | 2026-12-25 | 5.0.1 | older code (blame) | `d14ceac2b` fix: enforce the autonomous room spend cap | 2026-11-29 | 26 | blame | Adding up an autonomous run's tokens loads and decompresses whole log rows |
| #966 | 2026-12-25 | 5.0.1 | older code (blame) | `2c3b2de77` feat: Search & Replace across the whole instance, from the L | 2026-12-04 | 21 | blame | Renaming a character can hold the server while it rewrites many chats |
| #967 | 2026-12-25 | 5.0.1 | older server code | `362426c8f` feat(pascal): trigger phrases run custom tools when their wo | 2026-10-15 | 71 | medium | In an autonomous room, a second triggered tool can undo the first one's state change |
| #968 | 2026-12-25 | 5.0.1 | older code (blame) | `c762b5974` release: 2.8.0 | 2026-04-01 | 268 | blame | A refused overwrite import of a chat deletes the chat and creates nothing |
| #969 | 2026-12-25 | 5.0.1 | older code (blame) | `2432b9057` release: 4.10.0 | 2026-10-14 | 72 | blame | A failed read of hot digests removes that subject's Commonplace file from the vault |
| #970 | 2026-12-25 | 5.0.1 | carried over from React | `69f184706` release: 2.6.0 (squashed) | 2026-04-01 | 268 | low | Five dialogs still close on Escape and discard what was typed |
| #971 | 2026-12-25 | 5.0.1 | carried over from React | `411ffe68b` release: 4.6.0 | 2026-06-04 | 204 | high | Scheduled Autonomous Rooms shows the raw run state, such as budgetExhausted |
| #972 | 2026-12-25 | 5.0.1 | carried over from React | `8da9aab80` fix(startup): hold the loading screen until background backf | 2026-06-20 | 188 | high | Going back online after a server restart can reload the page and lose typed text |
| #973 | 2026-12-25 | 5.0.1 | carried over from React | `f73aa9e1a` release: 1.5 | 2025-11-27 | 393 | high | Remove on a picture that is already gone shows an error and leaves the tile |
| #974 | 2026-12-25 | 5.0.1 | carried over from React | `68a5f6ba2` release: 2.2.0 | 2026-04-01 | 268 | high | A generated picture that fails to load in a tool card offers no retry |
| #975 | 2026-12-25 | 5.0.1 | older code (blame) | `ac6348c5f` Memory refactor Phase D: extraction — one context, four pass | 2026-10-13 | 73 | blame | Editing or re-rolling a line retires the fold memories stamped on that turn |
| #976 | 2026-12-25 | 5.0.1 | older code (blame) | `2c3b2de77` feat: Search & Replace across the whole instance, from the L | 2026-12-04 | 21 | blame | Search & Replace holds the server while it rewrites one very large chat |
| #977 | 2026-12-25 | 5.0.1 | new in 5.0 (not the port) | `4f2dcff25` fix(release): the 5.0.0 release checklist's fixes, audits an | 2026-12-24 | 1 | high | A long refusal from the picture describer is saved as the picture's description |
| #978 | 2026-12-25 | 5.0.1 | new in 5.0 (not the port) | `4f2dcff25` fix(release): the 5.0.0 release checklist's fixes, audits an | 2026-12-24 | 1 | high | In a chat summarized before 5.0, the next fold can skip some public lines |
| #979 | 2026-12-25 | 5.0.1 | carried over from React | `c00fed49c` feat(themes): theme editor, drafts and live preview | 2026-11-14 | 41 | medium | Two wardrobe badges and a Queue button fall just short of 4.5:1 in two dark themes |
| #980 | 2026-12-25 | 5.0.1 | carried over from React | `c718ce549` release: 4.8.0 | 2026-08-12 | 135 | medium | The Atlas, Brahma Console, Inventory and Wardrobe tabs have no h1 heading |
| #981 | 2026-12-25 | 5.0.1 | carried over from React | `880ac2482` release: 3.3.0 | 2026-04-01 | 268 | medium | Text dimmed with a fixed opacity can drop below 4.5:1 whatever the theme colors are |
| #982 | 2026-12-25 | 5.0.1 | older code (blame) | `d14ceac2b` fix: enforce the autonomous room spend cap | 2026-11-29 | 26 | blame | The avatar shape is labeled "Rectangular (5:4)" but the avatar is 4:5 |
| #983 | 2026-12-25 | 5.0.1 | carried over from React | `c762b5974` release: 2.8.0 | 2026-04-01 | 268 | medium | The Art Deco theme card draws its description in a thin, faint face |
| #984 | 2026-12-25 | 5.0.1 | carried over from React |  |  |  | low | For about two seconds after switching color mode, some text and backgrounds are out of step |
| #985 | 2026-12-25 | 5.0.1 | carried over from React | `4737af898` Emoji fields take :shortcode: entry; tags, groups, projects  | 2026-12-13 | 12 | high | Custom glyphs may disappear in Windows High Contrast mode |
| #986 | 2026-12-25 | 5.0.1 | carried over from React | `530ef8638` release: 1.0.20 (squashed) | 2026-04-01 | 268 | medium | Code blocks and the text preview ignore the theme colors |
| #987 | 2026-12-25 | 5.0.1 | older server code | `3ee3b1342` Wardrobe wear ledger: track item usage across characters (#8 | 2026-10-07 | 79 | high | An upgraded instance can lack the createdAt index on wardrobe_wear_stats |
| #988 | 2026-12-25 | 5.0.1 | carried over from React | `411ffe68b` release: 4.6.0 | 2026-06-04 | 204 | medium | The end-to-end test "the drawer is made wider, and stays so" is flaky |
| #989 | 2026-12-25 | 5.0.1 | older server code | `cf06f8b13` release: 2.1 | 2025-12-07 | 383 | high | A backup leaves out a chat's system events |
| #990 | 2026-12-25 | 5.0.1 | older server code | `7189a968f` feat(export): drop embeddings from exports, reach all fiftee | 2026-08-05 | 142 | medium | The restore summary blames restored embeddings for a re-index of the instance's own help pages |
| #991 | 2026-12-25 | 5.0.1 | carried over from React | `2897b588e` release: 3.0.0 | 2026-04-01 | 268 | high | The provider wizard can finish with no connection profile for a provider you set up |
| #992 | 2026-12-25 | 5.0.1 | older server code | `2897b588e` release: 3.0.0 (squashed) | 2026-04-01 | 268 | medium | The wizard's Ollama lists offer embedding models for chat and miss installed embedders |
| #993 | 2026-12-25 | 5.0.1 | older server code | `4665c9d77` feat: llama.cpp provider plugin (chat) | 2026-12-03 | 22 | high | A llama.cpp profile with no Max Context is budgeted at 8,192 tokens whatever the server reports |
| #994 | 2026-12-25 | 5.0.1 | older code (blame) | `c957a3653` Refactor 4.13: dedupe rule and query translator fixes (#208) | 2026-11-11 | 44 | blame | A background job that succeeds on a retry keeps the earlier error |
| #995 | 2026-12-25 | 5.0.1 | carried over from React | `5d616727e` feat(workspace): tabbed two-pane workspace (flag-gated) | 2026-06-21 | 187 | high | A restored workspace tab can show a chat's old title until it is opened |
| #996 | 2026-12-25 | 5.0.1 | new in the port | `d9823caef` Add the Angular project and the QUILLTAP_UI switch (A1) | 2026-12-21 | 4 | high | The browser console logs the harmless ResizeObserver loop notice as an error |
| #997 | 2026-12-25 | 5.0.1 | older code (blame) | `79344a94b` fix: locking stops the background worker; store path checks | 2026-12-03 | 22 | blame | A clean stop by a service manager logs "write EPIPE" as an error |
| #998 | 2026-12-25 | 5.0.1 | not dated |  |  |  |  | An end-to-end helper imports jszip, which package.json does not list |
| #999 | 2026-12-25 | 5.0.1 | older code (blame) | `519575a7a` feat(cli): 4.5.0 release candidate | 2026-05-20 | 219 | blame | `stores write --dry-run` can name a different file from the one the write will replace |
| #1000 | 2026-12-25 | 5.0.1 | older code (blame) | `d14ceac2b` fix: enforce the autonomous room spend cap | 2026-11-29 | 26 | blame | The system report does not list a plugin that failed to load |
| #1001 | 2026-12-25 | 5.0.1 | older server code | `1de7498db` release: 4.13.0 | 2026-11-13 | 42 | medium | A Replace restore goes ahead when the backup says it is missing stores or tables |
| #1002 | 2026-12-25 | 5.0.1 | new in 5.0 (not the port) | `e03f94fa3` feat(scriptorium): diagram files are documents of their own | 2026-12-19 | 6 | high | SVG files restored or imported from before 5.0 cannot be edited as text |
| #1003 | 2026-12-25 | 5.0.1 | older code (blame) | `d14ceac2b` fix: enforce the autonomous room spend cap | 2026-11-29 | 26 | blame | The "Show System Events in Chat" setting is saved but nothing reads it |
| #1004 | 2026-12-25 | 5.0.1 | older code (blame) | `de5ef68e1` feat: Four-state character participation system (active/sile | 2026-03-23 | 277 | blame | A participant's status change writes a system event that nothing reads |
| #1005 | 2026-12-25 | 5.0.2 | older code (blame) | `fab56c313` release: 4.3.0 | 2026-04-27 | 242 | blame | In an autonomous room, doc_write_file without expected_mtime still overwrites an edit you saved during the turn |
| #1006 | 2026-12-25 | 5.0.2 | older code (blame) | `fab56c313` release: 4.3.0 | 2026-04-27 | 242 | blame | Editing an .svg over 1 MB in a photo album with a document tool replaces the picture with its album record |
| #1007 | 2026-12-25 | 5.0.2 | older code (blame) | `fab56c313` release: 4.3.0 | 2026-04-27 | 242 | blame | A document you delete while an autonomous turn is running comes back when the turn ends |
| #1008 | 2026-12-25 | 5.0.2 | older code (blame) | `c528dba47` Canonical mount-point file write pipeline + per-file REST it | 2026-06-10 | 198 | blame | Uploading over an SVG kept in a photo album reports it as a text document, though it stays a picture |
| #1009 | 2026-12-25 | 5.0.2 | older server code | `1de7498db` release: 4.13.0 | 2026-11-13 | 42 | medium | Editing a line while its turn's memory job is queued or running loses the line's memories |
| #1010 | 2026-12-25 | 5.0.2 | regression from a 5.0.x fix | `bddb559d4` fix: background job dedupe, follow-up requests and retry err | 2026-12-25 | 0 | high | Rebuild Summary can wait behind all other queued work when the danger scan has already queued the chat |
| #1011 | 2026-12-25 | 5.0.2 | older code (blame) | `d58548051` feat(memory): consolidation and hot/cold tiers | 2026-10-08 | 78 | blame | A memory digest too long to revise takes a consolidation slot on every run |
| #1012 | 2026-12-25 | 5.0.2 | older code (blame) | `af48f6cc2` Memory refactor Phase B: index owns vectors, one deletion pa | 2026-10-13 | 73 | blame | A background job that runs during a restore can keep an incomplete memory index for a character |
| #1013 | 2026-12-25 | 5.0.2 | older code (blame) | `9f8e7d75b` feat(backup): cover doc-mount, instance settings, embeddings | 2026-05-17 | 222 | blame | A compact backup is marked incomplete when it could not read search data it leaves out anyway |
| #1014 | 2026-12-25 | 5.0.2 | older code (blame) | `5b94b6d98` feat(calliope): Calliope, an assistant in the theme editor ( | 2026-11-16 | 39 | blame | An SVG attached to a chat, or imported from a Files export, is kept as a picture and cannot be edited as a diagram |
| #1015 | 2026-12-25 | 5.0.2 | older code (blame) | `4367a52f9` release: 4.4.0 | 2026-05-19 | 220 | blame | After a summarized message is edited, deleted or re-attributed, the characters' vaults keep the old summary |
| #1016 | 2026-12-25 | 5.0.2 | not dated |  |  |  |  | Re-attributing a message to the speaker it already has deletes its memories and clears the running summary |
| #1017 | 2026-12-25 | 5.0.3 | older code (blame) | `a76240c27` feat: add Project Scriptorium Phase 1 — conversation renderi | 2026-04-11 | 258 | blame | Two characters with the same name in one chat overwrite each other's annotations |
| #1018 | 2026-12-25 | 5.0.2 | older code (blame) | `c17592020` feat(courier): manual/clipboard transport with delta mode | 2026-05-13 | 226 | blame | Replies pasted in through the Courier are not added to conversation search |
| #1019 | 2026-12-25 | 5.0.2 | older code (blame) | `d0e62ec65` Refactor: one insert policy and one id-field table for impor | 2026-11-11 | 44 | blame | An overwrite import whose messages are all damaged replaces the existing transcript with an empty one |
| #1020 | 2026-12-25 | 5.0.2 | older code (blame) | `d0e62ec65` Refactor: one insert policy and one id-field table for impor | 2026-11-11 | 44 | blame | A database error during an overwrite import can lose the existing chat or character |
| #1021 | 2026-12-25 | 5.0.2 | older code (blame) | `8af764514` Memory refactor Phase C: admission in parent, one combine (# | 2026-10-13 | 73 | blame | Editing a memory's keywords can remove the hidden marker that keeps it when its line is edited |
| #1022 | 2026-12-25 | 5.0.3 | older code (blame) | `8af764514` Memory refactor Phase C: admission in parent, one combine (# | 2026-10-13 | 73 | blame | Editing a line also loses the details that later parts of the chat added to its memory |
| #1023 | 2026-12-25 | 5.0.2 | older code (blame) | `d0e62ec65` Refactor: one insert policy and one id-field table for impor | 2026-11-11 | 44 | blame | Resolving a waiting Courier turn in an imported chat gives its one-time inform again |
| #1024 | 2026-12-25 | 5.0.2 | older code (blame) | `1bbf17ea7` feat(commonplace): recall whisper overhaul (Part B) + auto-c | 2026-06-18 | 190 | blame | A character without history access is given the summary of earlier events in its vault and in later chats |
| #1025 | 2026-12-25 | 5.0.2 | older code (blame) | `134871df2` feat(salon): "Continue Elsewhere" Tool Palette button forks  | 2026-05-05 | 234 | blame | Continue Elsewhere shows a character without history access what was said before it joined |
| #1026 | 2026-12-25 | 5.0.2 | regression from a 5.0.x fix | `03dd48d0b` fix: Salon send during upload, whispers from a held seat, dr | 2026-12-25 | 0 | medium | A composer upload cannot be cancelled, so one that hangs holds Send |
| #1027 | 2026-12-25 | 5.0.2 | carried over from React | `19f2c215c` release: 4.0.0 | 2026-04-04 | 265 | medium | Opening a chat moves the keyboard to its composer even when you are typing somewhere else |
| #1028 | 2026-12-25 | 5.0.2 | older server code | `eab57653a` release: 0.9 | 2025-11-19 | 401 | medium | SillyTavern import gives every swipe of a line the chosen swipe's reasoning and model |
| #1029 | 2026-12-25 | 5.0.2 | older code (blame) | `c718ce549` release: 4.8.0 | 2026-08-12 | 135 | blame | The Almanack shows LLM-log tables as empty when only their queries fail |
| #1030 | 2026-12-25 | 5.0.2 | older code (blame) | `1e2aef31c` feat(library): Library views for pictures; one delete door ( | 2026-12-12 | 13 | blame | `quilltap stores delete` removes a file that is in use without saying so |
| #1031 | 2026-12-25 | 5.0.2 | older code (blame) | `1e2aef31c` feat(library): Library views for pictures; one delete door ( | 2026-12-12 | 13 | blame | Deleting a Library folder with thousands of files can hold the server while it looks up characters file by file |
| #1032 | 2026-12-25 | 5.0.2 | older code (blame) | `8b2423ceb` feat: live filesystem watcher for Scriptorium document store | 2026-04-17 | 252 | blame | In a store moved out to a folder, a picture that is edited or replaced keeps showing the old version |
| #1033 | 2026-12-25 | 5.0.2 | older code (blame) | `1dc11e947` refactor: character repository, vault layout table, and Auro | 2026-11-09 | 46 | blame | Saving dressing instructions or another fixed vault file can silently replace an uploaded file at that path |
| #1034 | 2026-12-25 | 5.0.2 | older code (blame) | `519575a7a` feat(cli): 4.5.0 release candidate | 2026-05-20 | 219 | blame | The CLI's `stores` previews miss an existing file when the path is typed with `./`, `//` or a backslash |
| #1035 | 2026-12-25 | 5.0.2 | older code (blame) | `519575a7a` feat(cli): 4.5.0 release candidate | 2026-05-20 | 219 | blame | `stores copy --dry-run` names the wrong file for a picture copied into a database-backed store |
| #1036 | 2026-12-25 | 5.0.2 | older code (blame) | `403194846` fix(scriptorium): make hard links between document stores re | 2026-08-03 | 144 | blame | Editing a hard-linked file outside Quilltap leaves its other names out of date in search |
| #1037 | 2026-12-25 | 5.0.2 | older code (blame) | `15e41bf82` feat!: one JSON envelope and one exit-code table for the CLI | 2026-12-08 | 17 | blame | `quilltap lock status` shows the port a server listens on but not its address |
| #1038 | 2026-12-25 | 5.0.2 | carried over from React | `c718ce549` release: 4.8.0 (squashed) | 2026-08-12 | 135 | high | Clicking a group's badge on a character opened from the Characters tab appears to do nothing |
| #1039 | 2026-12-25 | 5.0.2 | carried over from React | `c00fed49c` feat(themes): theme editor, drafts and live preview (Calliop | 2026-11-14 | 41 | high | Following a link to the same theme draft twice leaves the Atelier on its list of drafts |
| #1040 | 2026-12-25 | 5.0.2 | carried over from React | `5029075bb` Salon transcript as subscribed read, realtime updates (#61) | 2026-09-11 | 105 | medium | The open chat's header keeps the old title after the chat is retitled automatically or in another window |
| #1041 | 2026-12-25 | 5.0.2 | regression from a 5.0.x fix | `b099218c3` fix: Searching the open chat never finds text containing _,  | 2026-12-25 | 0 | high | Searching the open chat for _id or __init__ also matches plain "id" and "init", and excerpts drop marks that are part of the text |
| #1042 | 2026-12-25 | 5.0.2 | carried over from React | `6dad60923` release: 2.7.0 | 2026-04-01 | 268 | high | Text dimmed with opacity 40, 50, 75 or 80 still falls below 4.5:1 |
| #1043 | 2026-12-25 | 5.0.2 | older, missed by a narrow fix | `e513436c3` feat(themes): token registry and version 2 theme document (C | 2026-11-14 | 41 | medium | Category badges fall below 4.5:1 on cards, in the search dialog and in the outfit component picker |
| #1044 | 2026-12-25 | 5.0.2 | older code (blame) | `10e09b7c3` Fix: remaining WCAG items from release checklist 13 | 2026-10-28 | 58 | blame | Built-in icons keep the theme's text color in Windows High Contrast mode and can be nearly invisible |
| #1045 | 2026-12-25 | 5.0.2 | older code (blame) | `f48f34dc9` feat: cascading state (chat → project → group → general) wit | 2026-07-19 | 159 | blame | In an autonomous room, a second custom tool call in one turn can undo the first one's change to a character's fact sheet |
| #1046 | 2026-12-25 | 5.0.2 | older code (blame) | `f48f34dc9` feat: cascading state (chat → project → group → general) wit | 2026-07-19 | 159 | blame | When project, group or general state cannot be read, a custom tool's state change is saved to the chat instead |
| #1047 | 2026-12-25 | 5.0.2 | older, missed by a narrow fix | `7624332c0` feat: one character page in Aurora; autosave everywhere | 2026-11-06 | 49 | high | Undoing a character field just after its save lands can still keep the edit, if more was typed during the save |
| #1048 | 2026-12-25 | 5.0.2 | carried over from React | `4367a52f9` release: 4.4.0 | 2026-05-18 | 221 | high | A double click on "Try on" in the Wardrobe sends the outfit twice |
| #1049 | 2026-12-25 | 5.0.2 | carried over from React | `75c94bc80` fix: settings cards, tools cards and Aurora dialogs | 2026-11-27 | 28 | high | A refused save in the Settings prompt dialog can show its error out of sight above a long prompt |
| #1050 | 2026-12-25 | 5.0.2 | older, missed by a narrow fix | `8e855996c` Running histories and scene closing (all five phases of the  | 2026-12-14 | 11 | high | An error about standing facts can appear after the "Close the scene" dialog has been closed |
| #1051 | 2026-12-25 | 5.0.2 | carried over from React | `411ffe68b` release: 4.6.0 | 2026-06-04 | 204 | medium | The image viewer can show the wrong albums for a picture after paging away and back during a save |
| #1052 | 2026-12-25 | 5.0.2 | carried over from React | `d962f6abe` feat: toasts that wait to be read, and a failed turn's reaso | 2026-12-10 | 15 | high | The error for a document that would not close stays on screen after the document closes |
| #1053 | 2026-12-25 | 5.0.2 | regression from a 5.0.x fix | `adaa9e216` fix: A Library rename can be sent twice, showing an error af | 2026-12-25 | 0 | medium | A second name typed while a rename is still being saved is silently dropped |
| #1054 | 2026-12-25 | 5.0.2 | older code (blame) | `b0fc6973f` Overhaul roleplay-template formatting: delimiter kinds, unif | 2026-06-14 | 194 | blame | A roleplay template's prefix button strips bold and links from the line, and marks only one line of a selection |
| #1055 | 2026-12-25 | 5.0.2 | older code (blame) | `3688a608a` refactor: one reader and one writer for instance settings (S | 2026-12-09 | 16 | blame | Closing the Console with unsent attachments leaves their files in Quilltap General |
| #1056 | 2026-12-25 | 5.0.2 | carried over from React | `86fc15989` Calliope asks before sending a picture to a describer | 2026-12-13 | 12 | high | A file attached in a Console while a message is being sent disappears and is not sent |
| #1057 | 2026-12-25 | 5.0.2 | carried over from React | `86fc15989` Calliope asks before sending a picture to a describer | 2026-12-13 | 12 | high | Removing a Console attachment while its message is being sent deletes the file the message names |
| #1058 | 2026-12-25 | 5.0.2 | carried over from React | `095b22ea5` release: 4.14.0 | 2026-11-23 | 32 | medium | Atelier: a save whose answer is lost is reported as a change made elsewhere, and later edits are dropped |
| #1059 | 2026-12-25 | 5.0.2 | older code (blame) | `67ae4f83d` feat: Lantern/Aurora default aesthetics + resolve the Ariel  | 2026-06-08 | 200 | blame | The aesthetic editors open empty when the server's read of the file fails, and saving replaces the stored text |
| #1060 | 2026-12-25 | 5.0.2 | carried over from React | `7624332c0` feat: one character page in Aurora; autosave everywhere | 2026-11-06 | 49 | high | A failed last save of a character's depiction guidelines is not reported when you leave the section |
| #1061 | 2026-12-25 | 5.0.2 | carried over from React | `6d0a73d9f` release: 2.5.0 | 2026-04-01 | 268 | high | A tag color picked just before closing or reloading the page is not saved |
| #1062 | 2026-12-25 | 5.0.2 | carried over from React | `4737af898` Emoji fields take :shortcode: entry; tags ... get SVG glyphs | 2026-12-13 | 12 | high | Tags: after one tag's style fails to save, another tag's unsaved change can disappear or be undone |
| #1063 | 2026-12-25 | 5.0.2 | older, missed by a narrow fix | `e3e5273ef` feat: the Instance Settings export carries every setting (S6 | 2026-12-09 | 16 | medium | An imported theme choice or color mode does not appear until the page is reloaded |
| #1064 | 2026-12-25 | 5.0.2 | older server code | `f3892158d` feat(realtime): push interface updates over a WebSocket, tic | 2026-08-26 | 121 | medium | A settings change or import in one window does not reach another, and a later save there can undo it |
| #1065 | 2026-12-25 | 5.0.2 | older code (blame) | `39016ac53` fix(cheap-llm): judge background calls by silence, not total | 2026-12-18 | 7 | blame | A long Character Optimizer pass on a slow model is cut off after five minutes and sent again |
| #1066 | 2026-12-25 | 5.0.2 | older code (blame) | `15573c3a1` fix(optimizer): a non-array sub-step answer no longer kills  | 2026-09-03 | 113 | blame | The Character Optimizer reports nothing to suggest when a model's answer has an unexpected shape |
| #1067 | 2026-12-25 | 5.0.2 | older code (blame) | `6f962c048` release: 1.6 | 2025-11-29 | 391 | blame | Three image pickers offer HEIC, TIFF and BMP files that the server always refuses |
| #1069 | 2026-12-25 | 5.0.2 | older, missed by a narrow fix | `880ac2482` release: 3.3.0 | 2026-04-01 | 268 | high | After three wrong passphrases, the unlock page stays stuck even when another tab unlocks the instance |
| #1070 | 2026-12-25 | 5.0.2 | older code (blame) | `de5ef68e1` feat: Four-state character participation system (active/sile | 2026-03-23 | 277 | blame | Clearing an invalid stored compression can erase a newer summary saved a moment earlier |
| #1071 | 2026-12-25 | 5.0.2 | older code (blame) | `b15fe9404` Feature: Storyteller mode and declared tool effects | 2026-10-22 | 64 | blame | In a storyteller chat, a post with no text opens a round that can't be run or let lie |
| #1072 | 2026-12-25 | 5.0.2 | older code (blame) | `77759c08e` feat(salon): mirror conversation summaries into character va | 2026-06-17 | 191 | blame | In an autonomous room, keep_image reports an error for a picture it saves, and a retry files it twice |
| #1073 | 2026-12-25 | 5.0.2 | older code (blame) | `3cd240e45` release: 2.8.0 | 2026-01-30 | 329 | blame | The migration logger never writes to the log files, so a key-mismatch exit and every migration line are missing from them |
| #1074 | 2026-12-25 | 5.0.2 | older, missed by a narrow fix | `9b036b665` release: 2.10.0 | 2026-04-01 | 268 | medium | After a plugin reload, a re-pointed development link and any ES module files still run the old code until a restart |
| #1075 | 2026-12-25 | 5.0.2 | older server code | `23da0b322` feat(scriptorium): quilltap sync | 2026-09-21 | 95 | high | Syncing a store fails on every run when a deleted folder still holds a file the sync ignores, such as .DS_Store |
| #1076 | 2026-12-25 | 5.0.2 | older code (blame) | `af48f6cc2` Memory refactor Phase B: index owns vectors, one deletion pa | 2026-10-13 | 73 | blame | An edit to a memory is lost if Search & Replace is embedding that memory at the same moment |
| #1077 | 2026-12-25 | 5.0.2 | older code (blame) | `2c3b2de77` feat: Search & Replace across the whole instance, from the L | 2026-12-04 | 21 | blame | A character's Rename / Replace preview holds the server while it reads one very large chat |
| #1078 | 2026-12-25 | 5.0.2 | older code (blame) | `2c3b2de77` feat: Search & Replace across the whole instance, from the L | 2026-12-04 | 21 | blame | A Search & Replace that fails partway through a chat leaves the Scriptorium transcript stale |
| #1079 | 2026-12-25 | 5.0.2 | older code (blame) | `14204dc60` fix: leave room in the context window for the prompt | 2026-12-03 | 22 | blame | A llama.cpp profile keeps the old context window after the server is restarted with a different model |
| #1080 | 2026-12-25 | 5.0.2 | older code (blame) | `b15fe9404` Feature: Storyteller mode and declared tool effects | 2026-10-22 | 64 | blame | A failed read of the saved plugin settings is taken for "nothing saved", so plugin tools vanish and MCP connections close |
| #1081 | 2026-12-25 | 5.0.2 | older code (blame) | `872bf2f7e` release: 2.4.0 | 2025-12-17 | 373 | blame | Gemini is not told the type of an optional or union tool parameter |
| #1082 | 2026-12-25 | 5.0.2 | older code (blame) | `880ac2482` release: 3.3.0 | 2026-04-01 | 268 | blame | A console or one-shot run that hits the output limit runs some of its tool calls and loses the one that was cut off |
| #1083 | 2026-12-25 | 5.0.2 | older code (blame) | `880ac2482` release: 3.3.0 | 2026-04-01 | 268 | blame | The help chat and Carina run some tool calls of a reply that hit the output limit, and lose the one that was cut off |
| #1084 | 2026-12-25 | 5.0.2 | not dated |  |  |  |  | Ollama: an error partway through a reply is dropped, so a tool call cut off at the token limit silently ends the turn |
| #1085 | 2026-12-25 | 5.0.2 | regression from a 5.0.x fix | `1434cbe3e` fix: The provider wizard can finish with no connection profi | 2026-12-25 | 0 | high | The setup wizard says a provider's address is not kept when a saved embedding profile still holds it |
| #1086 | 2026-12-25 | 5.0.2 | older code (blame) | `872bf2f7e` release: 2.4.0 | 2025-12-17 | 373 | blame | The Almanack keeps listing models a provider no longer offers, including Ollama embedding models as chat models |
| #1087 | 2026-12-25 | 5.0.2 | older, missed by a narrow fix | `fab56c313` release: 4.3.0 | 2026-04-27 | 242 | high | The embedding profile editor lists the same Ollama model twice after Fetch Installed Models |
| #1088 | 2026-12-25 | 5.0.2 | not dated |  |  |  |  | Listing Ollama models can take minutes when the server lists its models but does not describe them |
| #1089 | 2026-12-25 | 5.0.2 | older, missed by a narrow fix | `6d0a73d9f` release: 2.5.0 | 2026-04-01 | 268 | high | The AI Wizard's picture chooser does not offer AVIF or SVG files the upload accepts |
| #1090 | 2026-12-25 | 5.0.2 | older, missed by a narrow fix | `39c8a0f43` feat: Scriptorium Phase 3.3 - Quilltap-native document editi | 2026-04-14 | 255 | high | doc_write_file creating a new file can overwrite one created at the same path in the meantime |
| #1091 | 2026-12-25 | 5.0.2 | older server code | `fb8e72b96` release: 1.7.31 | 2026-04-01 | 268 | medium | OpenRouter and llama.cpp report a reply that ended with no finish reason as finished normally |
| #1092 | 2026-12-25 | 5.0.2 | older code (blame) | `ac6348c5f` Memory refactor Phase D: extraction — one context, four pass | 2026-10-13 | 73 | blame | Memory extraction shows the summary of earlier events when writing memories for a character without history access |
| #1093 | 2026-12-25 | 5.0.2 | older code (blame) | `4367a52f9` release: 4.4.0 | 2026-05-19 | 220 | blame | Rebuild Summary leaves the old summary in the characters' vaults until the new one is written |
| #1094 | 2026-12-25 | 5.0.2 | older server code | `dcdb1fa79` feat: Pending tool results in composer | 2026-02-02 | 326 | high | A chat message sent with a file and no text is not recorded, and its file is not linked or announced |
| #1095 | 2026-12-25 | 5.0.2 | carried over from React | `2def721a7` release: 1.5.30 | 2026-04-01 | 268 | high | Saving a memory in the editor undoes changes made to that memory while the editor was open |
| #1096 | 2026-12-25 | 5.0.2 | older server code | `40fab1c54` Fix: doc tools can read, grep and search chat uploads (bugs  | 2026-10-23 | 63 | medium | doc_read_file says an .svg kept as a picture is not found when it has no album record or automatic description |
| #1097 | 2026-12-25 | 5.0.2 | older code (blame) | `c528dba47` Canonical mount-point file write pipeline + per-file REST it | 2026-06-10 | 198 | blame | `stores write`, `copy` and `move` report "Checksum mismatch" for a large lossless WebP that was stored successfully |
| #1098 | 2026-12-25 | 5.0.2 | older code (blame) | `ae71c0c8c` release: 2.0.0 | 2026-04-01 | 268 | blame | An API key added, changed or deleted in one window does not update the key list in another open window |
| #1099 | 2026-12-25 | 5.0.2 | older code (blame) | `2432b9057` release: 4.10.0 | 2026-10-14 | 72 | blame | An overwrite import that fails or stops partway can leave a replaced chat without its annotations, informs, open documents, scene closes and timelines |
| #1100 | 2026-12-25 | 5.0.2 | older code (blame) | `9c6aefa1f` feat(salon): save-image button on chat message toolbar | 2026-05-17 | 222 | blame | In an autonomous room, deleting a kept picture and keeping it again with a new caption loses it from the album |
| #1101 | 2026-12-25 | 5.0.2 | older, missed by a narrow fix | `d8f2e372d` feat(tools): new doc_copy_file LLM tool for cross-store file | 2026-04-23 | 246 | high | doc_copy_file can overwrite a file created at the destination while the copy is under way |
| #1102 | 2026-12-25 | 5.0.2 | older code (blame) | `4367a52f9` release: 4.4.0 | 2026-05-19 | 220 | blame | A summary update already running when the summary is discarded (message edit or delete, or Rebuild Summary) brings the old summary back |
| #1103 | 2026-12-25 | 5.0.2 | older code (blame) | `f5a844fc5` release: 4.16.0 release-checklist walk — bug-hunt fixes, har | 2026-12-06 | 19 | blame | Fold memories give a character without history access events from before it joined |
| #1104 | 2026-12-25 | 5.0.2 | older server code | `6dad60923` release: 2.7.0 (squashed) | 2026-04-01 | 268 | medium | The AI Wizard can describe a picture the vision model never received, such as an SVG picked from the gallery |
| #1105 | 2026-12-25 | 5.0.2 | older server code | `6dad60923` release: 2.7.0 (squashed) | 2026-04-01 | 268 | high | The AI Wizard accepts a large picture, then refuses it as too large when generation starts |
| #1106 | 2026-12-25 | 5.0.2 | older code (blame) | `a8d8b94c1` feat(scriptorium): per-document policy frontmatter (embed/ch | 2026-06-19 | 189 | blame | In an autonomous room, list_images and doc_list_files still list a file the character deleted earlier in the same turn |
| #1107 | 2026-12-25 | 5.0.2 | older code (blame) | `d7b2be8be` Add Carina: inline LLM queries to a designated answerer char | 2026-06-07 | 201 | blame | The consoles, help chat and Carina give no notice when a reply may be missing its ending |
| #1108 | 2026-12-26 | 5.0.2 | older server code | `1ca45c171` release: 4.11.0 | 2026-10-28 | 59 | medium | In an autonomous room, deleting or moving a file the character created earlier in the same turn does nothing |
| #1109 | 2026-12-26 | 5.0.2 | older code (blame) | `519575a7a` feat(cli): 4.5.0 release candidate | 2026-05-20 | 220 | blame | Moving or renaming a file in a folder-backed store can overwrite a file created at the destination at the same moment |
| #1110 | 2026-12-26 | 5.0.2 | older code (blame) | `0a0419f51` fix: vault names and paths are one case-insensitive namespac | 2026-07-17 | 162 | blame | In an autonomous room, doc_delete_folder deletes a folder the character has just moved a file into |
| #1111 | 2026-12-26 | 5.0.2 | older code (blame) | `7b5549e98` refactor: database and document-store layers, with the bugs  | 2026-12-01 | 25 | blame | An empty file made by doc_write_file in an autonomous room can be refused without a note, and text added to it next can land in someone else's file |
| #1112 | 2026-12-26 | 5.0.2 | older, missed by a narrow fix | `d1c06cd9d` feat(scenarios): Scenario Builder - the Host researches and  | 2026-09-23 | 94 | medium | The Scenario Builder, Atlas lore drafts, the wardrobe designer and custom-tool research give no notice when the answer may be missing its ending |
| #1113 | 2026-12-26 | 5.0.2 | older code (blame) | `ab36d6cfc` feat: chats make independent calls in parallel, under their  | 2026-12-05 | 21 | blame | A timed-out model call during memory extraction from a chat stretch can duplicate or over-count other characters' memories |
| #1114 | 2026-12-26 | 5.0.2 | older server code | `411ffe68b` release: 4.6.0 | 2026-06-04 | 205 | medium | In an autonomous room, moving a file to a path that gets taken during the turn silently loses every document change of that turn |
| #1115 | 2026-12-26 | 5.0.2 | older server code | `411ffe68b` release: 4.6.0 | 2026-06-04 | 205 | medium | In an autonomous room, an open document points at someone else's file after a character's move of it fails |
| #1116 | 2026-12-26 | 5.0.2 | older code (blame) | `c34986421` scriptorium: folder browser for document stores | 2026-10-31 | 56 | blame | In an autonomous room, moving a file in a folder-backed store and writing a new file at its old path can discard the turn's other document changes |
| #1117 | 2026-12-26 | 5.0.2 | older, missed by a narrow fix | `411ffe68b` release: 4.6.0 | 2026-06-04 | 205 | medium | In an autonomous room, a file whose move was refused is overwritten by the next file the character writes at its old path |
| #1118 | 2026-12-26 | 5.0.2 | older, missed by a narrow fix | `1ef63f257` fix: In an autonomous room, doc_delete_folder deletes a fold | 2026-12-25 | 1 | high | Restoring an older backup can bring back document-store files and folders whose folder record is missing, and nothing repairs them |
| #1119 | 2026-12-26 | 5.0.2 | older code (blame) | `ac6348c5f` Memory refactor Phase D: extraction — one context, four pass | 2026-10-13 | 74 | blame | Memories from a chat stretch can be formed twice when the summary is discarded during its background update, or when that job fails |
| #1120 | 2026-12-26 | 5.0.3 | older, missed by a narrow fix | `411ffe68b` release: 4.6.0 | 2026-06-04 | 205 | low | In an autonomous room, moving a document that someone else deletes during the turn does nothing, and the chat is not told |
| #1121 | 2026-12-26 | 5.0.2 | older, missed by a narrow fix | `6458feefa` release: 4.7.0 (squashed) | 2026-06-20 | 189 | medium | In an autonomous room, a file a character edits in a folder-backed store drops out of semantic search, or stays searchable by outdated text |
| #1122 | 2026-12-26 | 5.0.2 | older code (blame) | `ac6348c5f` Memory refactor Phase D: extraction — one context, four pass | 2026-10-13 | 74 | blame | Deleting or regenerating the last message memory extraction read makes it read the whole chat again and form duplicate memories |
| #1123 | 2026-12-26 | 5.0.3 | older code (blame) | `8e855996c` Running histories and scene closing (all five phases of the  | 2026-12-14 | 12 | blame | Closing a scene while a summary update or episode catch-up is running can make later episode memories form twice |
| #1124 | 2026-12-26 | 5.0.3 | older code (blame) | `66c9a4866` feat: cross-suggest doc file/folder tools when path type mis | 2026-04-17 | 253 | blame | doc_move_file and doc_copy_file errors tell characters to use tools they are never offered |
| #1125 | 2026-12-26 | 5.0.3 | older server code | `64743ee13` Fix bugs 245 and 246: reopened turns re-extracted; consolida | 2026-10-13 | 74 | high | Deleting only a user message can lose the previous turn's memories when that turn's memory job is waiting for a retry |
| #1126 | 2026-12-26 | 5.0.3 | older server code | `fab56c313` release: 4.3.0 | 2026-04-27 | 243 | medium | Moving or renaming a symbolic link in a folder-backed store moves the file it points to and leaves the link broken |
| #1127 | 2026-12-26 | 5.0.3 | older, missed by a narrow fix | `64743ee13` Fix bugs 245 and 246: reopened turns re-extracted; consolida | 2026-10-13 | 74 | medium | Deleting a reply while its memory job is running, or rewinding past a turn, makes memory extraction read lines again and form duplicate memories |
| #1128 | 2026-12-26 | open | older server code | `b0eea4642` release: 4.9.0 | 2026-09-05 | 112 | medium | A LoRA set on a NanoGPT Qwen Image 2.1 profile is never used, and the user is not told |
| #1129 | 2026-12-26 | open | older server code | `d1c06cd9d` feat(scenarios): Scenario Builder - the Host researches and  | 2026-09-23 | 94 | high | The Scenario Builder logs "Chat not found" warnings when it runs without a chat |
| #1130 | 2026-12-26 | open | older server code | `34d93201d` refactor(memory): per-turn extraction replaces per-message f | 2026-04-30 | 240 | high | Deleting a user message while its own turn's memory job is waiting can leave the reply to it without memories |
| #1131 | 2026-12-26 | open | older server code | `fab56c313` release: 4.3.0 | 2026-04-27 | 243 | medium | doc_move_file and a Document Mode rename say an uploaded file in a database-backed store is not found |
| #1132 | 2026-12-26 | open | older server code | `851eddbdb` bugfix: started 4.3.0 bug branch | 2026-04-27 | 243 | high | The description of doc_copy_file given to characters does not say that it copies text files only |
| #1133 | 2026-12-26 | open | regression from a 5.0.x fix | `3311d28fd` fix: document tool errors name only tools a model is offered | 2026-12-25 | 1 | high | In a room that does not allow deletions, doc_move_file tells characters to finish a folder move with doc_delete_folder, which they do not have |
| #1134 | 2026-12-26 | open | older, missed by a narrow fix | `c528dba47` Canonical mount-point file write pipeline (#25) | 2026-06-10 | 199 | high | Moving a folder in a folder-backed store to another depth breaks the relative symbolic links inside it |
| #1135 | 2026-12-26 | open | older server code | `39c8a0f43` feat: Scriptorium Phase 3.3 - Quilltap-native document editi | 2026-04-14 | 256 | low | Editing a document through a symbolic link lists its text in search twice, and the linked-to file's entry can stay out of date |
| #1136 | 2026-12-26 | open | regression from a 5.0.x fix | `c49e5ece7` fix: Document tools overwrite a user's edit, a deleted docum | 2026-12-25 | 1 | medium | In an autonomous room, a new file written where a character moved a document away is not saved if someone else had deleted that document |
| #1137 | 2026-12-26 | open | older server code | `c528dba47` Canonical mount-point file write pipeline + per-file REST it | 2026-06-10 | 199 | high | Moving a linked folder to another depth in a folder-backed store breaks the link |
| #1138 | 2026-12-26 | open | older server code | `6458feefa` release: 4.7.0 | 2026-06-20 | 189 | high | A folder move treats a broken symbolic link at its destination as a free path |
| #1139 | 2026-12-26 | open | older server code | `1e2aef31c` feat(library): Library views for pictures; one delete door ( | 2026-12-12 | 14 | medium | A refused or failed delete of an in-use file has already cleared the file's uses |
