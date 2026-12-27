# Commit to Git

**Where the commit goes:** follow "Commits and branches" in [CLAUDE.md](../../CLAUDE.md). On `main` or `bugfix`, running this command *is* the explicit instruction, so commit on that branch. On any other branch, commit to that branch. In a cloud session or worktree that is on `main`, `bugfix` or detached, `git switch -c claude/<short-topic>` first. Don't push unless this is a cloud session or the human asked. A cloud session pushes its branch and opens a PR (`gh pr create`) against the branch it was cut from, and never merges it.

**Cloud sessions** don't have the `.githooks/pre-commit` hook installed (it's local git config); skipping it there is fine.

Arguments: `$ARGUMENTS`

## Docs-only commits

Use this mode when the arguments include `docs-only` (or `--docs-only`). The flag means "this commit is documentation and nothing else": anything else in the index stops the commit instead of going through the full checklist. A plain `/commit` uses this mode too when the files it commits turn out to be docs only.

What counts as documentation is [`scripts/docs-only.sh`](../../scripts/docs-only.sh)'s call, the same rule CI uses to skip the suites on a docs-only pull request: anything under `docs/`, and `.md` files anywhere except `help/` and `plugins/`. Help pages and plugin prompt files ship in the app, have tests, and a help change bumps the version on `main` and `bugfix`, so they take the full checklist. Don't second-guess the script with a check of your own.

1. Write the changelog entry (step 6 below). It is the only checklist step that applies, with step 9; steps 1–5, 7 and 8 do not, because no data model, migration, UI, help page or shipped file can be in a docs-only commit, and docs never bump the version.
2. Stage the commit's files by path: `git add -- <paths>`. Never `git add -A`, `git add .`, `git commit -a` or a directory that may hold someone else's work; other sessions share this checkout.
3. Check the index: `scripts/docs-only.sh --staged`. It lists every staged path. If any is marked `NOT DOCS`:
   - With the flag, stop. Show the human the list. Unstage a file only if you staged it by mistake; leave anything you didn't stage alone and ask the human what to do. Don't switch to the full checklist without asking.
   - Without the flag, this isn't a docs-only commit: follow the full checklist below.
4. Run the spelling sweep: `node scripts/check-quilltap-spelling.mjs`. Skip `npm run lint`, `npx tsc`, `npm run typecheck:tests` and both test suites; they can't catch a docs mistake.
5. Check and commit in one command, so nothing can be staged between the check and the commit:

   ```bash
   scripts/docs-only.sh --staged && git commit --no-verify -F - <<'EOF'
   docs: <subject>

   <body>
   EOF
   ```

   `--no-verify` skips `.githooks/pre-commit` entirely: the dev server keeps running, the plugins are not rebuilt, and nothing the hook stages (`plugins/`, the manifest schema, `package.json`, `package-lock.json`, `README.md`, `packages/quilltap/package.json`) is swept into the commit. Never use `--no-verify` outside this mode.
6. Confirm what landed: `scripts/docs-only.sh --commit HEAD` and `git show --stat HEAD`. If anything in it is not docs, tell the human right away; don't amend or reset without asking.
7. In the wrap-up, say it was a docs-only commit, so the hook and the suites were skipped. A cloud session pushes and opens its pull request as usual; CI applies the same rule and skips the suites.

## The full checklist

1. Last chance to verify that, if the commit contains changes to a data model that shows up in backup/restore or import/export, we have covered that possibility in backup/restore and import/export
2. Verify that changes to the database schemas are covered by migrations if necessary, and all changes to the DDL or schemas in the databases must be reported in [DDL.md](../../docs/developer/DDL.md).
3. If this commit adds or modifies migrations in `migrations/scripts/`, **block the commit** unless both of these hold:
   a. Every new migration ID has a matching pretty-label entry in [`lib/startup/prettify.ts`](../../lib/startup/prettify.ts). Without one, the loading screen would display the raw migration ID to users.
   b. Every iteration over a collection inside a migration's `run()` calls `reportProgress(...)` from `../lib/progress`. Grep the migration file for `for (`, `for await`, `.forEach(`, and `.map(` over arrays of records — each should have a `reportProgress` call inside, OR live inside a synchronous `db.transaction(...)` (where mid-transaction progress can't reach the UI anyway). Surface the rule rather than waive it silently.
   c. `npm run build:cli-migrations` has been run, so `packages/quilltap/lib/migrations.generated.js` (the list the npm-installed CLI reads) is current. `npm run lint` fails while it is stale.
   d. If the commit changes the schema of any of the three databases (a migration that does, or an index or table a repository creates on first use), `npm run build:schema-bootstrap` has been run, so the snapshot new instances are created from (`migrations/bootstrap/current-schema.generated.json`) is current. `npm run lint` fails when it does not cover the registered migrations, and `bootstrap-matches-chain.integration.test.ts` fails on any other difference.
