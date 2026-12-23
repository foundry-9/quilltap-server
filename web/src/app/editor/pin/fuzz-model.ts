/**
 * The random differential test of the editor: what both of its sides share.
 *
 * A sequence is a made-up starting document and a list of actions, both made
 * from one seed (`generate`). React's Lexical editor and the ProseMirror
 * editor each perform it, and after every action must save the same Markdown.
 * This file is the part neither side may differ in: the generator, how an
 * abstract selection becomes a place in the document, which actions jsdom
 * cannot perform faithfully in Lexical (and are therefore left out of both
 * sides), and the hash a recorded sequence is held by.
 *
 * It imports nothing, so the Jest side (`__tests__/unit/editor-pin/fuzz/`)
 * and the Angular specs read the same code.
 *
 * Deleted at cutover (C3) with the recorders.
 */

export type FuzzKey =
  | "Enter"
  | "Shift-Enter"
  | "Backspace"
  | "Delete"
  | "Tab"
  | "Shift-Tab";

export type FuzzCommand =
  | "bold"
  | "italic"
  | "code"
  | "strikethrough"
  | "bullet"
  | "number"
  | "quote"
  | "h1"
  | "h2"
  | "h3"
  | "codeBlock"
  | "indent"
  | "outdent";

export type SelectKind =
  /** A caret anywhere. */
  | "caret"
  /** A caret at the start or the end of a block. */
  | "edge"
  /** A selection inside one block. */
  | "inBlock"
  /** A selection from one block into another. */
  | "across"
  /** A selection that ends at the very start of a later block. */
  | "toBlockStart"
  /** A selection that touches table cells. */
  | "cells"
  /** A caret or a selection inside a link. */
  | "inLink"
  /** A caret or a selection inside formatted text. */
  | "inFormat"
  /** A selection of exactly one character. */
  | "oneChar"
  /** Everything. */
  | "all";

export interface SelectSpec {
  kind: SelectKind;
  /** Three numbers in [0, 1) that the kind turns into places. */
  r: readonly [number, number, number];
  /** The focus before the anchor. */
  backward: boolean;
}

export type FuzzAction =
  | { select: SelectSpec | PlacedSelection }
  | { type: string }
  /** Type the selected character again, then two more (a one-character selection only). */
  | { echo: true }
  | { key: FuzzKey }
  | { command: FuzzCommand }
  | { paste: string }
  | { cut: true }
  | { undo: true }
  | { redo: true };

export interface FuzzSequence {
  seed: number;
  md: string;
  actions: FuzzAction[];
}

// ---------------------------------------------------------------------------
// The document as both editors see it
// ---------------------------------------------------------------------------

/** The stand-in, in a block's text, for a leaf that is not text (a line break, a chip). */
export const LEAF = "\uFFFC";

/**
 * One block that holds text (a paragraph, a heading, a quote, a list item, a
 * code block, a paragraph of a table cell), as either editor describes it.
 * Blocks are listed in document order, and an offset counts characters, with
 * one for every leaf that is not text.
 */
export interface BlockShape {
  /** How many offsets the block has, less one. */
  size: number;
  /** Its text, `LEAF` for each leaf that is not text. */
  text: string;
  /** The table it is in, counted from 0, or -1. */
  table: number;
  /** The stretches of it that are links. */
  links: Array<readonly [from: number, to: number]>;
  /** The stretches of it that have a format. */
  formats: Array<readonly [from: number, to: number]>;
}

export interface Place {
  block: number;
  offset: number;
}

export interface PlacedSelection {
  anchor: Place;
  focus: Place;
}

function pick<T>(items: readonly T[], r: number): T {
  return items[Math.min(items.length - 1, Math.floor(r * items.length))];
}

function within(size: number, r: number): number {
  return Math.min(size, Math.floor(r * (size + 1)));
}

function ordered(a: Place, b: Place): [Place, Place] {
  return a.block < b.block || (a.block === b.block && a.offset <= b.offset)
    ? [a, b]
    : [b, a];
}

