---
url: /salon
---

# Mathematical Notation

> **[Open this page in Quilltap](/salon)**

The Salon (Quilltap's chat screen) can display mathematical formulas as properly typeset equations. You write the formula in LaTeX, a standard text notation for mathematics, and Quilltap draws it using a library called KaTeX. Characters can use it too. You need no setup, and there is no setting to turn on.

## Writing a Formula

A formula can sit inside a sentence (inline) or on its own centered line (display).

### Inline Formulas

Wrap the LaTeX in double dollar signs, or in backslash-parentheses:

- `$$e^{i\pi} + 1 = 0$$`
- `\(e^{i\pi} + 1 = 0\)`

Both put the formula in the middle of the sentence.

### Display Formulas

For a formula that deserves its own line, put the double dollar signs on separate lines, or use backslash-brackets:

```
$$
\int_0^\infty e^{-x^2}\,dx = \frac{\sqrt{\pi}}{2}
$$
```

```
\[
\sum_{n=1}^\infty \frac{1}{n^2} = \frac{\pi^2}{6}
\]
```

Display formulas are centered with space around them. If one is wider than the message, it scrolls sideways.

## Single Dollar Signs

Many tools treat a single dollar sign as the start of a formula. Quilltap is more careful, because writers use dollar signs for money far more often than for mathematics. In "He slid $50 across the table, then another $20", the text stays as written.

A single-dollar expression is shown as a formula only if what is inside clearly looks like mathematics. That means it contains one of these:

- a backslash command such as `\pi` or `\mathcal{P}`,
- a subscript or superscript (`_` or `^`),
- curly braces.

Anything else, such as a plain amount of money, stays ordinary text.

A short bare token between dollar signs (a letter, optionally followed by up to two letters or digits, such as `$K$` or `$x1$`) has none of those signs. On its own in a sentence it stays plain text. If the same line also holds a formula that does qualify, Quilltap formats the lone letter as well, so `$K$` and `$\mathcal{P}$` can appear together. When you want to be sure, write `$$K$$`, or give the letter a subscript as in `$K_1$`. The `$$` and backslash forms always work.

## Where Formulas Are Displayed

- **The Salon:** your messages and characters' messages, including replies as they stream in.
- **Help pages,** such as this one: \(a^2 + b^2 = c^2\)
- **Markdown files** opened in the file viewer from the Scriptorium or from project files.

Formulas inside code blocks and inline code are never converted. A dollar sign in a code snippet stays exactly as typed.

## What Characters Are Told

Every character is told to write formulas with double dollar signs. This is why models usually produce formulas that display correctly. Some models use single dollar signs out of habit. Quilltap still displays those when they clearly look like mathematics, as described above.

## If a Formula Does Not Display

### The formula appears in red

KaTeX could not read the formula, for example because of an unclosed brace or an unknown command. Quilltap shows the problem part in red, as raw text, so you can see and fix it. The rest of the message is unaffected. If a character wrote it, ask the character to correct it.

### I see dollar signs and raw LaTeX

Check the delimiters. A formula in single dollar signs is displayed only if it contains a backslash command, a subscript or superscript, or braces. Use `$$ ... $$` to be sure. A formula inside a code block or backticks is not converted, by design.

### A dollar amount turned into a formula

This is rare. If it happens, write the amount with a backslash before the dollar sign: `\$50`.

### A formula looks wrong while the reply is arriving

The text is still streaming in. The formula is finished only when its closing delimiter arrives.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/salon")`

## Related Pages

- [Chats Overview](chats.md) — the Salon and how it works
- [Message Actions](chat-message-actions.md) — edit, regenerate and manage messages
- [Searching and Previewing Files](file-search-preview.md) — viewing Markdown files
- [Diagrams](diagrams.md) — the Salon's other drawing feature
