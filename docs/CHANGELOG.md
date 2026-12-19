# Quilltap Changelog

## Recent Changes

### 4.21-dev

#### Features

- Diagram files are documents (#768). A `.svg`, `.mmd`/`.mermaid` or `.dot`/`.gv` file in a document store is a text document: the `doc_*` text tools create, read, edit, grep, copy, move and delete it in both kinds of store, and `doc_open_document` opens and creates it. Diagram files are never chunked or embedded; `doc_grep` reads them. The heading and front matter tools refuse them.
- Document Mode edits a diagram file with its drawing above a source textarea; the Scriptorium's viewer draws it. Both go through the existing diagram renderers, and SVG through `sanitize-svg.ts`.
- A Markdown image whose target is a diagram file at a `qtap://` address or an `http(s)` URL renders as the diagram, in the Salon and in Markdown previews. The source comes from the new `POST /api/v1/documents?action=read-diagram-source`, which reads a `qtap://` target as the operator and fetches a URL through `safeFetch` (1 MB cap).
- The diagram-drawing instruction tells `canDrawDiagrams` characters about diagram files.
- A Markdown document can show a diagram file from its own store by a relative path (#769): `![](flow.mmd)`, `![](./flow.mmd)` and `![](../diagrams/flow.svg)` are resolved against the folder of the document that holds them, in the Scriptorium's Markdown preview and Document Mode's Read view. `read-diagram-source` takes the document with the link (`document: { scope, mountPoint, filePath }`), joins the path through `resolveInside` so it cannot leave the store, and reads it through the same reader as a `qtap://` link. A link that climbs out of the store, or names nothing, shows as its text. Relative links in Salon messages are unchanged, since a message has no folder to resolve against.

#### Changes

- Added a model class, Expansive (Tier D: 400,000 tokens of context, 128,000 of output), between Extended and Deep. Deep is now Tier E with quality 4. Nearly every current model has more than 200,000 tokens of context and was classed Deep, so the fallback tier pick ("the same class or better") could not tell them apart. Profiles store the class name, so existing profiles are unchanged; Auto-Configure derives the new class for a model whose limits fit it. No migration.
- One list of text file types (`lib/mount-index/text-file-types.ts`) now backs `isTextFile`, `detectNativeText`, the scanner's `detectFileType`, the blob text extraction list and the preview kinds. Database-backed stores now keep every text kind a filesystem store accepts (YAML, XML, HTML, CSS, CSV, TOML, code files and the rest) as documents, stored as `txt`. A filesystem store with no include patterns now indexes those kinds too.
- A standalone `.svg` is a text document when it is UTF-8 XML of at most 1 MB (`svgFitsAsTextDocument`); otherwise it stays a blob. The migration `convert-svg-blobs-to-documents-v1` converts existing `.svg` blobs in database stores by the same test, keeping each link's id, caption and path.

#### Fixes

- A turn is no longer sent when it is larger than the model's context window (#770). Before, the pre-send check logged `Context exceeds model safe input limit` and sent the request anyway; a 36-tool slate (about 15,000 tokens) went to an 8,192-token model on every turn, and Ollama cut the front off the prompt without an error. Now:
  - The system prompt, memory and knowledge budgets are capped at shares of the safe input limit (40%, 10%, 5%; `INPUT_BUDGET_SHARES` in `lib/llm/model-context-data.ts`), so their floors no longer add up to more than a small window holds. Windows of about 32,000 tokens and up keep the budgets they had.
  - Tool schemas get a budget of 25% of the safe input limit. `buildTools` cuts a larger native slate with `fitToolsToBudget` (new `lib/tools/tool-budget.ts`): tools are kept in a fixed order of importance (`TOOL_BUDGET_ORDER`: five groups, with search ahead of everything but the agent-mode final answer) while they fit, and the first group that does not fit whole is the last one drawn from. The cut applies on every surface that builds tools, the tool offer is narrowed with it, and the Salon shows a status line with the count. A slate sent as text (Simple JSON, Text-block) is not cut.
  - The pre-send check is now a gate (`measureTurnFit`, new `lib/services/chat-message/turn-fit.ts`). A request over the hard limit (window, less the 10% margin, less 1,024 tokens for a reply) is rebuilt once with no tools. If it is still over, the turn ends with a `ContextWindowExceededError` that states the sizes, the larger part and the remedy. A request between the safe limit and the hard limit is sent with a warning. A storyteller bid that does not fit is declined.
  - A cheap-LLM task whose prompt exceeds the hard limit of the profile's stated Max Context is not sent and is logged as a warning. A profile with no Max Context is sent as before, except on Ollama, whose window is always known (next item).
  - An Ollama request always carries `num_ctx`, and it is the window Quilltap budgets with. Before, a profile with Max Context blank sent none, so the server loaded its own default (often 4,096) while Quilltap budgeted for 8,192 or a table figure as large as 131,072. `resolveContextWindow` now answers for Ollama: an explicit `num_ctx` in the profile's parameters, else Max Context, else the looked-up figure capped at 8,192 (`OLLAMA_UNSTATED_CONTEXT_WINDOW`), and `profileParams` sends that number. An Ollama profile with Max Context blank whose server or Modelfile set a larger default is now loaded at 8,192 until Max Context is filled in.

#### Docs

- Moved the 4.20.0 changelog section to `docs/changes/CHANGELOG_V4.20.md`.