/** Where `spec` puts the selection in a document of `blocks`. A kind the document has no place for is a caret. */
export function resolveSelect(
  blocks: readonly BlockShape[],
  spec: SelectSpec | PlacedSelection,
): PlacedSelection {
  // A sequence written by hand names its places outright.
  if ("anchor" in spec) return spec;
  const [r1, r2, r3] = spec.r;
  const index = (r: number): number =>
    Math.min(blocks.length - 1, Math.floor(r * blocks.length));
  const caret = (): PlacedSelection => {
    const block = index(r1);
    const place = { block, offset: within(blocks[block].size, r2) };
    return { anchor: place, focus: place };
  };
  const range = (a: Place, b: Place): PlacedSelection => {
    const [from, to] = ordered(a, b);
    return spec.backward
      ? { anchor: to, focus: from }
      : { anchor: from, focus: to };
  };
  const inStretch = (key: "links" | "formats"): PlacedSelection => {
    const with_ = blocks
      .map((shape, block) => ({ shape, block }))
      .filter(({ shape }) => shape[key].length > 0);
    if (with_.length === 0) return caret();
    const { shape, block } = pick(with_, r1);
    const [from, to] = pick(shape[key], r2);
    const a = from + within(to - from, r3);
    // Half the time a caret, half a selection to the stretch's end.
    return spec.backward
      ? range({ block, offset: a }, { block, offset: a })
      : range({ block, offset: a }, { block, offset: to });
  };

  switch (spec.kind) {
    case "caret":
      return caret();
    case "edge": {
      const block = index(r1);
      const place = { block, offset: r2 < 0.5 ? 0 : blocks[block].size };
      return { anchor: place, focus: place };
    }
    case "inBlock": {
      const block = index(r1);
      const size = blocks[block].size;
      return range(
        { block, offset: within(size, r2) },
        { block, offset: within(size, r3) },
      );
    }
    case "across": {
      if (blocks.length < 2) return caret();
      const first = index(r1);
      let second = index(r2);
      if (second === first) second = (first + 1) % blocks.length;
      return range(
        { block: first, offset: within(blocks[first].size, r3) },
        { block: second, offset: within(blocks[second].size, (r3 * 7) % 1) },
      );
    }
    case "toBlockStart": {
      if (blocks.length < 2) return caret();
      const first = Math.min(
        blocks.length - 2,
        Math.floor(r1 * (blocks.length - 1)),
      );
      const later =
        first +
        1 +
        Math.min(
          blocks.length - first - 2,
          Math.floor(r2 * (blocks.length - first - 1)),
        );
      const from = {
        block: first,
        offset: r3 < 0.5 ? 0 : within(blocks[first].size, r3),
      };
      const to = { block: later, offset: 0 };
      // Drawn downwards to a line's start, or upwards from one.
      return spec.backward
        ? { anchor: to, focus: from }
        : { anchor: from, focus: to };
    }
    case "cells": {
      const cells = blocks
        .map((shape, block) => ({ shape, block }))
        .filter(({ shape }) => shape.table >= 0);
      if (cells.length === 0) return caret();
      const one = pick(cells, r1);
      // To another cell, or out of the table.
      const other = r3 < 0.7 ? pick(cells, r2).block : index(r2);
      if (other === one.block) return caret();
      return range(
        { block: one.block, offset: within(one.shape.size, r3) },
        { block: other, offset: within(blocks[other].size, (r3 * 5) % 1) },
      );
    }
    case "inLink":
      return inStretch("links");
    case "inFormat":
      return inStretch("formats");
    case "oneChar": {
      const lettered = blocks
        .map((shape, block) => ({ shape, block }))
        .filter(({ shape }) => shape.size > 0);
      if (lettered.length === 0) return caret();
      const { shape, block } = pick(lettered, r1);
      const at = Math.min(shape.size - 1, Math.floor(r2 * shape.size));
      return range({ block, offset: at }, { block, offset: at + 1 });
    }
    case "all": {
      const last = blocks.length - 1;
      return range(
        { block: 0, offset: 0 },
        { block: last, offset: blocks[last].size },
      );
    }
  }
}

/** The selected text when the selection lies in one block, else null. */
export function selectedText(
  blocks: readonly BlockShape[],
  selection: PlacedSelection,
): string | null {
  if (selection.anchor.block !== selection.focus.block) return null;
  const [from, to] = ordered(selection.anchor, selection.focus);
  return blocks[from.block]?.text.slice(from.offset, to.offset) ?? null;
}

// ---------------------------------------------------------------------------
// What jsdom cannot do in Lexical
// ---------------------------------------------------------------------------

