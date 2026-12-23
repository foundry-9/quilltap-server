/**
 * A list as a small tree that can be rearranged in place, and the three
 * rearrangements Lexical makes of one: nest an item, lift an item, and leave
 * a nested list from an empty item.
 *
 * The editor's lists have Lexical's shape (`schema.ts`): a nested list sits
 * in a wrapper item of its own. Nesting and lifting therefore follow
 * `@lexical/list`'s `$handleIndent`, `$handleOutdent` and
 * `$handleListInsertParagraph` case for case, so that the Markdown a list
 * saves as after Tab or Shift+Tab is the Markdown React's editor saves. A
 * ProseMirror document cannot be changed in place, so a command reads the
 * outermost list into this model, runs the rearrangement, and writes the list
 * back in one step.
 */

import type { Attrs, Node as PMNode } from "prosemirror-model";

import { editorSchema } from "./schema";

const { nodes: N } = editorSchema;

export interface ModelList {
  attrs: Attrs;
  children: ModelItem[];
  /** The wrapper item this list is nested in, or null for the outermost list. */
  parent: ModelItem | null;
}

export interface ModelItem {
  /** The `list_item` node, or null for a wrapper. */
  node: PMNode | null;
  /** The list a wrapper holds, or null for an item with content. */
  nest: ModelList | null;
  parent: ModelList;
  /** Where the item's content began in the document the model was read from. */
  from: number | null;
}

/** Read the list at `pos` (the position before it) into a model. */
export function readList(
  list: PMNode,
  pos: number,
  parent: ModelItem | null = null,
): ModelList {
  const model: ModelList = { attrs: list.attrs, children: [], parent };
  list.forEach((child, offset) => {
    const childPos = pos + 1 + offset;
    if (child.type === N["list_nest"]) {
      const item: ModelItem = {
        node: null,
        nest: null,
        parent: model,
        from: null,
      };
      item.nest = readList(child.firstChild as PMNode, childPos + 1, item);
      model.children.push(item);
    } else {
      model.children.push({
        node: child,
        nest: null,
        parent: model,
        from: childPos + 1,
      });
    }
  });
  return model;
}

/** Every item with content, in document order. */
export function contentItems(
  list: ModelList,
  out: ModelItem[] = [],
): ModelItem[] {
  for (const item of list.children) {
    if (item.nest) contentItems(item.nest, out);
    else out.push(item);
  }
  return out;
}

function isNest(
  item: ModelItem | undefined,
): item is ModelItem & { nest: ModelList } {
  return item !== undefined && item.nest !== null;
}

function detach(item: ModelItem): void {
  const siblings = item.parent.children;
  const index = siblings.indexOf(item);
  if (index !== -1) siblings.splice(index, 1);
}

function place(item: ModelItem, list: ModelList, index: number): void {
  detach(item);
  item.parent = list;
  list.children.splice(index, 0, item);
}

/**
 * An empty copy of `like`, as Lexical's `$copyNode` makes one: its type and
 * its first number. The bullet it was written with is not copied (Lexical
 * resets `mdListMarker` on a copy), so a copy is written with `-`.
 */
function copyOf(like: ModelList, parent: ModelItem | null): ModelList {
  return { attrs: { ...like.attrs, marker: null }, children: [], parent };
}

/** A wrapper item for `parent`, holding an empty copy of `like`. */
function wrapper(
  parent: ModelList,
  like: ModelList,
): ModelItem & { nest: ModelList } {
  const item: ModelItem = { node: null, nest: null, parent, from: null };
  const nest = copyOf(like, item);
  item.nest = nest;
  return item as ModelItem & { nest: ModelList };
}

/** Nest `item` one level deeper (`$handleIndent`). */
export function indentItem(item: ModelItem): void {
  if (item.nest) return;
  const list = item.parent;
  const index = list.children.indexOf(item);
  const previous = list.children[index - 1];
  const next = list.children[index + 1];

  if (isNest(next) && isNest(previous)) {
    place(item, previous.nest, previous.nest.children.length);
    // The list after joins the list before only when the two are of one type.
    if (next.nest.attrs["listType"] === previous.nest.attrs["listType"]) {
      for (const child of [...next.nest.children])
        place(child, previous.nest, previous.nest.children.length);
      detach(next);
    }
  } else if (isNest(next)) {
    place(item, next.nest, 0);
  } else if (isNest(previous)) {
    place(item, previous.nest, previous.nest.children.length);
  } else {
    const wrap = wrapper(list, list);
    list.children.splice(index, 0, wrap);
    place(item, wrap.nest, 0);
  }
}

