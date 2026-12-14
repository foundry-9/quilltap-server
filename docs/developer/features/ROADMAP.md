# Quilltap Roadmap

Where Quilltap is going. This page lists work that has not shipped yet, in three horizons:

- **Now**: under way in the current development cycle.
- **Next**: designed or filed, and picked up when Now clears.
- **Later**: long-term goals. These are intended, not speculative; they have no target version or date.

Nothing here carries a date. An item moves up a horizon when work on it starts, and leaves the page when it ships. What has shipped is in the [changelog](../../CHANGELOG.md) and [FEATURES.md](../../FEATURES.md).

New planned work is filed as a GitHub issue with the Enhancement form. A design too long for an issue is written as a spec in this folder, and its issue links to it. See [Filing enhancements](../rules/workflow.md#filing-enhancements).

## Now

| Item | What is left | Design |
|---|---|---|
| **Running history and scene closing** | Implemented in 4.19-dev. It has to run on a live instance before it is called done; the spec then moves to `complete/`. | [scene-closing-and-history.md](scene-closing-and-history.md) |
| **Chat as a character, or an autonomous room, from New Chat** | Implemented in 4.19-dev. It needs the hand pass on a scratch instance listed in the spec; the spec then moves to `complete/` and #671 closes. | [new-chat-chat-as-or-autonomous.md](new-chat-chat-as-or-autonomous.md) · [#671](https://github.com/foundry-9/quilltap-server/issues/671) |

## Next

| Item | What it is | Design |
|---|---|---|
| **Hide the composer in an autonomous room** | A room that runs itself should not present a message box as though it were waiting for the operator. The problem is clear; the design is not. | [#670](https://github.com/foundry-9/quilltap-server/issues/670) |

## Later

Long-term goals, grouped by area. The order within a group is not a ranking. None of these has a design yet unless one is linked.

### Tabletop play: the next major effort

The largest goal on this page: Quilltap as a rule-based engine for tabletop roleplaying games, with AI characters as the other players at the table.

- **Rules that run the table.** Today a game's rules advise; the Salon decides who speaks next and a character may do anything on a turn. The goal is for the rules of the game to decide which players may take a turn and what each may do on it. Pascal's dice, custom tools, state and Inventory are most of the work toward this so far. Putting rules in charge of the turn is a large change to the Salon's turn code.
- **Maps.** A way to map large areas and dungeons, connected to the rules engine so that where the players are is part of the state of the game.
- **Document the game and state system.** Write up the current form of Pascal's game and state system, which the rules engine builds on.

### The Salon (chat)

- **Character checkpointing.** Keep a copy of a character as they were at a point in time, and go back to it.
- **Visual Novel options.** A presentation of a chat closer to a visual novel than to a transcript.
- **Operator-defined content limits.** The Concierge handles content most providers refuse. This adds limits the operator sets for themselves ("this chat does not discuss politics"), routed the same way.
- **Diagrams, iteration 2.** Today diagrams render live in the Salon and nothing is saved. Next: render on the server (Graphviz as WASM in Node; Mermaid through a headless browser or a DOM-free build), save a diagram to the gallery or a store through the existing image and file chokepoints, offer a corrected source as a suggestion when a diagram fails to parse, and show diagrams in Document Mode, the Scriptorium preview and help topics.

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

## Finished specs

Finished specs move to [complete/](complete/). How to read a spec that was closed before 4.14.0 is in the [developer docs index](../README.md#plans-and-decisions).