/**
 * Why `action` is left out of a sequence at this point, on both sides, or
 * null when it is performed.
 *
 * These are not differences between the editors. They are things the Lexical
 * side cannot do faithfully under jsdom, so a comparison would compare the
 * ProseMirror editor with an artifact:
 *
 * - **A deletion at a caret inside a line.** Lexical extends the selection by
 *   one character with the browser's `Selection.modify`, which jsdom does not
 *   have; it falls back to a path that reaches Lexical's history with no
 *   changed node, so the deletion is also joined to whatever came before it
 *   in the undo stack. Backspace at the very start of a block is a different
 *   path (it restructures, and does not ask the browser) and is performed.
 *   Delete with a caret always asks the browser.
 * - **The echo of a selection that is not one plain character.**
 */
export function leftOut(
  action: FuzzAction,
  blocks: readonly BlockShape[],
  selection: PlacedSelection,
):
  | "a deletion at a caret, which Lexical asks the browser to make"
  | "nothing to echo"
  | null {
  const collapsed =
    selection.anchor.block === selection.focus.block &&
    selection.anchor.offset === selection.focus.offset;
  if ("key" in action && collapsed) {
    if (action.key === "Delete")
      return "a deletion at a caret, which Lexical asks the browser to make";
    if (action.key === "Backspace" && selection.anchor.offset !== 0) {
      return "a deletion at a caret, which Lexical asks the browser to make";
    }
  }
  if ("echo" in action) {
    const text = selectedText(blocks, selection);
    if (
      text === null ||
      text.length !== 1 ||
      text === LEAF ||
      text === "\n" ||
      text === "\t"
    )
      return "nothing to echo";
  }
  return null;
}

// ---------------------------------------------------------------------------
// Where the editors are meant to differ
// ---------------------------------------------------------------------------

/**
 * The rules by which this editor departs from React's on purpose. Each is a
 * rule about the document and the selection an action meets, never a list of
 * seeds. From the action a rule covers, the sequence is no longer compared
 * with React; this editor goes on alone and is held to its own invariants
 * (`invariantBroken` in `view-driver.ts`).
 */
export const DEPARTURE_RULES = {
  "a selection across table cells":
    "A selection with one end in a table cell and the other end in another block. In a browser Lexical turns it into a selection of whole cells, or of the whole table when one end is outside it, and what a key then does to those cells is its table plugin's (Backspace empties whole cells, typing is dropped or goes to one cell, a selection that leaves the table deletes the table whole). Here the selection stays a selection of text: deleting it empties the selected part of each cell it touches and joins nothing, every cell stays, and a table goes only when the selection covers all of it from outside.",
  "a block not changed since it was made":
    "Undo, or the format of the next text, where Lexical's copy of a block's first text format is out of date. Lexical keeps that copy on every block and brings it up to date when it draws a change to the block, so a block made by a load, an Enter or a paste can carry a stale one. In React the first character typed into such a block is an undo step of its own, apart from the typing after it, and text typed after all of the block's text is deleted takes the stale format. Here a run of typing is one step wherever it is typed and there is no copy to go stale. The test brings React's copies up to date after every action (`keepRememberedFormatsInStep`), so no sequence stops at this rule.",
} as const;

export type DepartureRule = keyof typeof DEPARTURE_RULES;

/** The rule that covers performing `action` on this selection, or null. */
export function departure(
  action: FuzzAction,
  blocks: readonly BlockShape[],
  selection: PlacedSelection,
): DepartureRule | null {
  if ("select" in action) return null;
  const { anchor, focus } = selection;
  if (
    anchor.block !== focus.block &&
    (blocks[anchor.block]?.table >= 0 || blocks[focus.block]?.table >= 0)
  ) {
    return "a selection across table cells";
  }
  return null;
}

// ---------------------------------------------------------------------------
// The generator
// ---------------------------------------------------------------------------

/** mulberry32: a small seeded generator, the same on every machine. */
export function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS = [
  "amber",
  "brass",
  "cinder",
  "dove",
  "ember",
  "fennel",
  "gable",
  "harbour",
  "ink",
  "juniper",
  "kettle",
  "lantern",
  "marrow",
  "nettle",
  "orchard",
  "pewter",
  "quince",
  "rudder",
  "saffron",
  "tallow",
] as const;

const LANGUAGES = ["", "", "js", "css", "text"] as const;

interface Dice {
  next(): number;
  int(below: number): number;
  of<T>(items: readonly T[]): T;
  chance(p: number): boolean;
}

