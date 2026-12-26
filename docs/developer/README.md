# Quilltap developer documentation

Quilltap is a self-hosted AI workspace for writers, worldbuilders and roleplayers: characters with real personalities and memory, projects with persistent files, and any LLM provider. This is the documentation for people who work **on** Quilltap or **build for** it, rather than people who use it.

It explains how the system is put together, which rules the code follows and why, and how to extend it with plugins, themes, scripts and the command line. It is written for human contributors and for the AI coding agents that work in this repository, and both are held to the same rules.

## Where to look instead

| If you want… | Read |
|---|---|
| The story behind Quilltap: who makes it and why, its history and the reasoning behind it in the Folio's dispatches, how it keeps your data yours, a tour of each feature, getting started with a provider, the published release notes, and how to take part | [quilltap.ai](https://quilltap.ai/) |
| To use Quilltap | The in-app help, whose source is [`help/`](../../help/) |
| What Quilltap can do | [README](../../README.md) and [FEATURES.md](../FEATURES.md) |
| To install or run it | [DEPLOYMENT.md](../DEPLOYMENT.md) and [BACKUP-RESTORE.md](../BACKUP-RESTORE.md) |
| What changed, and when | [CHANGELOG.md](../CHANGELOG.md) |
| To report a bug or propose a feature | [GitHub issues](https://github.com/foundry-9/quilltap-server/issues), with the Bug or Enhancement form |

## Start here

- **Contributing code:** read [DEVELOPMENT.md](DEVELOPMENT.md) for the repository layout, setup and day-to-day commands, then [CLAUDE.md](../../CLAUDE.md) for the rules that apply to every change, then the [rules](rules/README.md) for the area you are about to touch.
- **Writing a plugin:** start with the [plugin manifest](PLUGIN_MANIFEST.md), then the guide for your kind of plugin (below).
- **Writing a theme:** start with [THEME_DEVELOPMENT.md](THEME_DEVELOPMENT.md).
- **Calling Quilltap from a script or agent:** the [HTTP API](API.md), or the `quilltap` command line ([command reference](../../packages/quilltap/README.md), [developer notes](CLI.md)).
- **Lost in the vocabulary:** features go by house names (the Salon, Aurora, the Scriptorium, the Concierge and so on). The [glossary](GLOSSARY.md) says what each one is and where it lives.

## How the code is organized

Quilltap is built on **chokepoints**: for most decisions (deleting a memory, building a prompt, fetching a URL, joining a file path, opening a modal) there is exactly one function allowed to make it, and usually a test that fails when a second one appears. The [rules](rules/README.md) are a map of those doors, one file per area. Read the file for an area before you change code in it. [fault-classes.md](rules/fault-classes.md) holds the questions that tell you which doors a change has to go through.

## The guides

### Contributing

- [DEVELOPMENT.md](DEVELOPMENT.md): repository structure, prerequisites, running the app, linting, logging, data storage and the wiki mirror.
- [TESTING_GUIDE.md](TESTING_GUIDE.md): test conventions, mocks and infrastructure.
- [rules/](rules/README.md): the chokepoints and conventions for each area of the code.
- [rules/fault-classes.md](rules/fault-classes.md): the questions to ask of every change, how to fix a bug as a class and not as one report, and when a door is finished.
- [GLOSSARY.md](GLOSSARY.md): house names, routes and code locations.
- [DOCKER_TEST_PLAN.md](DOCKER_TEST_PLAN.md): a repeatable test of the production Docker image.

### Architecture

- [PROMPT_ARCHITECTURE.md](PROMPT_ARCHITECTURE.md): how a character, a chat and a moment become the messages a provider receives.
- [SYSTEM_FLOWCHARTS.md](SYSTEM_FLOWCHARTS.md): diagrams of prompt building, memory extraction, the Salon turn and other core flows.
- [BACKGROUND_JOBS_CHILD.md](BACKGROUND_JOBS_CHILD.md): the forked child process that runs background jobs, and its IPC and write batching.
- [DATABASE_ABSTRACTION.md](DATABASE_ABSTRACTION.md): the SQLite data layer.
- [DATABASE_ENCRYPTION.md](DATABASE_ENCRYPTION.md): encryption at rest.
- [FILE_SYSTEM_IMPLEMENTATION.md](FILE_SYSTEM_IMPLEMENTATION.md): where a stored file's bytes live and which module may touch them.
- [IMAGE_GENERATION.md](IMAGE_GENERATION.md): the image generation subsystem.

### Plugins

- [PLUGIN_MANIFEST.md](PLUGIN_MANIFEST.md): every field of `manifest.json`.
- [PLUGIN_INITIALIZATION.md](PLUGIN_INITIALIZATION.md): how Quilltap finds, checks, loads and unloads plugins.
- [PROVIDER_PLUGIN_DEVELOPMENT.md](PROVIDER_PLUGIN_DEVELOPMENT.md): chat, image, embedding and moderation providers.
- [TOOL_PLUGIN_DEVELOPMENT.md](TOOL_PLUGIN_DEVELOPMENT.md): tools a model can call during a chat.
- [SEARCH_PLUGIN_DEVELOPMENT.md](SEARCH_PLUGIN_DEVELOPMENT.md): backends for the `search_web` tool.
- [SYSTEM_PROMPT_PLUGIN_DEVELOPMENT.md](SYSTEM_PROMPT_PLUGIN_DEVELOPMENT.md): ready-made system prompt templates.
- [CUSTOM_TOOL_SPEC.json](CUSTOM_TOOL_SPEC.json) and [CUSTOM_TOOL_SPEC_DICE.json](CUSTOM_TOOL_SPEC_DICE.json): reference specimens of the custom-tool format, which needs no plugin at all.

### Themes

- [THEME_DEVELOPMENT.md](THEME_DEVELOPMENT.md): how to build a `.qtap-theme` bundle.
- [THEME_TOKENS.md](THEME_TOKENS.md): every token a theme may set (generated).
- [THEME_HOOKS.md](THEME_HOOKS.md): every class and attribute a theme's CSS may target (generated).
- [ICON_INVENTORY.md](ICON_INVENTORY.md): the canonical icon names that themes override.

### Reference

- [API.md](API.md): the HTTP API. Its endpoint tables are generated from the API registry.
- [CLI.md](CLI.md): developer notes on the `quilltap` command line.
- [DDL.md](DDL.md): the schema of every database table.
- [DEAD_CODE_REPORT.md](DEAD_CODE_REPORT.md): the latest unused-code sweep.
- [BUG_ORIGINS_5_0.md](BUG_ORIGINS_5_0.md): where each bug fixed or filed since 5.0.0 came from, how old it was, what kind of fault it was and why it was not caught sooner.

## Plans and decisions

- [features/](features/ROADMAP.md): the roadmap and design specs for work too large for an issue. Finished specs move to `features/complete/`, where they stay as the record of why things are the way they are. New planned work starts as an Enhancement issue. The specs closed before 4.14.0 were removed in 4.16-dev; all of them are in the `4.15.0` tag, and code comments and older changelogs still cite some by path. Read one with `git show 4.15.0:docs/developer/features/complete/<name>.md`; list them with `git ls-tree --name-only 4.15.0 docs/developer/features/complete/`.
- [decisions/](decisions/): architecture decision records.

## Keeping these documents true

- **The repository is the source of truth.** Some of these guides, this page among them, and every spec in `features/` are mirrored to the [GitHub wiki](https://github.com/foundry-9/quilltap-server/wiki), but every edit made on the wiki is overwritten by the next sync. Edit the file in `docs/developer/`.
- **Generated files are not edited by hand.** THEME_TOKENS.md, THEME_HOOKS.md and the endpoint reference in API.md each say at the top which command regenerates them, and `npm run lint` fails when one is stale.
- **A change that alters behavior updates its documentation in the same commit**: the guide here, the rules file for its area, the help page a user would read, and the changelog.
