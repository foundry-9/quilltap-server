/**
 * One sequence of the random differential test, run on both editors in this
 * process: React's Lexical editor and the ProseMirror editor, step by step,
 * the Markdown each saves compared after every action.
 */

import {
  markdownOf,
  viewOf,
} from "../../../../web/src/app/editor/spec-harness";
import {
  describeAction,
  type DepartureRule,
  type FuzzSequence,
} from "../../../../web/src/app/editor/pin/fuzz-model";
import {
  departureOnView,
  invariantBroken,
  performOnView,
  placedSelection,
} from "../../../../web/src/app/editor/pin/view-driver";
import { mount, savedMarkdown, step } from "../react-driver";
import { $importComposerMarkdown } from "@/components/chat/lexical/plugins/MarkdownBridgePlugin";

import {
  keepRememberedFormatsInStep,
  performOnReact,
  shapesAndSelection,
} from "./react-fuzz";

export interface StepResult {
  /** The action, described; 'open' for the untouched document. */
  action: string;
  /** Why the action was left out of both sides, if it was. */
  leftOut: string | null;
  react: string;
  view: string;
  /** The carets after the step, for a report. */
  carets: string;
  /** Both trees after the step, when asked for (`FUZZ_TREES`). */
  trees?: string;
}

export interface SequenceResult {
  seed: number;
  md: string;
  steps: StepResult[];
  /** The first step whose saves differ, or -1. */
  differsAt: number;
  /** React's editor threw at this step (the sequence ends there and is not a difference), or -1. */
  reactThrewAt: number;
  /** What the ProseMirror editor threw or broke, if it did; always a failure. */
  viewError: string | null;
  /** The declared rule the sequence met (and from which it was no longer compared), or null. */
  departed: DepartureRule | null;
}

/** React's tree, written the way ProseMirror writes its own. */
function reactTree(editor: Parameters<typeof savedMarkdown>[0]): string {
  interface Json {
    type: string;
    text?: string;
    format?: number | string;
    children?: Json[];
    url?: string;
  }
  const write = (node: Json): string => {
    if (node.type === "text")
      return `${node.format ? `f${node.format}(` : ""}${JSON.stringify(node.text)}${node.format ? ")" : ""}`;
    const inner = (node.children ?? []).map(write).join(", ");
    return `${node.type}${node.url !== undefined ? `<${node.url}>` : ""}${node.children ? `(${inner})` : ""}`;
  };
  return write(
    (editor.getEditorState().toJSON() as unknown as { root: Json }).root,
  );
}

const show = (selection: ReturnType<typeof placedSelection> | null): string =>
  selection
    ? `${selection.anchor.block}:${selection.anchor.offset}-${selection.focus.block}:${selection.focus.offset}`
    : "none";

export async function runSequence(
  sequence: FuzzSequence,
): Promise<SequenceResult> {
  const result: SequenceResult = {
    seed: sequence.seed,
    md: sequence.md,
    steps: [],
    differsAt: -1,
    reactThrewAt: -1,
    viewError: null,
    departed: null,
  };
  const { editor, unmount } = mount();
  const view = viewOf(sequence.md);
  try {
    await step(editor, () => $importComposerMarkdown(editor, sequence.md));
    keepRememberedFormatsInStep(editor);
    const note = (action: string, leftOut: string | null): boolean => {
      const react = savedMarkdown(editor);
      const saved = markdownOf(view.state.doc);
      const broken = invariantBroken(view.state.doc);
      if (broken) throw new Error(broken);
      result.steps.push({
        action,
        leftOut,
        react,
        view: saved,
        carets: `react ${show(shapesAndSelection(editor).selection)} view ${show(placedSelection(view))}`,
        trees: process.env.FUZZ_TREES
          ? `    R ${reactTree(editor)}\n    A ${view.state.doc.toString()}`
          : undefined,
      });
      if (react !== saved && result.differsAt === -1)
        result.differsAt = result.steps.length - 1;
      return react === saved;
    };
    if (!note("open", null)) return result;
    for (const action of sequence.actions) {
      const rule = result.departed ?? departureOnView(view, action);
      if (rule) {
        // Declared: this editor goes on alone, held to its own invariants.
        result.departed = rule;
        try {
          performOnView(view, action);
          const broken = invariantBroken(view.state.doc);
          if (broken) throw new Error(broken);
          markdownOf(view.state.doc);
        } catch (error) {
          result.viewError = `${describeAction(action)} (after "${rule}"): ${error instanceof Error ? error.message : String(error)}`;
          result.steps.push({
            action: describeAction(action),
            leftOut: null,
            react: "",
            view: "",
            carets: "",
          });
          result.differsAt = result.steps.length - 1;
          return result;
        }
        continue;
      }
      let leftOut: string | null;
      try {
        leftOut = await performOnReact(editor, action);
        keepRememberedFormatsInStep(editor);
      } catch {
        result.reactThrewAt = result.steps.length;
        return result;
      }
      try {
        const viewLeftOut = performOnView(view, action);
        if (viewLeftOut !== leftOut) {
          // The two sides saw different documents or selections: a difference in itself.
          result.steps.push({
            action: describeAction(action),
            leftOut,
            react: savedMarkdown(editor),
            view: markdownOf(view.state.doc),
            carets: `left out: react ${leftOut} view ${viewLeftOut}`,
          });
          result.differsAt = result.steps.length - 1;
          return result;
        }
        if (!note(describeAction(action), leftOut)) return result;
      } catch (error) {
        result.viewError = `${describeAction(action)}: ${error instanceof Error ? error.message : String(error)}`;
        result.differsAt = result.steps.length;
        return result;
      }
    }
    return result;
  } finally {
    view.destroy();
    unmount();
  }
}

/** A difference, written out for a person. */
export function report(result: SequenceResult): string {
  const lines = [
    `seed ${result.seed}`,
    `  document ${JSON.stringify(result.md)}`,
  ];
  result.steps.forEach((entry, index) => {
    const mark = index === result.differsAt ? "✗" : " ";
    lines.push(
      `${mark} ${entry.action}${entry.leftOut ? ` (left out: ${entry.leftOut})` : ""}   [${entry.carets}]`,
    );
    if (entry.trees) lines.push(entry.trees);
    if (index === result.differsAt) {
      lines.push(
        `    React   ${JSON.stringify(entry.react)}`,
        `    Angular ${JSON.stringify(entry.view)}`,
      );
    } else if (index >= result.differsAt - 1 && result.differsAt !== -1) {
      lines.push(`    both    ${JSON.stringify(entry.react)}`);
    }
  });
  if (result.viewError)
    lines.push(`  the ProseMirror editor threw: ${result.viewError}`);
  return lines.join("\n");
}