function dice(seed: number): Dice {
  const next = random(seed);
  return {
    next,
    int: (below) => Math.floor(next() * below),
    of: (items) => items[Math.floor(next() * items.length)],
    chance: (p) => next() < p,
  };
}

function words(d: Dice, most = 3): string {
  const count = 1 + d.int(most);
  return Array.from({ length: count }, () => d.of(WORDS)).join(" ");
}

/** A line of inline content: plain words with formats, links, code and chips among them. */
function inline(d: Dice, rich = true): string {
  const pieces: string[] = [];
  const count = 1 + d.int(4);
  for (let i = 0; i < count; i++) {
    const roll = rich ? d.int(14) : 0;
    const w = words(d, 2);
    switch (roll) {
      case 1:
        pieces.push(`**${w}**`);
        break;
      case 2:
        pieces.push(`_${w}_`);
        break;
      case 3:
        pieces.push(`\`${w}\``);
        break;
      case 4:
        pieces.push(`~~${w}~~`);
        break;
      case 5:
        pieces.push(`**_${w}_**`);
        break;
      case 6:
        pieces.push(`[${w}](https://example.test/${d.of(WORDS)})`);
        break;
      case 7:
        pieces.push(`[**${w}**](https://example.test/${d.of(WORDS)})`);
        break;
      case 8:
        pieces.push(`**${d.of(WORDS)} _${d.of(WORDS)}_ ${d.of(WORDS)}**`);
        break;
      case 9:
        pieces.push(`#[${d.of(WORDS)}.md](qtap://Shelf/${d.of(WORDS)}.md)`);
        break;
      default:
        pieces.push(w);
    }
  }
  return pieces.join(" ");
}

function list(d: Dice, depth: number): string[] {
  const kind = d.of(["bullet", "bullet", "number", "check"] as const);
  const first = kind === "number" && d.chance(0.3) ? 2 + d.int(5) : 1;
  const bullet = d.of(["-", "-", "-", "*", "+"] as const);
  const indent = "    ".repeat(depth);
  const lines: string[] = [];
  const count = 1 + d.int(4);
  for (let i = 0; i < count; i++) {
    const marker =
      kind === "number"
        ? `${first + i}.`
        : kind === "check"
          ? `- [${d.chance(0.4) ? "x" : " "}]`
          : bullet;
    lines.push(
      `${indent}${marker} ${d.chance(0.12) ? "" : inline(d)}`.trimEnd() +
        (kind === "check" ? "" : ""),
    );
    if (depth < 2 && d.chance(0.3)) lines.push(...list(d, depth + 1));
  }
  return lines;
}

function table(d: Dice): string[] {
  const columns = 2 + d.int(2);
  const rows = 1 + d.int(2);
  const row = (): string =>
    `| ${Array.from({ length: columns }, () => (d.chance(0.15) ? "" : inline(d, d.chance(0.4)))).join(" | ")} |`;
  return [
    row(),
    `| ${Array.from({ length: columns }, () => "---").join(" | ")} |`,
    ...Array.from({ length: rows }, row),
  ];
}

function block(d: Dice): string[] {
  switch (d.int(16)) {
    case 0:
    case 1:
      return [`${"#".repeat(1 + d.int(3))} ${inline(d)}`];
    case 2:
      return Array.from({ length: 1 + d.int(2) }, () => `> ${inline(d)}`);
    case 3:
    case 4:
    case 5:
      return list(d, 0);
    case 6: {
      const fence = d.chance(0.15) ? "~~~" : "```";
      const lines = Array.from({ length: d.int(4) }, () =>
        d.chance(0.2) ? "" : `${d.chance(0.3) ? "  " : ""}${words(d)}`,
      );
      return [`${fence}${d.of(LANGUAGES)}`, ...lines, fence];
    }
    case 7:
      return table(d);
    case 8:
      return [""];
    case 9:
      // A paragraph with a hard line break in it.
      return [`${inline(d)}${d.chance(0.5) ? "  " : "\\"}`, inline(d)];
    default:
      return [inline(d)];
  }
}

/** A made-up document: one to five blocks. */
function documentOf(d: Dice): string {
  const lines: string[] = [];
  const count = 1 + d.int(5);
  for (let i = 0; i < count; i++) lines.push(...block(d));
  return lines.join("\n");
}

