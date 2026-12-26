# Tag for Production Release

This command builds the release commit as a merge of the branch being released, with the content decided by a tree-copy (immune to stale merge bases), and then merges the tagged release back into main — and into the freshly restarted bugfix branch — so history stays connected. The release commit's first parent is the previous release and its second is the tip of `main` or `bugfix`, so every commit on the released branch is an ancestor of the release and, through the merge back, of main. `git log --first-parent release` still shows one commit per release.

After a release is tagged, `git log rel/<version>..main` reflects everything done on main since that release. Range from the `rel/` anchor, **not** the bare `<version>` tag: releases up to 5.0.1 were one-parent squashes that contain none of main's or bugfix's commits, so `git log 4.13.0..main` lists the whole history (about 3,100 commits at 4.13.0, against 71 from `rel/4.13.0`), and a patch release cut from bugfix doesn't contain main's work in progress. A range that crosses a patch release's merge back also lists the bugfix commits it brought in; add `--first-parent` to leave them out. For "since the last release" anywhere, use `scripts/last-release-tag.sh`, which picks the right base on main-line and bugfix branches alike.

**Where this runs:** only in the human's local checkout, on `main` or `bugfix` itself, after they have confirmed the [release checklist](../../docs/developer/DEVELOPMENT.md#checklist-before-release) is walked ([/release-checklist](release-checklist.md)). Before anything else, read the ledger that walk left at `.claude/release-checklist/ledgers/<release version>.md` and tell the human what it says: any step that is `pending`, `waiting`, `failed` or `skipped`, and anything under "Open after this walk". If there is no ledger for this version, say so. Either way the decision to go on is the human's — ask, and carry on only on their yes. Never in a cloud session, a worktree, or on any other branch — it rewrites `release`, `main` and `bugfix`, signs a tag with the human's key and pushes all three. If you are anywhere else, stop and say so.

**Important:** Do not use sed commands with regexp group backreferences (like `\1`) in Bash tool calls — they get mangled. The version fields (root `package.json`, `packages/quilltap/package.json` and the README badge) are written only by `scripts/update_version.sh --set <version>`, which stamps all three at once; never edit them by hand. Use the Edit tool for everything else (the changelog, release notes). The instructions below describe *what* to change in each file, with examples.

## Release notes

Every tagged release **must** have a release notes file at `docs/releases/<version>.md`.

### Bugfix releases (patch version bump from `bugfix` branch)

Write release notes yourself in the standard Quilltap prose style ("steampunk + roaring 20s + Great Gatsby + Wodehouse + Lemony Snicket"). Bugfix release notes should be brief — a paragraph or two describing what was fixed and why. Use this frontmatter format:

```markdown
---
title: "Version X.Y.Z released"
version: "X.Y.Z"
pubDate: YYYY-MM-DD
description: "Brief one-line description of the fix"
draft: false
---

# Quilltap X.Y.Z Release Notes

[Prose description of the fix in the standard Quilltap style]
```

Then include the standard installation section (copy from the most recent release notes file).

### Major or minor releases (from `main` branch)

