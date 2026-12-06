# Release checklist: Documentation Freshness

A step brief for [/release-checklist](../commands/release-checklist.md). The coordinator's rules on scope, testing and commits apply. Runs in a subagent, after the **startup** step, so that everything the earlier steps changed is already in the tree.

**Goal:** Verify these Markdown/doc files are up to date for the release:

- [README](../../README.md)
- [Changelog](../../docs/CHANGELOG.md)
- [API Documentation](../../docs/developer/API.md)
- [Developer Documentation](../../docs/developer/DEVELOPMENT.md)
- [Claude instructions](../../CLAUDE.md) and the [developer rules](../../docs/developer/rules/README.md) it points at
- [About Page](../../app/about/AboutView.tsx)

The release notes are not part of this step: the **release-notes** step, which runs next, writes or revises them from the finished docs.

## Steps

1. Get the release version and the change surface:
   ```bash
   node -e "console.log(require('./package.json').version)"
   LAST_TAG=$(scripts/last-release-tag.sh)  # rel/X.Y.Z on main-line branches, X.Y.Z on bugfix; never a dev tag
   git log --oneline "${LAST_TAG}"..HEAD
   ```
2. Walk each file:
   - **README** — features list, version badge, anything user-facing that changed. **This is not a CHANGELOG, this is an indicator of how to use the Github repo, how to install and run the software, and how to develop it, with some attempt to market Quilltap as a potential application for people who want to keep secure roleplayed LLM-based characters and do a variety of real and simulated things with them.** Include direct links to JSON schemas (see below).
   - **CHANGELOG** — every notable change recorded. **Plain American English, no steampunk voice** (CLAUDE.md override). Don't duplicate section headers — append under the existing one.
   - **API.md** — matches the actual `/api/v1/` routes. Start from the drift the **api-standard** step listed (the coordinator passes it in).
   - **DEVELOPMENT.md** — dev workflow still accurate. Everything necessary to make changes in this repo and propose them. Links to PRs and Issues in Github.
   - **CLAUDE.md and `docs/developer/rules/`** — CLAUDE.md holds only what applies to every task and stays short. Any new convention or chokepoint introduced this cycle goes in its area's file under [docs/developer/rules/](../../docs/developer/rules/README.md) (and the index there); new house names go in [GLOSSARY.md](../../docs/developer/GLOSSARY.md), with a one-line row in CLAUDE.md's names table.
   - **about/AboutView.tsx** (content; `page.tsx` is a wrapper) — version, credits, feature blurbs. Must be kept up-to-date for version numbers and libraries on which we rely.
   - All schemas that are publicly available and accessible, either from the repository or from inside the application, and when you would use them. This includes a schema for `.qtap` files in general, Pascal's custom tools, and so forth.
3. Also confirm the broader doc set from [update-documentation](../commands/update-documentation.md) is current — user-visible changes need `help/*.md` updates (with `url` frontmatter + matching `help_navigate(...)`), and the docs listed there stay in sync. Consider running `/update-documentation` if a lot changed.
4. Fix anything stale.
5. Run `npm run lint` — it sweeps every tracked file, docs included, for the misspelled project name and for stale generated tables.

## Report

Per file: **CURRENT** or **UPDATED** (with a one-line note). Then a short list for the release-notes step: anything you learned while reading the cycle's changes that the notes must cover or must not claim (a feature reverted, renamed, or unfinished).