const TYPED = [
  "x",
  "Q",
  " ",
  " ",
  "ox",
  "a b",
  ".",
  "-",
  "*",
  "_",
  "`",
  "~",
  "#",
  "[",
  ")",
  "=",
  "# ",
  "## ",
  "- ",
  "* ",
  "+ ",
  "1. ",
  "7. ",
  "> ",
  "[ ] ",
  "[x] ",
  "``` ",
  "```",
  "**b**",
  "**b** ",
  "__b__",
  "_i_",
  "_i_ ",
  "`c`",
  "~~s~~",
  "==h==",
  "**_x_** y",
  "_**x**_ y",
  "**a _b_** c",
  "_a `b`_ c",
  "[t](u)",
  "[t](https://example.test/t) ",
  "[]()",
  "#[n](qtap://p)",
  "#[n](qtap://p)-",
  "\\*",
  "a*b*c",
  "a_b_c",
] as const;

const PASTED = [
  "p",
  "two words",
  "x\ny",
  "x\n\ny",
  "x\n\n\ny",
  "\nx",
  "x\n",
  "x\ty",
  "\t",
  "a\tb\nc",
  "- item",
  "# head",
  "**b**",
  "x\n- y\n- z",
  "  lead",
] as const;

const KEYS: readonly FuzzKey[] = [
  "Enter",
  "Enter",
  "Enter",
  "Enter",
  "Shift-Enter",
  "Backspace",
  "Backspace",
  "Backspace",
  "Backspace",
  "Delete",
  "Delete",
  "Tab",
  "Tab",
  "Shift-Tab",
  "Shift-Tab",
];

const COMMANDS: readonly FuzzCommand[] = [
  "bold",
  "bold",
  "italic",
  "code",
  "strikethrough",
  "bullet",
  "bullet",
  "number",
  "number",
  "quote",
  "quote",
  "h1",
  "h2",
  "h2",
  "h3",
  "codeBlock",
  "codeBlock",
  "indent",
  "outdent",
];

const SELECTS: readonly SelectKind[] = [
  "caret",
  "caret",
  "caret",
  "edge",
  "edge",
  "edge",
  "inBlock",
  "inBlock",
  "inBlock",
  "across",
  "across",
  "across",
  "toBlockStart",
  "toBlockStart",
  "cells",
  "cells",
  "inLink",
  "inLink",
  "inFormat",
  "inFormat",
  "oneChar",
  "all",
];

function select(d: Dice): FuzzAction {
  return {
    select: {
      kind: d.of(SELECTS),
      r: [d.next(), d.next(), d.next()],
      backward: d.chance(0.3),
    },
  };
}

function action(d: Dice): FuzzAction {
  const roll = d.int(100);
  if (roll < 24) return select(d);
  if (roll < 46) return { type: d.of(TYPED) };
  if (roll < 66) return { key: d.of(KEYS) };
  if (roll < 82) return { command: d.of(COMMANDS) };
  if (roll < 88) return { paste: d.of(PASTED) };
  if (roll < 91) return { cut: true };
  if (roll < 95) return { undo: true };
  if (roll < 97) return { redo: true };
  return { echo: true };
}

/** The sequence for `seed`: always the same one. */
export function generate(seed: number): FuzzSequence {
  const d = dice(seed);
  const md = documentOf(d);
  const actions: FuzzAction[] = [select(d)];
  const count = 4 + d.int(9);
  for (let i = 0; i < count; i++) actions.push(action(d));
  return { seed, md, actions };
}

// ---------------------------------------------------------------------------
// The record
// ---------------------------------------------------------------------------

/** A short hash of a saved document (FNV-1a, 32 bits, in hex): what the record keeps for each step. */
export function hashOf(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** A plain description of an action, for a report. */
export function describeAction(action: FuzzAction): string {
  if ("select" in action) {
    if ("anchor" in action.select) {
      const { anchor, focus } = action.select;
      return `select ${anchor.block}:${anchor.offset}-${focus.block}:${focus.offset}`;
    }
    const { kind, r, backward } = action.select;
    return `select ${kind}${backward ? " (backward)" : ""} [${r.map((n) => n.toFixed(3)).join(", ")}]`;
  }
  if ("type" in action) return `type ${JSON.stringify(action.type)}`;
  if ("echo" in action) return 'type the selected character again, then "ox"';
  if ("key" in action) return action.key;
  if ("command" in action) return `button ${action.command}`;
  if ("paste" in action) return `paste ${JSON.stringify(action.paste)}`;
  if ("cut" in action) return "cut";
  if ("undo" in action) return "undo";
  return "redo";
}
