/**
 * What a run of a custom tool, and the Workbench's audit of one, came to. In a
 * module with no server import, so the browser apps can read the types
 * (`custom-tools.ts`, which re-exports them, is server code).
 *
 * @module lib/pascal/run-result.types
 */

import type { WardrobeItemType } from '@/lib/schemas/wardrobe.types';
import type {
  EffectTarget,
  FileEffectStore,
  InventoryEffectAction,
  LlmResearchReach,
  OutcomeState,
  Visibility,
  WardrobeEffectAction,
  WardrobeEffectMode,
} from './custom-tool.types';
import type { ExprValue } from './expressions';
import type { RunSpan } from './run-span.types';

/** What a researched consult leaves on the record: where it looked, and how many tool calls it made. */
export interface LlmResearchRecord {
  reach: LlmResearchReach;
  toolsExecuted: number;
}

/**
 * The consult as the rest of a run sees it — subjects, templates, and the roll
 * record all read from this one resolution.
 */
export interface LlmConsultResult {
  /** Whether the consult produced an answer. */
  ok: boolean;
  /** The model's trimmed answer on success; the author's `errorMessage` on failure. */
  output: string;
  /** The rendered prompt actually posed — the record of what was asked. */
  prompt: string;
  /** Technical failure reason. Logged and recorded, never spoken in the fiction. */
  reason?: string;
  provider?: string;
  model?: string;
  /** Present when the answer was researched (`llm.research`) rather than asked plainly. */
  research?: LlmResearchRecord;
}

/** Resolved parameter values, post-default and post-clamp. */
export type ResolvedParams = Record<string, number | string | boolean>;

/**
 * The random draw a run used, recorded so a held run can be recomputed with
 * the same luck (operator intervention, spec §3.1). For the range form it is
 * the UNIT draw `u ∈ [0, 1)` that is scaled into `[min, max)` — so a parameter
 * change that moves the bounds keeps a top-10% draw in the top 10% of the new
 * range. For the dice form it is the faces.
 */
export type RecordedDraw = { form: 'range'; unit: number } | { form: 'dice'; faces: number[] };

/** Everything a run produced — enough to post the message and fill pascalMeta. */
export interface CustomToolRunResult {
  tool: string;
  params: ResolvedParams;
  rollForm: 'range' | 'dice';
  notation?: string;
  raw: number;
  diceRolls?: number[];
  value: number;
  state: OutcomeState;
  outcomeIndex: number;
  /** The rendered outcome message, templates substituted. */
  message: string;
  /** Dice breakdown, or '' for Form A. */
  diceBreakdown: string;
  visibility: Visibility;
  /**
   * The metadata keys the winning outcome tested, and what they held when it
   * was tested. Absent when the winning row consulted no metadata.
   */
  metadataTested?: MetadataTested;
  /**
   * The LLM consult, when one ran (or a held run was handed one). Absent for a
   * definition with no `llm` block, and for a table-first run in which nothing
   * would have read the answer ({@link consultIsRead}) — see `llmSkipped`.
   */
  llm?: LlmConsultResult;
  /**
   * True when the definition declares a consult and this run did not pose it,
   * because nothing in the run would read the answer. The bench and the hold
   * dialog say so; the roll record simply carries no `llm`.
   */
  llmSkipped?: boolean;
  /**
   * The rendered `chipLabel`, when the definition declares one — rendered once,
   * here, after outcome selection, with the same subjects as the message. Both
   * entrances copy it into `pascalMeta`; the Salon chip and the announcement
   * header read the same string, so they can never disagree.
   */
  chipLabel?: string;
  /**
   * The definition's effects, resolved (or skipped, with reasons) against this
   * run. Computed pure — the entrances apply them via
   * `applyCustomToolEffects`; the Proving Bench only ever shows them.
   * Absent when the definition declares none.
   */
  effects?: ResolvedEffect[];
  /** The random draw this run used — what a held run replays. */
  draw: RecordedDraw;
  /** What the raw draw could have been (dice: the total). Independent of any pin. */
  rollSpan: RunSpan;
  /** What the value could have been after modifiers (dice: the total). Independent of any pin. */
  valueSpan: RunSpan;
  /**
   * The consult prompt as rendered for THIS run. Equal to `llm.prompt` on an
   * ordinary run; on a replay it may differ from the prompt that produced the
   * answer in use, which is how a held run knows its answer is out of date.
   */
  llmPromptRendered?: string;
  /** When the outcome was pinned: the row the table itself would have picked. */
  tableOutcomeIndex?: number;
}

/** The metadata keys a run actually consulted, and what they held at the time. */
export type MetadataTested = Record<string, number | string | boolean>;

/**
 * One effect, resolved by the pure core: the value it would write, the
 * wardrobe gesture it would make, or the reason it was skipped. The entrances
 * (and only they) apply the first two; the Proving Bench shows all three as a
 * dry run.
 */
export type ResolvedEffect =
  | { index: number; target: EffectTarget; value: ExprValue }
  | { index: number; wardrobe: ResolvedWardrobeGesture }
  | { index: number; inventory: ResolvedInventoryGesture }
  | { index: number; log: string }
  | { index: number; file: ResolvedFiling }
  | { index: number; skipped: string };

/**
 * A filing with its title and content rendered — ready for the applier
 * (`./file-effects`), which resolves the store, names the file and writes it.
 * The folder is the author's literal; nothing here is a path yet.
 */
export interface ResolvedFiling {
  store: FileEffectStore;
  folder: string;
  /** Rendered and trimmed. May be empty: the applier then titles the document after the tool. */
  title: string;
  /** Rendered and trimmed; never empty (an empty document is a skip). */
  content: string;
}

/** An Inventory gesture with its object references rendered — ready for the applier. */
export interface ResolvedInventoryGesture {
  action: InventoryEffectAction;
  /** Rendered, trimmed references in file order; empty ones dropped with a debug log. */
  items: string[];
  /** pick_up only: equip the new instances (default true). */
  equip?: boolean;
}

/** A wardrobe gesture with its item references rendered — ready for the applier. */
export interface ResolvedWardrobeGesture {
  action: WardrobeEffectAction;
  /** Rendered, trimmed item references in file order. Empty strings are dropped here, with a debug log. */
  items: string[];
  mode?: WardrobeEffectMode;
  slot?: WardrobeItemType;
}

/** The Workbench audit: per-outcome hit counts over many simulated draws. */
export interface CustomToolAuditResult {
  runs: number;
  outcomes: Array<{ index: number; hits: number; share: number }>;
  valueMin: number;
  valueMax: number;
  valueMean: number;
}
