# Fault classes: the questions to ask of every change

Read before designing a feature or writing its spec, fixing a bug, giving existing code a new caller, or planning a port or rewrite. Part of the [rules index](README.md); the short form is in [CLAUDE.md](../../../CLAUDE.md#five-questions-for-every-change).

The other rules files say where each door is. This one says what to ask so that a change reaches every door it must. It comes from the 270 bug issues found around the 5.0.0 release: [BUG_ORIGINS_5_0.md](../BUG_ORIGINS_5_0.md#what-the-faults-have-in-common) has the tally and the issues in each class.

More than four in five of those issues fall under the five questions below, and they share one cause. The code was right for one path, one moment, one outcome and one caller, and nothing in the work asked about the others. The spec told the usual story, the code built it, the tests replayed it, and a later fix repaired the one case that was reported. The questions below were asked only at the end, by a release's bug hunt, months later: the median fault was 142 days old when it was found.

**Ask them when the change is designed, and write the answers into the spec or the issue**: the Enhancement form has a section for them, The five questions ([workflow.md](workflow.md#filing-enhancements)). A question with nothing behind it takes one line ("no other writers"). Ask them again of the finished diff.

## 1. What can change while this runs?

**Anything read before an `await` may be stale after it.** The gap is a save's round trip, an upload, a model call, a debounce timer, or a whole autonomous turn. In it a person edits, deletes, undoes, clicks again, pages on or closes the dialog; a background job, a second tool call or another window writes. 44 issues (16%).

- **A write that follows a wait is conditional on what it read.** Carry a version and let the write refuse or plan again: a document's mtime (`expected_mtime`, the documents core), a memory's `expectedTextHash`, a compare-and-set on the status that was read (`updateQueuedPayload`), a plan passed as a function of the row and not as a ready-made patch (#1076). Or read again immediately before the write, with no yield between the two (#976). Never write a row from the first read of a long operation (#869, #907, #929, #1102).
- **Write the field you changed, not the object you loaded.** A whole-object or whole-list save puts every other field back as it was when the page opened or the job began (#872, #900, #1095).
- **A check and the act that depends on it are one step.** A create that must not replace is a create-only write; a find-then-create on a unique key is `upsertByKey`; work that must not overlap is `createKeyedLock` or `createSingleFlight` (`lib/utils/`). A check followed by a separate write is a race however short the gap (#939, #963, #1090, #1101, #1109).
- **In the interface, an action in flight has three duties.** It cannot be fired a second time (#877, #887, #1048). It does not swallow the next *different* input: the guard against a double submit must not drop a second name typed during the save (#1053). And its answer is ignored once the person has moved on: closed the dialog, paged to another picture, undone the edit (#873, #883, #1050, #1051). Work waiting on a timer is sent before its view goes (#897, #1061).

## 2. What happens when a step fails?

**"Could not read" is never "nothing there".** 28 issues (10%), and 8 more where the order of the steps made a failure destructive.

- **A read that feeds a write, a delete or a decision is the strict one.** The ordinary finders answer empty when the read fails, which is right for a listing and wrong everywhere else ([data-and-jobs.md](data-and-jobs.md#repositories): `findByFilterOrThrow`, `findAllOrThrow`, `withStrictRepositoryFailures`). A caller that prefers an empty answer says so at the call, with a reason, through `readOr`. An editor opened on a failed load and then saved writes emptiness over the stored text (#896, #1059). A failed read taken for "no settings" closes connections (#1080), one taken for "no state in this tier" sends the write to another tier (#1046), and one taken for "no digests" deletes the file (#969).
- **A failure is never kept as an answer.** A connection that failed once is not "initialized", a link that failed once is not dead, and an index that failed to load is not empty (#871, #885, #908).
- **A model's answer that is cut off, refused or the wrong shape is a failure.** It is not content to save (#977), not "nothing to suggest" (#1066), and not a finished reply (#1091, #1107). A copy cut to fit a prompt is for the prompt: never revise the stored text from it (#904). Output is not cut or dropped in silence either (#916).
- **Build the new before removing the old.** Validate everything, write the replacement, swap, then delete, in one transaction where the store allows (`runAtomicallyOnMainDb`). The door for a row that arrives is `insertUnderPolicy`'s `overwrite`, whose type takes no removal without its transaction; `replace-order.test.ts` fails on a function that deletes from a repository or a store and then writes to the same one. A replace that deletes first loses the original when the create is refused (#968, #1019, #1020, #1099). Do not clear what points at a thing until its delete can no longer fail (#1139).
- **Report what happened.** A step that fails after its effect has landed must not report a plain failure, because the caller will try again and do it twice (#942, #1072). A refusal reaches the person where they can see it (#878, #884, #1049) and reaches the log file (#943, #1073).
- **"Fails soft" is decided for one caller.** A default that is right where it was written (an empty list for a display, a quiet skip for a staff post, `null` for "none") is a fault when a new caller inherits it. Decide it again for each (#933, #936, #1111).

## 3. Who else writes this, and who else reads it or keeps a copy?

**The largest family: 84 issues (31%).** A rule was applied on the path the author was looking at and not on its siblings (60), or a copy of a fact was not told when one of its writers changed it (24).

- **List the ways in.** The interface, the route and its `?action=` siblings, a tool call, an autonomous room, the Courier's paste, a `.qtap` or SillyTavern import, a restore, the CLI, a background job, Search & Replace, another window. A rule that must hold for the data must hold on every one, so it belongs in the door they share and not at a caller. The delete routes went through the one door and the recursive folder delete and the CLI did not (#889, #1030). The Salon's loop handled a reply cut off at the output limit and the consoles' copies of the loop did not (#1082, #1083). Replies pasted in through the Courier never reached the search index (#1018).
- **List the copies.** The query cache here and in other windows (a realtime topic), a tab's title, the full-text index, conversation chunks and their vectors, the running summary and its mirror in each vault, the memories formed from a line, the thumbnail cache, what the job child has cached, a saved list of a provider's models. Every writer refreshes every copy, which is practical only when the refresh hangs on the write door (a repository hook, `publishRealtime` from the repository, `triggerConversationRender`). An edit, a delete, a regenerate, a re-attribution and a rebuild all change a line that a summary, its vault mirrors and the search transcript were made from, and the pairs of writer and copy were found one at a time (#918, #954, #1015, #1093).
- **A rule about who may see something is applied once, where the text is read for a character.** "A character without history access does not learn what came before" was enforced reader by reader, and five readers were found in five issues: the posted summary, the vault's copy, Continue Elsewhere, the background given to memory extraction, and fold memories (#958, #1024, #1025, #1092, #1103). Whispers (#957) and disguises (#930) went the same way. A new reader of a chat's text asks the door, and a new rule of this kind is a new filter in the door.
- **Two lists that must agree are one list.** Derive one from the other, or hold them equal with a test: the file types a picker offers and the types the server takes (#1067, #1089); the tool names in an error message or a tool's description and the tools a character is offered (#1124, #1132, #1133); a sentence in a help page and the code (#959); a CLI preview and the server's rule (#999, #1034, #1035); a hand-kept table of model families (#1128); each provider's handling of how a stream ends (#949, #1084, #1091).
- **Whatever is written has a reader, and whatever is stored travels.** A setting nothing reads (#1003), an event nothing reads (#1004), rows a backup leaves out (#989), an id an import does not remap (#1023).

## 4. Where else does this run, and on what data?

**Reuse changes the contract.** 24 issues (9%). Fifteen of them, and three more counted under question 1, come from one move: tools written for a Salon turn in the server process (the document tools, the picture tools, a custom tool's state) were offered to autonomous rooms, whose turns run in the job child.

- **In the job child a write is buffered until the job ends** ([BACKGROUND_JOBS_CHILD.md](../BACKGROUND_JOBS_CHILD.md)). A handler cannot read back what it wrote, a write returns nothing to decide on, and the gap between a tool's read and its write is the whole turn and not a few milliseconds. That rule was already in CLAUDE.md. What was missing was the audit when the tools were reused: nobody listed what each handler took for granted.
- **Before code gets a new caller, a new process or a new source of data, list what the old one gave it for free, and check each.** A chat exists (#1129). There is one window (#922, #1064, #1069). The list is the full browser's and not a picker's (#886). The gate runs only at page load (#972). The phase may fail quietly (#933). The path it resolves is right for a read and wrong for a move (#1126).
- **The database holds every version's output.** A rule about the shape of data applies to rows written before the rule existed, to archives made before it, and to rows a restore or an import brings in after the migration has been recorded (#978, #987, #1002, #1118). A repair of rows that a backup can carry also runs on restore ([data-and-jobs.md](data-and-jobs.md#writing-migrations)).

## 5. Zero, two, many, huge, slow?

**The usual case hides the rest.** 43 issues (16%). About a quarter of all 270 say in their own words that the usual case hid the fault: one picture in a reply, words in every post, a fast local server, macOS.

- **Zero and nothing.** A post with no text (#1071, #1094), a cleared number field (#898), an empty `PORT` (#945), a change that changes nothing (#1016).
- **Two of what is usually one.** Two pictures in one reply (#931), two characters with one name (#1017), two providers in the wizard (#991), two windows.
- **One thing under two names.** Compare by id, never by display name, and compare a path or a name through its one normalizer and nowhere else (#938, #961, #1034, #1087). A symbolic or hard link is a second path to the same file (#1036, #1126, #1134).
- **Huge.** The server is one thread and SQLite calls are synchronous. A loop over rows whose number the user controls is a `forEachRow` ([data-and-jobs.md](data-and-jobs.md#many-rows)), which gives other work a turn. It reads only the columns it needs and looks things up in one pass and not once per row, or it runs as a job (#965, #966, #976, #1031, #1077).
- **Slow, or never.** Every wait on a provider, an upload or another process has a limit and a way out for the person (#1026, #1088). The limit is on silence and not on length: a slow model is not a dead one (#1065).
- **Elsewhere.** A Windows path (#888), a Linux host with an `/app` folder (#944), a case-sensitive disk, forced colors (#1044).

## Fixing a bug: the class, not the report

Of the 134 issues found during the work on 5.0.1 to 5.0.3, 74 name an earlier fix in their own account of why they survived: it covered a neighboring case and stopped, or it made this one reachable. Seven of the 270 are a fix's own regression. A report is one sample of a class, and the Bug form's Class field records which ([workflow.md](workflow.md#filing-bugs)), so the tally can be taken again without reading every issue. Before writing the fix:

1. **Name the rule the bug breaks**, in a sentence that does not mention the place it was found: "a create must not replace a file made in the meantime", not "`doc_write_file` overwrites".
2. **Find every place the rule applies.** The function's other callers; the sibling tools, routes, actions, providers and surfaces; the opposite direction (source and destination, create and overwrite, reader and writer, the tab that submits and the tab that watches). The rule above was three issues: the write, then the copy, then the move (#1090, #1101, #1109).
3. **Fix at the door.** If the siblings share a function, the fix goes there. If they do not, that is the finding: make the door, or fix every sibling in the same change. File each one you knowingly leave ([workflow.md](workflow.md#filing-bugs)).
4. **If the fix adds a guard, look at its other side.** A wait needs something that ends it (#1026). A guard that drops a duplicate must still take the next request that differs (#1053). A dedupe must not hold urgent work behind slow work (#1010). Text reduced for matching must still tell `_id` from `id` (#1041). Advice in an error message must be true for every caller that can see it (#1133).
5. **Test the neighbors.** The regression test for the reported case passes on a narrow fix. Add the other input, the other order, the second caller, and a failure after the step the fix added. Where an existing test asserts the faulty result, change it and say so in the commit (#1046, #1066, #1136).
6. **Correct the sentences that state the old behavior**: comments, rules files, help pages. "The move already landed" was true in the Salon and false in the job child (#1115).

## Doors

**A door is finished when every caller goes through it and a gate fails on the next one that does not.** The sibling faults sit in three places: a door some callers were never moved to (#889, #1030, #1072, #1104, #1105), a rule that is only a sentence in a rules file, and two hand-kept copies. #1027 and #1052 each broke a rule already written in [frontend.md](frontend.md); in the first, the helper that kept the rule was private to one file. When you build or extend a door, move every caller in the same change, export the helper, and add the grep-test, lint rule or type that refuses a bypass ([workflow.md](workflow.md#gates)).

**A known gap is an issue, not a comment.** About one in ten of the 270 cite a comment, a spec, a help page or a developer document that recorded the unhandled case, was worded to match it, or stated a guarantee that a later change had made untrue. The limits of a buffered move stood in the developer docs while later fixes made them reachable (#1110, #1114, #1115). When you leave a case unhandled, file it. When a change alters what a function guarantees, search for the sentences that rely on the old guarantee.

## Tests

More tests of the usual case would not have found these. Nearly half of the 270 say what the existing tests covered, and it was the path the author had in mind. Take a change's tests from its answers to the five questions: the edit made during the save, the read that fails, the second way in, the run in the job child, the empty input and the very large one. Make a mocked failure fail the way the real thing fails: a mock that throws where the real repository answers empty tests a path that cannot happen and hides the one that can (#921, #1059).

## Ports and rewrites

**A port that preserves behavior preserves the faults.** The 5.0 port to Angular introduced one of the 270 and carried 54 across, and it noted thirty more on the way in four batch issues (#852 to #855). Porting a fault as it was is the right rule for a row, because it keeps each row's check a comparison with the old screen. What the port lacked was a step before the first row:

- **Decide which fault classes the new foundation makes impossible, and build those pieces first.** Most of the carried faults are the interface's form of questions 1 and 2: a double submit, input lost during a save, a late answer applied to a closed dialog, a failed load drawn as an empty editor. Where the port had a shared piece (`draftOf`, `DocumentSaver`, the modal's dirty guard, toasts with stable ids), screens were ported onto it. Where it had none, each component's own busy flag and save handler came across with its gaps.
- **Sort what is found on the way by class**, and fix each class once in the new code when the port is done, rather than one issue per screen.
