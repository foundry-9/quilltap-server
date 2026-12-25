# Help pages (`help/*.md`)

Read before writing or changing a file in `help/`. Part of the [rules index](README.md).

The files in `help/` are the built-in user help. People read them in the Help dialog's Guide tab, and the help characters (Lorian and Riya) and any character with help tools search them section by section. **Every user-visible change must be documented here.**

## Voice: plain English

Help pages are the one piece of user-facing writing that does **not** use the house voice. Write them in ordinary modern American English, the way a good software manual is written.

- Speak to the reader as "you". Use short sentences and common words. Use the present tense.
- No period voice: no steampunk, Wodehouse, Gatsby or Snicket turns of phrase, no "the house", "the curtain rises", "one's", butlers, telegrams or theatrical metaphors. No jokes that make a sentence harder to follow.
- No sales talk and no filler: no "powerful", "seamlessly", "simply", no closing pep line, no "Tips for best results" lists that restate the page.
- Say what a thing does before what it is called. "Quilltap can retry a refused reply on a different model. This feature is called the Concierge."
- **Keep the product's names**, because they are what the screen says: the Salon, Aurora, Prospero, the Scriptorium, the Commonplace Book, the Lantern, the Concierge, Pascal, the Atlas, the Almanack, Brahma, Carina, Ariel, the Host, the Librarian and the rest ([glossary](../GLOSSARY.md)). The first time a page uses one, say in plain words what it is: "the Salon (Quilltap's chat screen)", "the Commonplace Book (a character's long-term memory)". Do not write as if these were people. Where one of them posts a message in a chat, say so plainly: "a system message from the Host appears in the chat".
- Use the exact label that is on the screen for every button, menu, tab, card and field, in **bold**. Check the label in the code; do not copy it from the old page.

## Write for someone new to AI chat

Assume the reader may never have used an LLM application before, and may also be an experienced user looking up one detail.

- Explain a technical term in a short phrase the first time a page uses it, or link to the page that explains it. Terms that always need this: LLM / model, provider, API key, token, context window, system prompt, embedding, connection profile, tool (something a model can call), temperature, streaming, moderation / refusal.
- Open each page with two or three sentences: what this feature is, and why someone would use it. Then say where to find it.
- Give steps as numbered lists, one action per step, naming the control to click.
- For each setting say what it does, what the default is, and when you would change it. State real limits (sizes, counts, time).
- Say what happens next: what the user will see, how long it may take, what it may cost (an action that calls a paid model should say so).
- Include a troubleshooting section ("If something goes wrong" or "Common questions") wherever real problems can be anticipated: the thing did not appear, a button is greyed out, a model refused, nothing happened, it was slow, it cost more than expected. Give the cause and the fix.
- Leave out developer internals (function names, database columns, source paths). Keep internals a user really does touch: file and folder names in a character's vault or a document store, tool names a character calls, CLI commands, JSON fields a user edits by hand.

## Accuracy

A help page is a statement of fact about the program. Check each statement against the code before writing it. The old page is a list of topics to cover, not a source of truth.

- Menus and their rows: `lib/navigation/registry.ts`. Settings groups, cards and their addresses: `lib/settings/registry.ts`. Screen labels: the component under `web/src/app/`, and the words it takes from `lib/ui/`. Tools and their parameters: `lib/tools/`. Defaults and limits: the schema or the constant that sets them.
- Remove anything that is no longer true. Add what is missing. Never invent a control, a default or a behavior. If you cannot confirm a statement, leave it out.
- Do not document a feature that does not exist yet.

## The page format (checked by tests)

```markdown
---
url: /settings?section=taboo
---

# Page Title

> **[Open this page in Quilltap](/settings?section=taboo)**

Opening paragraph…

## Sections…

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?section=taboo")`

## Related Pages

- [Other Page](other-page.md) — one line on what is there
```

- **File name = the page's identity.** Never rename or delete a help file without also updating `lib/help-guide/categories.ts` and every link to it.
- **`url` frontmatter** is the screen this page documents; the Guide uses it to open the right category for the page the user is on. Use `*` for a page that applies everywhere. Settings addresses use `?group=` or `?section=` and must resolve in the settings registry; never `?tab=`.
- **The "Open this page in Quilltap" line** is turned into a button by the reader. Keep it exactly in that form, directly under the title.
- **`## In-Chat Navigation`** holds the `help_navigate(url: "…")` call, which must match the `url` frontmatter. This section, and `## In-Chat Settings Access` where a page has one, are for the help characters: the reader hides them from people, so keep them short and literal. Pages whose `url` is not a real destination may omit it.
- **Headings are how the page is searched.** Each section is embedded on its own, so give every topic its own heading, word the heading the way someone would ask about it, and keep a section under about 500 words. A section over 1,000 tokens fails `help-doc-size.test.ts`.
- **Links.** Link to another help page as `[Title](file-name.md)`. Do not add a `#section` to a help link and do not link to a heading on the same page: the reader cannot follow either. Name the section in the sentence instead (`See the **Section** section of [Title](file-name.md).`). `__tests__/unit/help/no-section-links.test.ts` fails on any such link; a link to an outside site may keep its fragment. A link that starts with `/` opens that screen in Quilltap.
- **Menu directions.** Write them as "open **Menu** and choose **Row**" using the labels in the navigation registry; `navigation-phrases.test.ts` checks every such phrase. `help/navigation.md` must keep a `### Menu` heading for each menu and name each row in bold.
- **Diagrams supplement, never replace, the prose.** A help page may draw a diagram with a closed `mermaid`, `dot`, `graphviz` or `svg` fence (the help reader draws it in the Clean style), but the section's text must be complete without it: search and the help characters read the Markdown source, not the picture. To show diagram code without drawing it, quote the fence inside a longer one (four backticks), as `help/diagrams.md` does.
- End with `## Related Pages`.

Tests to run after changing help pages:

```bash
npx jest __tests__/unit/help __tests__/unit/lib/help
```

and `npm run lint` for the spelling sweep ("Quilltap", never the other spelling).