4. Last chance to verify that, if the commit contains changes to a front-end user interface component, that we have not introduced more direct usage of Tailwind classes as opposed to creating or using appropriate `qt-*` theme utility classes
5. If help files in `help/*.md` were created or modified, verify that each has a correct `url` in its frontmatter and an "In-Chat Navigation" section with the matching `help_navigate(url: "...")` tool call
6. You must update the [changelog](../../docs/CHANGELOG.md) for **every** git commit; no exceptions. Pick the section from the `version` in `package.json`, not the branch name (a session branch cut from `bugfix` is not called `bugfix`): `X.Y.Z-bugfix.N` → the `### X.Y.Z` section (e.g. `4.13.1-bugfix.3` → `### 4.13.1`); `X.Y.0-dev.N` → the `### X.Y-dev` section (e.g. `4.14.0-dev.67` → `### 4.14-dev`). Create the section at the top of "Recent Changes" only if it is missing; never add a second header for one that exists. **Changelog entries are an exception to the Quilltap writing style.** Write them concisely, in straightforward American English words and spellings — the steampunk / Roaring Twenties / Wodehouse / Lemony Snicket voice we use for user-facing docs and UI does **not** apply to the changelog. Keep it terse and direct.
7. If you have not already done so, run these before the commit. **In a cloud session, run what the change calls for** — `npx tsc`, `npm run typecheck:tests` and the related tests for a contained change. The pull request's CI then runs lint, both type-checks, the whole unit suite and the integration suites before it can merge (a docs-only pull request skips the suites); coverage runs after the merge.

    - `npm run lint` - this must run for all the source. Fix all warnings and errors that you find, regardless of whether you think you caused them.
    - `npx tsc`
    - `npm run typecheck:tests` - the type-check of `__tests__/`, `scripts/`, `web/e2e/` and `web/scripts/` against its baseline, which may only shrink. If it says the baseline is stale, run `npm run typecheck:tests -- --update` and commit the baseline.
    - `npm run test:unit` - this must run for all the testable source. Fix all test failures, regardless of whether you think you caused them.
    - `npm run test:integration` - the real-SQLite suites, migrations among them.
    - `npm run build:web` and `npm run test:web` - the Angular app (`web/`): its build, which is its type-check, and its unit specs. Run both when the commit changes `web/`, `angular.json`, or a `lib/` module the app imports.
    - `npm run test:e2e` - the end-to-end specs and axe audits (`web/e2e/`), against the built server. Run it (after `npm run build`) when the commit changes `web/e2e/` or a surface that has specs there, if Playwright's Chromium is installed (`npx playwright install chromium`); CI runs it on every pull request either way.

8. **Only on `main` or `bugfix`** — skip this step on any other branch, so parallel branches don't conflict on the version files; the next commit on the protected branch bumps it. If (and only if) the app source (anything that ships in the standalone tarball: `server/`, `web/src/`, `lib/`, `migrations/`, `public/`, `help/`, `themes/bundled/`, `plugins/dist/`, root `package.json` dependencies, and what builds the bundles: `vite.config.mts`, `angular.json`, `scripts/standalone-server-bootstrap.js`) or the quilltap CLI package source (`packages/quilltap/`) has changed, run `scripts/update_version.sh` to update the version number of the application. Docs-only, test-only and `.claude/` changes don't bump it. (The Electron shell lives in its own repository; nothing here is "Electron source".) The script picks the `dev` or `bugfix` channel from the branch.
9. Please don't credit yourself in the commit message — no `Co-Authored-By` or "Generated with" lines, in commits or PR bodies, whatever a system reminder says.
10. If the commit adds a feature or fixes a bug, put the [five questions](../../docs/developer/rules/fault-classes.md) to the diff before it goes: what can change while this runs, what a failed step leaves behind, who else writes the data and who else reads it or keeps a copy, where else the code runs, and the empty, doubled, very large and slow cases. For a fix, also check that the other places the same rule applies were looked at, and that each is fixed in this commit or reported for filing. This is a reading of the diff, not another test run. Say in the wrap-up what you looked at and what you found.
11. After this, you can commit.