Ask the developer: "Would you like to write the release notes yourself, or shall I draft them in the Quilltap style?" If they want you to write them, review all commits since the previous minor release (`git log rel/X.(Y-1).0..HEAD`) and write substantial release notes in the standard prose style using the procedure in the [release-notes brief](../release-checklist/release-notes.md#minor-or-major-release) (normally already drafted while walking the checklist). Include the standard installation section.

## If current branch is `main`

This is how we tag a commit in main for release.

### Step 0: Check for unreleased bugfix work

```bash
git log --oneline --no-merges main..bugfix
```

The only commit this should list is `bugfix: started X.Y.Z bug branch`. Anything else is work on `bugfix` that main doesn't have. Step 9 replaces bugfix's files with the release's, so that work would be dropped, and the next release cut from bugfix would record it in main's history as merged.

If there is any, stop and show the human the list. With their yes, merge it into main (`git checkout main && git merge --no-ff bugfix`), resolving conflicts by the rules in the bugfix flow's [Step 5](#step-5-merge-the-release-back-into-main-1). That changes the code being released, so the checklist's `verify` step has to pass again before the release goes on.

### Step 1: Set up the release branch

```bash
git checkout release
# Record main as the release commit's second parent without applying anything yet...
git merge --no-ff --no-commit -s ours main
# ...then tree-copy: make release's working tree identical to main's
git rm -rf .
git checkout main -- .
git add -A
```

The merge stays open until Step 4's `git commit` concludes it. Don't run `git merge --abort`, `git reset` or `git stash` in between: the commit would lose its second parent. The tree-copy, not the merge strategy, decides the content.

Now determine the release version. The version in `package.json` will look like `X.Y.0-dev.N`. The release version is `X.Y.0` (strip the `-dev.N` suffix); for example, `4.1.0-dev.3` gives `4.1.0`. Note it — you'll need it for all remaining steps. Call it NEWRELEASE.

Stamp it into all three version fields (the badge turns green), then refresh the lockfile:

```bash
scripts/update_version.sh --set NEWRELEASE && npm install
```

(Replace NEWRELEASE with the actual version, e.g., `4.1.0`.)

### Step 2: Fix changelog for release branch

`docs/CHANGELOG.md` holds only the current release line and anything newer. Older sections live in `docs/changes/`, one file per minor version, each holding that minor's releases newest first (`CHANGELOG_V4.14.md` has `### 4.14.1`, then `### 4.14.0`). A minor release is when the previous line moves out:

1. Rename the `x.y-dev` heading to `x.y.0`.
2. Move every `###` section below it out of `docs/CHANGELOG.md` and into `docs/changes/CHANGELOG_VX.Y.md` for that section's own minor version, so a `### 4.0.2` section goes to `CHANGELOG_V4.0.md`. Move the text exactly as it is. If the file doesn't exist yet, start it with this header:

   ```markdown
   # Quilltap Changelog vX.Y

   ## Historical Changes

   ```

   If it does exist, insert the moved sections under `## Historical Changes` in version order, newest first.
3. A bugfix-line heading that was never tagged (`git tag -l X.Y.Z` prints nothing) holds fixes merged from `bugfix` into main that ship in this release instead. Move it with its own minor version like the rest, and add one line under its heading: `Never released on its own; these fixes shipped in NEWRELEASE.`

Afterwards `docs/CHANGELOG.md` has a single version heading, the release:

```markdown
# Quilltap Changelog

## Recent Changes

### 4.1.0

#### Description of a change

- What changed and why
```

### Step 3: Write release notes

Create `docs/releases/NEWRELEASE.md` following the release notes instructions above. This file must be committed as part of the release commit.

### Step 4: Commit and tag the release

```bash
git add package.json packages/quilltap/package.json package-lock.json README.md docs/CHANGELOG.md docs/changes/ docs/releases/NEWRELEASE.md
git commit --no-verify -m "release: NEWRELEASE"
git merge-base --is-ancestor main HEAD && git tag -s -m "NEWRELEASE" NEWRELEASE
```

(Replace NEWRELEASE with the actual version string, e.g., `4.1.0`)

If no tag was made because the ancestry check failed, the commit lost its second parent. Stop and redo it from Step 1 (nothing has been pushed yet); don't tag it.

### Step 5: Merge the release back into main

```bash
git checkout main
git merge --no-ff release -m "merge: NEWRELEASE back into main"
git tag "rel/NEWRELEASE"
```

(Replace NEWRELEASE with the actual version, e.g., `4.1.0`.)

This brings the release commit and tag into main's history. (For "since this release" ranges use the `rel/` anchor below — see the top of this file.) Main's tip is an ancestor of the release commit, so this merge cannot conflict. If it does, main moved after Step 1 or the release commit lost its second parent: stop and find out which. The next step bumps version files anyway, so the merge's version-file state on main is transient.

**The `rel/NEWRELEASE` anchor tag** is a lightweight tag placed on the merge-back commit, which lives on main's first-parent line. The official `NEWRELEASE` version tag lives on the release branch, which main reaches only through a merge's *second* parent, so a first-parent `git describe` never sees it. The `rel/*` anchor fixes this: `git describe --tags --first-parent --match 'rel/*'` yields a real "commits on main since the release" distance, which the shell prompt uses. Keep the `rel/` prefix and namespace exactly — the prompt strips it for display and filters on it.

### Step 6: Start the new dev branch on main

Calculate the next minor version: increment the middle number and reset patch to 0. For example, `4.1.0` becomes `4.2.0`.

```bash
git checkout main
```

Call the new minor version (e.g., `4.2.0`) NEWDEVVERSION and stamp its first dev build into all three version fields (the badge turns yellow):

```bash
scripts/update_version.sh --set NEWDEVVERSION-dev.0 && npm install && npm run build:plugins
```

(Replace NEWDEVVERSION with the actual version, e.g., `scripts/update_version.sh --set 4.2.0-dev.0`.)

**The plugin rebuild is part of the stamp.** The build writes the host's version, without its prerelease suffix, into every bundled plugin's `manifest.json` (and into any bundle that inlines its manifest). The release stamp leaves that unchanged (`4.1.0-dev.N` and `4.1.0` both give `4.1.0`), but starting a new line changes it (`4.2.0-dev.0` gives `4.2.0`), so the bundles must be rebuilt and committed with the version. Skip it and `npm run lint` and the plugin version tests fail in CI on this commit and every one after it, until something rebuilds the bundles.

### Step 7: Fix changelog for main branch

Add a new dev heading above the release heading:

```markdown
### 4.2-dev

(empty — new development starts here)

### 4.1.0

- (entries from the release)
```

The older sections already moved to `docs/changes/` in the release commit (Step 2), and the merge in Step 5 brought that into main.

### Step 8: Commit main

```bash
git add package.json packages/quilltap/package.json package-lock.json README.md docs/CHANGELOG.md plugins/dist
git commit --no-verify -m "dev: started NEWDEVVERSION development"
```

(Replace NEWDEVVERSION with the actual version, e.g., `4.2.0`.) Do not tag this commit: a bare `X.Y.0-dev` tag has no build number, so its release workflow always fails. The first dev tag is the `X.Y.0-dev.N` one cut by the ordinary dev flow.

### Step 9: Set up the new bugfix branch

The bugfix branch version should be one patch ahead of the release. For example, if the release was `4.1.0`, the bugfix branch starts at `4.1.1-bugfix.0`.

```bash
git checkout bugfix
# Merge release in so bugfix's history includes the release commit and tag.
# -s ours records release as a parent without applying anything yet...
git merge --no-ff --no-commit -s ours release
# ...then tree-copy makes the merge's tree identical to release's.
git rm -rf .
git checkout release -- .
git add -A
git commit --no-verify -m "merge: NEWRELEASE into bugfix"
```

(Replace NEWRELEASE with the actual version, e.g., `4.1.0`.)

This is the bugfix counterpart of Step 5's merge-back: afterwards `git merge-base --is-ancestor NEWRELEASE bugfix` holds, and this merge commit is where the release entered bugfix's first-parent line — `scripts/last-release-tag.sh` finds it and uses it as the "since the release" base on bugfix (the `rel/` anchors live on main and aren't on bugfix's first-parent line). The merge resolves to release's tree exactly (the tree-copy, not the merge strategy, decides the content), so a stale merge base can never leak old bugfix code into the new branch. Never resolve this merge any other way.

Stamp the next patch with the bugfix suffix into all three version fields (the badge turns yellow again), rebuild the plugin bundles so they carry the new patch version (see the `main`-branch flow's Step 6), then commit:

```bash
scripts/update_version.sh --set X.Y.(Z+1)-bugfix.0 && npm install && npm run build:plugins
git add package.json packages/quilltap/package.json package-lock.json README.md plugins/dist
git commit --no-verify -m "bugfix: started NEWRELEASE bug branch"
```

(For a `4.1.0` release that is `scripts/update_version.sh --set 4.1.1-bugfix.0`. The commit message uses the *release* version, e.g., "bugfix: started 4.1.0 bug branch".)

### Step 10: Push everything

```bash
git push
git checkout main
git push
git checkout release
git push
git push --tags
```

### Step 11: Copy the release notes out

```bash
scripts/copy-release-notes.sh NEWRELEASE
```

(Replace NEWRELEASE with the actual version, e.g., `4.1.0`.)

This copies `docs/releases/NEWRELEASE.md` to each place that keeps its own copy. With no configuration that is the website checkout beside this one (`../quilltap-website/src/content/releases/`); the human's `.env.local` can list others, and rename the file on the way, in `RELEASE_NOTES_DESTINATIONS` (see `.env.example`). A destination whose folder isn't there is reported as `skipped` and is not an error: the script checks before copying, so a machine without the website checkout just has nowhere to put that copy.

Tell the human what was copied and what was skipped. The script only writes the files: don't commit or push in the website checkout, or anywhere else it copied to, unless the human asks.

---

## If current branch is `bugfix`

### Step 1: Merge bugfix changes into release

```bash
git checkout release
# Record bugfix as the release commit's second parent without applying anything yet...
git merge --no-ff --no-commit -s ours bugfix
# ...then tree-copy: make release's working tree identical to bugfix's
git rm -rf .
git checkout bugfix -- .
git add -A
```

The merge stays open until Step 4's `git commit` concludes it. Don't run `git merge --abort`, `git reset` or `git stash` in between: the commit would lose its second parent. The tree-copy, not the merge strategy, decides the content.

Now determine the release version. The version in `package.json` will look like `X.Y.Z-bugfix.N`. The release version is `X.Y.Z` (strip the `-bugfix.N` suffix); for example, `4.0.2-bugfix.0` gives `4.0.2`. Note it — you'll need it for all remaining steps. Call it NEWRELEASE.

Stamp it into all three version fields (the badge turns green), then refresh the lockfile:

```bash
scripts/update_version.sh --set NEWRELEASE && npm install
```

(Replace NEWRELEASE with the actual version, e.g., `4.0.2`.)

### Step 2: Fix changelog for release branch

Ensure the changelog has changes listed under the release version heading (e.g., `### 4.0.2`). This should already be correct from the bugfix branch.

Nothing moves to `docs/changes/` for a patch release. `docs/CHANGELOG.md` keeps the whole current line (`4.0.0`, `4.0.1`, `4.0.2`, …) until the next minor release moves it out (the `main` flow's Step 2).

### Step 3: Write release notes

Create `docs/releases/NEWRELEASE.md` following the release notes instructions above (bugfix style — brief prose about what was fixed). This file must be committed as part of the release commit.

### Step 4: Commit and tag the release

```bash
git add package.json packages/quilltap/package.json package-lock.json README.md docs/CHANGELOG.md docs/releases/NEWRELEASE.md
git commit --no-verify -m "release: NEWRELEASE"
git merge-base --is-ancestor bugfix HEAD && git tag -s -m "NEWRELEASE" NEWRELEASE
```

(Replace NEWRELEASE with the actual version, e.g., `4.0.2`)

If `git tag -s` fails due to signing issues, fall back to `git tag -a -m "NEWRELEASE" NEWRELEASE`.

If no tag was made because the ancestry check failed, the commit lost its second parent. Stop and redo it from Step 1 (nothing has been pushed yet); don't tag it.

### Step 5: Merge the release back into main

```bash
git checkout main
git merge --no-ff release -m "merge: NEWRELEASE back into main"
```

(Replace NEWRELEASE with the actual version, e.g., `4.0.2`.)

This brings the release commit and tag, and bugfix's own commits, into main's history; the `rel/` anchor placed below is the base for "since this release" ranges. Expect conflicts here — main has been moving forward on its dev branch while the bugfix was prepared. Resolve them as follows:

- **package.json, packages/quilltap/package.json, package-lock.json, README.md**: keep main's version (the in-progress dev version, e.g. `4.1.0-dev.N`). Do not downgrade main to the bugfix release version.
- **docs/CHANGELOG.md**: keep both sets of entries — main's dev-cycle section first, then this bugfix release's section, then the rest of the current line (e.g. `### 4.1-dev`, `### 4.0.2`, `### 4.0.1`, `### 4.0.0`). Nothing in `docs/changes/` conflicts: only a minor release from `main` moves sections there.
- **plugins/dist/**: don't resolve by hand. Both sides restamped the bundles (the release with its patch version, main with its dev line's), so the manifests conflict. Resolve every other conflict first, run `npm run build:plugins` (it stamps main's version and picks up any plugin source the bugfix changed), and `git add plugins/dist`.
- **Code conflicts**: resolve case-by-case. The bugfix change is usually the intended fix; if the dev branch already supersedes it, prefer the dev version.

Commit the merge resolution before moving on. Then place the anchor tag on the merge-back commit (now at `main`'s HEAD):

```bash
git tag "rel/NEWRELEASE"
```

(Replace NEWRELEASE with the actual version, e.g., `4.0.2`.) See the explanation of the `rel/*` anchor tag in the `main`-branch flow's Step 5 — it gives the shell prompt a meaningful "commits since release" distance that the official version tag (on the release branch) cannot.

### Step 6: Restart bugfix from the new release

The bugfix branch version should be one patch ahead of the release. For example, if the release was `4.0.2`, the bugfix branch starts at `4.0.3-bugfix.0`.

```bash
git checkout bugfix
# Merge release in so bugfix's history includes the release commit and tag.
# -s ours records release as a parent without applying anything yet...
git merge --no-ff --no-commit -s ours release
# ...then tree-copy makes the merge's tree identical to release's.
git rm -rf .
git checkout release -- .
git add -A
git commit --no-verify -m "merge: NEWRELEASE into bugfix"
```

(Replace NEWRELEASE with the actual version, e.g., `4.0.2`.) See the `main`-branch flow's Step 9 for why the merge is resolved by tree-copy.

Stamp the next patch with the bugfix suffix into all three version fields (the badge turns yellow again), rebuild the plugin bundles so they carry the new patch version (see the `main`-branch flow's Step 6), then commit:

```bash
scripts/update_version.sh --set X.Y.(Z+1)-bugfix.0 && npm install && npm run build:plugins
git add package.json packages/quilltap/package.json package-lock.json README.md plugins/dist
git commit --no-verify -m "bugfix: started NEWRELEASE bug branch"
```

(For a `4.0.2` release that is `scripts/update_version.sh --set 4.0.3-bugfix.0`. The commit message uses the *release* version, not the bugfix version — e.g., "bugfix: started 4.0.2 bug branch".)

### Step 7: Push everything

```bash
git push
git checkout main
git push
git checkout release
git push
git push --tags
```

### Step 8: Check that the fixed issues closed

GitHub closes an issue when a commit saying `Fixes #N` reaches the default branch. Bugfix's commits reach `main` all at once, with Step 7's push of the merge back, so that push should close every issue they name. Give GitHub a minute or two, then list the ones still open:

```bash
comm -12 \
  <(git log --format=%B "rel/NEWRELEASE^1..NEWRELEASE" | grep -oiE '(close[sd]?|fix(e[sd])?|resolve[sd]?):? +#[0-9]+' | grep -oE '[0-9]+$' | sort -u) \
  <(gh issue list --state open --limit 1000 --json number --jq '.[].number' | sort -u)
```

(Replace NEWRELEASE with the actual version, e.g., `4.0.2`.) The range is what the merge back brought into main: from main just before it to the release commit.

No output means they all closed. Otherwise show the human the list, and with their yes close each one with `gh issue close N --reason completed --comment "Fixed in NEWRELEASE."`. Leave open any issue they say was reopened or only partly fixed.

### Step 9: Copy the release notes out

```bash
scripts/copy-release-notes.sh NEWRELEASE
```

(Replace NEWRELEASE with the actual version, e.g., `4.0.2`.)

This copies `docs/releases/NEWRELEASE.md` to each place that keeps its own copy. With no configuration that is the website checkout beside this one (`../quilltap-website/src/content/releases/`); the human's `.env.local` can list others, and rename the file on the way, in `RELEASE_NOTES_DESTINATIONS` (see `.env.example`). A destination whose folder isn't there is reported as `skipped` and is not an error: the script checks before copying, so a machine without the website checkout just has nowhere to put that copy.

Tell the human what was copied and what was skipped. The script only writes the files: don't commit or push in the website checkout, or anywhere else it copied to, unless the human asks.
