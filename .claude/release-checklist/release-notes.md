# Release checklist: Release Notes

A step brief for [/release-checklist](../commands/release-checklist.md). The coordinator's rules on scope, testing and commits apply. Runs after the **docs** step, so the CHANGELOG, help pages and README it draws on are final. A subagent drafts or revises; the coordinator then puts the result in front of the human, because the notes are theirs to approve.

**Goal:** `docs/releases/{version}.md` **must exist for a production release**, match the version being released exactly (the `version` in `package.json` without its `-dev.N` or `-bugfix.N` suffix), and tell users what this release means for them.

## Which kind of release

```bash
node -e "console.log(require('./package.json').version)"
```

- `X.Y.0-dev.N` — a **minor or major** release. Follow the procedure below.
- `X.Y.Z-bugfix.N` — a **patch** release. Follow the bugfix format in [tag-for-release](../commands/tag-for-release.md#bugfix-releases-patch-version-bump-from-bugfix-branch): a paragraph or two in the house voice on what was fixed and why, plus the installation section.

## Minor or major release

When `package.json` reads `X.Y.0-dev.N`, check `docs/releases/X.Y.0.md` first.

- **It doesn't exist:** draft it from scratch with the steps below.
- **It already exists:** it's a draft from earlier in the cycle, and it may hold the human's own edits. **Revise it in place; never rewrite or regenerate it.** Find when it was last touched (`git log -1 --format='%h %ad' --date=short -- docs/releases/X.Y.0.md`; if it's uncommitted, ask, or treat the whole cycle as the range). Then gather the change surface below *from that point*, and compare the full cycle against what the notes already say. Add what's missing in the sections where it belongs, and fix claims that later commits made untrue (a feature renamed, reverted or changed). Update `Upgrading`, `Repairs` bug counts and version strings. Keep existing wording, structure and section order unless they are now wrong. Afterward, tell the human what you added, changed and removed, section by section. The release notes are for **users**, so they are written in the **house voice** (steampunk + Roaring 20s + Great Gatsby + Wodehouse + Lemony Snicket) — the opposite of the CHANGELOG, which is plain developer English. Don't copy CHANGELOG bullets across; translate what they mean for someone using Quilltap.

### Gather the change surface

1. Release version: strip `-dev.N` from `package.json` (`4.11.0-dev.106` → `4.11.0`). The previous minor is `X.(Y-1).0`.
2. Commits since the previous minor shipped — the `rel/` tag marks the merge of that release back into main. Range to `HEAD`, not `main`: in a worktree or cloud session the work is on the current branch, and a cloud checkout may have no local `main` at all. Use `rel/X.(Y-1).0` (the minor), not `scripts/last-release-tag.sh` — after a patch release that prints `rel/X.(Y-1).N`, which would drop the early part of the cycle. If the tag is missing, the clone is shallow or tagless: `git fetch --unshallow --tags` (or `git fetch --tags`).
   ```bash
   git log --no-merges --format='%h %ad %s' --date=short "rel/X.(Y-1).0"..HEAD
   ```
   Read bodies (`git show --stat <sha>`) for anything whose subject is ambiguous.
3. The `### X.Y-dev` section of [docs/CHANGELOG.md](../../docs/CHANGELOG.md) — the most complete account of what changed. Also skim feature specs moved into `docs/developer/features/complete/` this cycle, `help/*.md` changes (`git diff --stat "rel/X.(Y-1).0"..HEAD -- help/`), and bugs closed this cycle (`gh issue list --state closed --label bug --search "closed:>=<previous release date>"`).
4. Anything in the patch releases `X.(Y-1).1`, `X.(Y-1).2`, … was already announced in their own notes — don't re-announce it as new.
5. Migrations added this cycle (`git diff --name-only "rel/X.(Y-1).0"..HEAD -- migrations/scripts/`) — these feed the **Upgrading** section.

### Read the precedent

Read the previous two minor releases' notes in full (`docs/releases/X.(Y-1).0.md`, `X.(Y-2).0.md`). They set the structure, length and voice; match them rather than inventing a new shape.

### Structure

1. **Frontmatter:**
   ```markdown
   ---
   title: "Quilltap X.Y.0"
   version: "X.Y.0"
   pubDate: YYYY-MM-DD
   description: "<one long paragraph in the house voice summarising the whole release>"
   draft: false
   ---
   ```
2. **Italic prologue** (two short paragraphs): what the previous release made possible and what it still couldn't do; then "*X.Y is the release in which the house …*" — one image that names the theme of the cycle.
3. `---`, then the **overview**: the headline body of work, then "N further bodies of work define the cycle", then "N more earned their places", then anything that leaves or changes in a way worth reading before upgrading (pointing to **Upgrading**). Close with "The thesis is simple: *…*" contrasting this release with the last.
4. **Themed sections** (`##`), each with `###` subsections, grouped by what the user experiences — not by code area or commit order. Section titles are evocative but still say what they are about ("A Clothing System, Not a Closet", "The Concierge, Rebuilt"). Name features by their house names (the Salon, Aurora, the Commonplace Book, the Concierge, the Lantern, Pascal, the Host, …) and bold the first mention of each new feature.
5. **Under the Floorboards** — internal work a user would still notice (speed, disk, reliability, API behaviour), kept short.
6. **Repairs** — a paragraph on how many bugs were filed and closed (catalogue bug numbers and/or GitHub `#N` issues), then a representative handful told as small stories (what you saw, why), not a list of ids. Big fixes get their own subsection above instead.
7. **Upgrading** — one bold lead sentence per item, then plain detail: slow or irreversible migrations, settings that move or are renamed, changed defaults, renamed tools or API actions without aliases, anything the user should check. This section may be plainer than the rest; accuracy beats flourish. End with the Node.js requirement.
8. **Installation** — copy from the previous release's notes and update every version string (Docker tag especially).
9. `---`, then an **italic epilogue** of several short paragraphs revisiting the release's themes as images, ending "*X.(Y-1) made the house …. X.Y …*" and the signature line "*— Ariadne, for the Bureau, <Month D, YYYY>*".

### Voice

- Second person to the reader ("you"); the house, its staff and residents as characters.
- Wit carries information — every flourish must still tell the reader what changed and why they would care. If a sentence would be just as true of any release, cut it.
- Concrete over grand: name the button, the tab, the setting, the command (`quilltap sync`, `?action=…`) where a user would look for it.
- No dev-speak in the prose sections (no "refactor", "chokepoint", "repository", file paths) except under **Under the Floorboards** and **Upgrading**, and even there explain the effect, not the code.
- Never invent a feature, a number or a bug count — every claim must trace to a commit, the CHANGELOG or a spec. If something's status is unclear (reverted, behind a flag, unfinished), ask rather than announce it.
- Spell it "Quilltap" — quill + tap, never quilt + tap.

### Deliver

Write the draft to `docs/releases/X.Y.0.md`, or edit it there if it already exists. Set `pubDate` and the signature date to the expected release date (ask if unknown), and tell the human it's a draft for their review. Keep `draft: false` in the frontmatter: [tag-for-release](../commands/tag-for-release.md) never changes it, so a `true` left here ships the release marked as a draft. Don't commit it yourself. On `main`, the coordinator commits it once the human has approved it, ahead of the tag. On any other branch (a worktree, a cloud session) the coordinator commits it to that branch with the rest of the checklist work, so it isn't lost; it reaches the release when the branch is merged.

## Report

State whether the file was **DRAFTED** or **REVISED**, that its `version` and file name match the release version, and — for a revision — what was added, changed and removed, section by section. List every claim you were unsure of as a question for the human rather than leaving it in the notes.
