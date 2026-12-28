# Quilltap Roadmap

Where Quilltap is going. This page lists work that has not shipped yet, in three horizons:

- **Now**: under way in the current development cycle.
- **Next**: designed or filed, and picked up when Now clears.
- **Later**: long-term goals. These are intended, not speculative; they have no target version or date.

Nothing here carries a date. An item moves up a horizon when work on it starts, and leaves the page when it ships. What has shipped is in the [changelog](../../CHANGELOG.md) and [FEATURES.md](../../FEATURES.md).

New planned work is filed as a GitHub issue with the Enhancement form. A design too long for an issue is written as a spec in this folder, and its issue links to it. See [Filing enhancements](../rules/workflow.md#filing-enhancements).

## Now

- **Quilltap 5.0: a Vite-built Node server and an Angular front end.** The API, start-up and WebSockets have moved from Next.js to a plain Node server built by Vite, and an Angular app with the same screens, wording and theme hooks has replaced the React one, which is deleted. Nothing a user sees is meant to change. What is left is the final package, the documents and the release. Designed in six files, starting at [v5-0.md](v5-0.md).
- **The 5.1 backend refactor.** A second, deeper pass over the API and repository layers and the rest of the backend, to change what the bugs found since 5.0.0 have in common: reads that hide a failure, saves that write more than they changed, work with no transaction, and rules kept by callers. Designed in nineteen files, starting at [refactor-5-1.md](refactor-5-1.md); 463 phases in one [runbook](refactor-5-1-runbook.md), none started.

## Next

- **Quilltap on phones and tablets** ([#710](https://github.com/foundry-9/quilltap-server/issues/710)). Follows 5.0, and is built in the Angular app; the specs were written against the React app that 5.0 replaced and are re-read first. A phone shell for chatting and reading (one bar, a drawer, a tab switcher), every surface usable by touch on a tablet, and installing to the home screen. Designed in five files, starting at [mobile-web-ui.md](mobile-web-ui.md); twenty-seven phases, none started.

## Later

Long-term goals, grouped by area. The order within a group is not a ranking. None of these has a design yet unless one is linked.

### Tabletop play: the next major effort

The largest goal on this page: Quilltap as a rule-based engine for tabletop roleplaying games, with AI characters as the other players at the table.

- **Rules that run the table.** Today a game's rules advise; the Salon decides who speaks next and a character may do anything on a turn. The goal is for the rules of the game to decide which players may take a turn and what each may do on it. Pascal's dice, custom tools, state and Inventory are most of the work toward this so far. Putting rules in charge of the turn is a large change to the Salon's turn code.
- **Maps.** A way to map large areas and dungeons, connected to the rules engine so that where the players are is part of the state of the game. The first step, one coordinate system for places at every scale, is designed: [places-and-coordinates.md](places-and-coordinates.md).
- **Document the game and state system.** Write up the current form of Pascal's game and state system, which the rules engine builds on.

### The Salon (chat)

- **Character checkpointing.** Keep a copy of a character as they were at a point in time, and go back to it.
- **Visual Novel options.** A presentation of a chat closer to a visual novel than to a transcript.
- **Operator-defined content limits.** The Concierge handles content most providers refuse. This adds limits the operator sets for themselves ("this chat does not discuss politics"), routed the same way.
- **Diagrams, iteration 2.** Today diagrams render live in the Salon and nothing is saved. Next: render on the server (Graphviz as WASM in Node; Mermaid through a headless browser or a DOM-free build), save a diagram to the gallery or a store through the existing image and file chokepoints, and offer a corrected source as a suggestion when a diagram fails to parse. Drawing diagrams in Document Mode's reading view, the Scriptorium preview and help topics shipped in 4.20 ([#704](https://github.com/foundry-9/quilltap-server/issues/704)).

### Providers and tools (The Foundry, Prospero)

- **Tool management.** A settings interface to turn individual tools on or off, for the instance and per connection profile.
- **Google embeddings.** Google as an embedding provider.
- **Prompt guidelines for image generators.** Every image provider that publishes prompt guidance has it applied when a prompt is crafted for it.
- **MCP over SSE.** Better general support for SSE-based MCP servers.
- **Python scripts.** Python as a language for custom tools.
- **A simpler plugin architecture for API plugins.** Connection profiles, images and embeddings were simplified in 4.17; plugins that add API routes have not been.

### Themes (Calliope)

- **Layout variants.** Themes that change the layout, not only the appearance.

### Setup and reach (Virgil)

- **A setup wizard that works on small models.** The wizard should work well enough with simple, low-cost or local models such as Mistral or Qwen.
- **A website with help and videos.** The application's web page as the home for hosted help and video walkthroughs.
- **A bridge between two instances** ([#781](https://github.com/foundry-9/quilltap-server/issues/781)). Characters from one running instance visit a chat in another: the host owns the chat and the Salon, the visitors keep their identity, memories and model at home and leave no footprint in the host, and the two instances authenticate to each other. On the scale of a release of its own. An opening spec with the open questions: [instance-bridge.md](instance-bridge.md).

## Finished specs

Finished specs move to [complete/](complete/). How to read a spec that was closed before 4.14.0 is in the [developer docs index](../README.md#plans-and-decisions).
