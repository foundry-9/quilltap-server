/**
 * Which tool call a background job's write is of.
 *
 * In the job child a tool answers at once, and the parent makes its writes when the
 * job is done. A document store may be frozen in between, and a write into it is then
 * left out. The character has read by then that it was done. So each write that is
 * buffered inside {@link asToolCall} carries the call it is of (`toolCall` on
 * `ChildWritePayload`), and the parent tells the chat what was not done
 * (`lib/background-jobs/host/undone-work.ts`). A write of Quilltap's own, outside any
 * call, carries none and nobody is told: nobody was told that it was done either.
 *
 * The door of every tool call opens it (`executeToolCallWithContext`), and so does a
 * custom tool's run (`runCustomTool`), which a phrase in the chat starts without one.
 *
 * Outside the job child a write is made at once, or refused to the tool's face; there
 * it only runs its work.
 *
 * @module process/tool-call
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { isJobChild } from '@/lib/process/runtime';
import { processSingleton } from '@/lib/utils/process-singleton';

/** One tool call, as its writes carry it. */
export interface ToolCallMark {
  /** The same on each write of the call. */
  call: string;
  tool: string;
  /** The seat that called. */
  callerId: string | null;
  /**
   * Who was told of the outcome: these seats, or null for the room. Absent when only
   * the caller was, by the tool's answer.
   */
  toldTo?: string[] | null;
  /** The write is made beside what the call was for, and the call told of nothing of it ({@link besideToolCall}). */
  beside?: true;
}

const calls = processSingleton('process.toolCall', () => new AsyncLocalStorage<ToolCallMark>());

/** Run `work`, whose buffered writes are of one tool call. A call inside another is its own. */
export function asToolCall<T>(call: Omit<ToolCallMark, 'call'>, work: () => Promise<T>): Promise<T> {
  return isJobChild() ? calls.run({ ...call, call: randomUUID() }, work) : work();
}

/** The call the running code is part of, for the job child's buffer; undefined outside one. */
export function currentToolCall(): ToolCallMark | undefined {
  return calls.getStore();
}

/**
 * Run `work`, whose writes the running call makes beside what it is for: a save of one
 * item writes the whole folder again, and a file that the operator wrote by hand then
 * gets Quilltap's form and an id. The call's answer said nothing of them. When they are
 * left out nobody is told either, because the names in them may be of things that the
 * caller, let alone the room, does not know of.
 */
export function besideToolCall<T>(work: () => Promise<T>): Promise<T> {
  const call = calls.getStore();
  return call ? calls.run({ ...call, beside: true }, work) : work();
}
