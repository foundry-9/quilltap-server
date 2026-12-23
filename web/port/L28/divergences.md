# L28 — Calliope: specimens and the inspector: what the census still lists, and why

Each line is one the census prints for L28 (`npx tsx scripts/port-census.ts L28`), with its reason (spec 2 §5.9).

- `string: &quot;` — the string is assembled differently but reads the same on screen: React writes the quotation mark as the JSX entity `&quot;` (`components/theme-inspect/InspectPanel.tsx`) and the census compares the source text. `web/src/app/surfaces/theme-specimens/inspect/inspect-panel.spec.ts`, "writes the selector chosen from those that match", sees `data-tab-kind="home"`.
- `string: =&quot;` — the start of the same pair of quotation marks, and the same test.
- `string: &rsquo;s page` — the string is assembled differently but reads the same on screen: React writes the apostrophe as the JSX entity `&rsquo;` (`components/theme-specimens/specimens/shell.tsx`). `web/src/app/surfaces/theme-specimens/specimen-gallery.spec.ts`, "writes its apostrophes as people read them", sees "Open Miss Specimen’s page".
- `string: Seen through the Lantern&rsquo;s eyes. (A specimen lens.)` — the same entity, in `components/theme-specimens/specimens/pages.tsx`, and the same test.

Not a census line, and left for another lane (spec 3 §4.4):

- The help button beside the page heading ("Help: Theme Gallery") is drawn by `qt-page-title` through `qt-help-topic-button`, which shows nothing until L31 provides `HelpTopics`. Nothing in this lane changes when it does.
