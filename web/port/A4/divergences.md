# A4 — Primitives: what the census still lists, and why

Each line is one the census prints for A4 (`npx tsx scripts/port-census.ts A4`), with its reason (spec 2 §5.9).

- `hook: qt-workspace` — the React line is dead code: no A4 file emits the class. The census reads it from a comment, `components/ui/BaseModal.tsx:149` ("`.qt-workspace` is `isolation: isolate`…"); `grep -n "qt-workspace" components/ui/BaseModal.tsx` shows that one line. The workspace element is A6's to draw.
- `string: &quot;` — the string is assembled differently but reads the same on screen: React writes the quotation mark as the JSX entity `&quot;` and the census compares the source text. `web/src/app/ui/model-selector.spec.ts`, "says so when nothing matches", sees `No models match "gramophone"`.
- `string: No models match &quot;` — the same line of `components/settings/model-selector.tsx` and the same test: the sentence is on screen with a plain quotation mark.
