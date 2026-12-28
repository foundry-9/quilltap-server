/**
 * `parseToolInput` — the one door from a model's raw arguments to the input a
 * handler runs on — and the gate that no handler falls back to the raw ones.
 */

import { describe, it, expect } from '@jest/globals';
import { z } from 'zod';

import { parseToolInput } from '@/lib/tools/parse-tool-input';
import { llmNumber } from '@/lib/tools/llm-number';
import { DOC_EDIT_TOOL_NAMES, executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';
import { defineFence } from '../../../helpers/fence';

const schema = z.object({
  title: z.string(),
  note: z.string().optional(),
  size: z.enum(['small', 'large']).default('small').optional(),
  count: llmNumber(z.number().int().min(1)).optional(),
  anything: z.unknown().optional(),
  facts: z.record(z.string(), z.unknown()).optional(),
  place: z.object({ at: z.string().min(1).optional(), row: z.number().optional() }).optional(),
  steps: z.array(z.object({ mode: z.enum(['add', 'remove']).optional() })).optional(),
});

const parse = (raw: unknown) => parseToolInput(schema, 'make_label', raw);
const reasonOf = (raw: unknown) => {
  const outcome = parse(raw);
  if (outcome.kind !== 'refused') throw new Error('expected a refusal');
  return outcome.reason;
};

describe('parseToolInput', () => {
  it('answers the parsed value, with quoted numbers converted', () => {
    expect(parse({ title: 'Tea', count: '3' })).toEqual({ kind: 'parsed', input: { title: 'Tea', size: 'small', count: 3 } });
  });

  it('takes a blank given for an optional field that has no use for it as left out', () => {
    const blanks = { title: 'Tea', note: null, size: '', count: '', place: { at: '', row: null }, steps: [{ mode: null }] };
    expect(parse(blanks)).toEqual({ kind: 'parsed', input: { title: 'Tea', size: 'small', place: {}, steps: [{}] } });
  });

  it('keeps a blank the schema accepts', () => {
    const raw = { title: '', note: '', anything: null, facts: { gone: null, empty: '' } };
    expect(parse(raw)).toEqual({ kind: 'parsed', input: { ...raw, size: 'small' } });
  });

  it('does not change the arguments it was given', () => {
    const raw = { title: 'Tea', note: null, place: { at: null } };
    parse(raw);
    expect(raw).toEqual({ title: 'Tea', note: null, place: { at: null } });
  });

  it('refuses a blank for a required field', () => {
    expect(reasonOf({ title: null })).toBe(
      'Invalid arguments for make_label: "title": expected string, received null. Nothing was run.');
  });

  it('names every field that does not fit', () => {
    const reason = reasonOf({ size: 'vast', place: { row: 'two' } });
    expect(reason).toContain('"title" is required');
    expect(reason).toContain('"size": expected one of');
    expect(reason).toContain('"place.row": expected number, received string');
  });

  it('refuses arguments that are not an object, and reads absent ones as empty', () => {
    for (const raw of ['title', 7, ['Tea']]) expect(reasonOf(raw)).toContain('expected object');
    expect(reasonOf(undefined)).toContain('"title" is required');
    expect(parseToolInput(z.object({ note: z.string().optional() }), 'list', null)).toEqual({ kind: 'parsed', input: {} });
  });

  it('stays short however much of a very large call is wrong', () => {
    const steps = Array.from({ length: 5000 }, () => ({ mode: 'x'.repeat(200) }));
    const reason = reasonOf({ title: 'Tea', steps });
    expect(reason).toContain('and 4995 more');
    expect(reason.length).toBeLessThan(600);
  });
});

describe('every document and picture tool parses before it runs', () => {
  it.each([...DOC_EDIT_TOOL_NAMES])('%s refuses arguments that do not fit', async (toolName) => {
    const raw = ['not', 'an', 'object'] as unknown as Record<string, unknown>;
    const result = await executeDocEditTool(toolName, raw, { chatId: 'chat-1', userId: 'user-1' });
    expect(result.success).toBe(false);
    expect(result.error).toContain(`Invalid arguments for ${toolName}`);
    expect(result.error).toContain('Nothing was run.');
  });
});

defineFence({
  name: 'a failed parse replaced by the raw arguments',
  door: 'parseToolInput (lib/tools/parse-tool-input.ts), and refuse the call when it fails',
  roots: ['lib/tools', 'lib/chat'],
  sees: ['lib/tools/parse-tool-input.ts', 'lib/chat/name-roster.ts'],
  find: /(?:\bvalidate\w*\([^()]*\)|\bparsed\w*)\s*\?\?\s*\(?\s*(?:raw\w*|input|args|toolCall\.arguments)\b/,
  catches: [
    'tool.handle((tool.validate(input) ?? input) as never)',
    'resolveRequestedSections(parsed ?? input)',
    '(parsed ?? (input as { a?: boolean }))?.a',
  ],
  passes: ['const limit = parsed.limit ?? 20'],
});
