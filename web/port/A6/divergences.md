# A6 — The workspace shell: what the census still lists, and why

Each line is one the census prints for A6 (`npx tsx scripts/port-census.ts A6`), with its reason (spec 2 §5.9).

- `api: /api/v1/chats/[id]` — the React lines are dead code. `components/layout/left-sidebar/activators.ts` reads the chat only in the Wardrobe, Inventory and Atlas activators' branch for a rail drawn outside the workspace on a `/salon/<id>` page (`if (ctx.workspace || !ctx.wardrobeDialog) return openDestination(ctx)` comes first). That page is a redirect into the workspace (`app/salon/[id]/page.tsx` returns `redirectToWorkspaceTab('salon', …)`), so the rail is never drawn on it and the branch never runs. The Angular rail exists only inside the workspace; `web/src/app/workspace/activators.spec.ts` covers the branch that does run.
- `api: /api/v1/messages` — the same dead branch: `resolveDefaultCharacterForChat` in `components/layout/left-sidebar/activators.ts` is called only from it.
- `key: read chats.project` — the same dead branch: `chatProjectIdQuery` in `components/layout/left-sidebar/activators.ts` is called only from the Atlas activator's outside-the-workspace branch.
- `string: &copy;` — the string is assembled differently but reads the same on screen: React writes the sign as the JSX entity `&copy;` (`components/footer-wrapper.tsx`) and the census compares the source text. `web/src/app/workspace/footer.spec.ts`, "names the first year alone in that year", sees `© 2025 Foundry-9 LLC`.
- `string: &quot;` — the string is assembled differently but reads the same on screen: React writes the quotation mark as the JSX entity `&quot;` (`components/search/search-results.tsx`, `components/search/conversation-matches.tsx`) and the census compares the source text. `web/src/app/workspace/search/search-results.spec.ts`, "says nothing was found, and what may be searched for", sees the sentence with plain quotation marks.
- `string: No results found for &quot;` — the same line of `components/search/search-results.tsx` and the same test.
- `string: Not a whisper of &quot;` — the same entity, in `components/search/conversation-matches.tsx`. `web/src/app/workspace/search/conversation-matches.spec.ts`, "says so when the conversation holds no match", sees the sentence with plain quotation marks.
- `string: &quot; in this conversation` — the end of that same sentence, and the same test.