/** Lift `item` one level out (`$handleOutdent`). Does nothing to an item of the outermost list. */
export function outdentItem(item: ModelItem): void {
  if (item.nest) return;
  const list = item.parent;
  const holder = list.parent;
  if (!holder) return;
  const outer = holder.parent;
  const index = list.children.indexOf(item);

  if (index === 0) {
    place(item, outer, outer.children.indexOf(holder));
    if (list.children.length === 0) detach(holder);
  } else if (index === list.children.length - 1) {
    place(item, outer, outer.children.indexOf(holder) + 1);
    if (list.children.length === 0) detach(holder);
  } else {
    // The items on either side keep a list like the one they were in.
    const before = wrapper(outer, list);
    const after = wrapper(outer, list);
    for (const child of list.children.slice(0, index))
      place(child, before.nest, before.nest.children.length);
    for (const child of list.children.slice(1))
      place(child, after.nest, after.nest.children.length);
    const at = outer.children.indexOf(holder);
    outer.children.splice(at, 1, before, item, after);
    item.parent = outer;
  }
}

/**
 * Give a nested item a list of its own type (`$retypeNestedList`): after
 * nesting, an item typed with another kind of marker sits in a copy of the
 * list above it, and is moved into a new list of `listType`, in a wrapper
 * before the one it was in when it was first there, after it otherwise.
 */
export function retypeNestedItem(
  item: ModelItem,
  listType: string,
  start: number,
): void {
  const nested = item.parent;
  const holder = nested.parent;
  if (!holder || nested.attrs["listType"] === listType) return;
  const outer = holder.parent;
  const first = nested.children.indexOf(item) === 0;
  const wrap = wrapper(outer, nested);
  wrap.nest.attrs = { listType, start, marker: null };
  outer.children.splice(
    outer.children.indexOf(holder) + (first ? 0 : 1),
    0,
    wrap,
  );
  place(item, wrap.nest, 0);
}

/**
 * Leave a nested list from its empty item `item`: a new empty item follows
 * the wrapper in the list outside, and the items that came after move into a
 * list of their own beneath it (`$handleListInsertParagraph`, nested case).
 * Returns the new item, or null when `item` is not nested.
 */
export function leaveNestedList(item: ModelItem): ModelItem | null {
  const list = item.parent;
  const holder = list.parent;
  if (!holder) return null;
  const outer = holder.parent;
  const index = list.children.indexOf(item);
  const following = list.children.slice(index + 1);

  const checked =
    (outer.attrs["listType"] as string) === "check" ? false : null;
  const replacement: ModelItem = {
    node: N["list_item"].create({ checked }),
    nest: null,
    parent: outer,
    from: null,
  };
  let at = outer.children.indexOf(holder) + 1;
  outer.children.splice(at, 0, replacement);
  if (following.length > 0) {
    // What followed keeps a list like the one it was in, numbered from one.
    const wrap = wrapper(outer, list);
    wrap.nest.attrs = { ...wrap.nest.attrs, start: 1 };
    at += 1;
    outer.children.splice(at, 0, wrap);
    for (const child of following)
      place(child, wrap.nest, wrap.nest.children.length);
  }
  detach(item);
  return replacement;
}

function hasContent(list: ModelList): boolean {
  return list.children.some((item) =>
    item.nest ? hasContent(item.nest) : true,
  );
}

/** The list node of a model. A wrapper whose list has emptied is dropped. */
export function writeList(list: ModelList): PMNode {
  const children: PMNode[] = [];
  for (const item of list.children) {
    if (item.nest) {
      if (hasContent(item.nest))
        children.push(N["list_nest"].create(null, writeList(item.nest)));
    } else if (item.node) {
      children.push(item.node);
    }
  }
  return N["list"].create(list.attrs, children);
}

/** Where `target`'s content begins once `list` is written at `pos`, or null. */
export function contentStart(
  list: ModelList,
  pos: number,
  target: ModelItem,
): number | null {
  let cursor = pos + 1;
  for (const item of list.children) {
    if (item.nest) {
      if (!hasContent(item.nest)) continue;
      const found = contentStart(item.nest, cursor + 1, target);
      if (found !== null) return found;
      cursor += writeList(item.nest).nodeSize + 2;
    } else if (item.node) {
      if (item === target) return cursor + 1;
      cursor += item.node.nodeSize;
    }
  }
  return null;
}
