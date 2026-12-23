/**
 * What a Console conversation shows of its stored messages: the arranging half
 * of `BrahmaConsoleMessageList` (`components/brahma-console/`).
 */

import { WRITING_OUTPUT_KIND, writingOutputFilename } from '@/lib/brahma-console/writing-output';
import type { ConsoleAttachmentView } from '@/lib/console-engine/attachment-view.types';
import { parseBrahmaSqlToolMessage, type BrahmaSqlToolCallData } from '@/lib/ui/brahma-console/sql-tool-call';

import type { AgentStreamToolCall } from '../../data/frame-stream';
import type { ConsoleMessage } from './console-data';

export type TranscriptRow =
  /** The operator's message, or the engine's answer. */
  | { kind: 'bubble'; id: string; isUser: boolean; content: string; reasoning: string; attachments: ConsoleAttachmentView[] }
  /** The thinking of a turn that only called tools. */
  | { kind: 'thinking'; id: string; content: string }
  | { kind: 'sql'; id: string; call: BrahmaSqlToolCallData }
  /** A finished piece of the Writing Assistant's. */
  | { kind: 'output'; id: string; content: string; reasoning: string; filename: string }
  /** Prose a model wrote beside its tool calls. */
  | { kind: 'notes'; id: string; content: string; reasoning: string }
  /** The end of a writing turn that brought no piece: a spent budget, an error, a stop. */
  | { kind: 'notice'; id: string; content: string; reasoning: string };

const roleOf = (message: ConsoleMessage | undefined): string => (message?.role ?? '').toUpperCase();
export const isQuestion = (message: ConsoleMessage): boolean => roleOf(message) === 'USER';

/**
 * The rows of a transcript, in order, so thinking and SQL interleave as they
 * happened. In a writing conversation the engine's side is drawn by what each
 * message is, never by its position. A tool other than `run_sql` has no row.
 */
export function transcriptRows(messages: readonly ConsoleMessage[], { writing, title }: { writing: boolean; title: string | null }): TranscriptRow[] {
  let outputs = 0;
  return messages.flatMap((message, index): TranscriptRow[] => {
    const { id } = message;
    const content = message.content ?? '';
    const reasoning = message.reasoningContent?.trim() ? message.reasoningContent : '';
    switch (roleOf(message)) {
      case 'USER': {
        const attachments = (message.attachments ?? []).filter((one): one is ConsoleAttachmentView => typeof one === 'object' && one !== null);
        return [{ kind: 'bubble', id, isUser: true, content, reasoning: '', attachments }];
      }
      case 'ASSISTANT':
        if (writing && message.systemKind === WRITING_OUTPUT_KIND) {
          return [{ kind: 'output', id, content, reasoning, filename: writingOutputFilename(title, ++outputs) }];
        }
        if (!content.trim()) return reasoning ? [{ kind: 'thinking', id, content: reasoning }] : [];
        if (writing) return [{ kind: roleOf(messages[index + 1]) === 'TOOL' ? 'notes' : 'notice', id, content, reasoning }];
        return [{ kind: 'bubble', id, isUser: false, content, reasoning, attachments: [] }];
      case 'TOOL': {
        const call = parseBrahmaSqlToolMessage(content);
        return call ? [{ kind: 'sql', id, call }] : [];
      }
      default:
        return [];
    }
  });
}

/** A `run_sql` call seen on the stream, in the shape its card draws. */
export function liveSqlCall(call: AgentStreamToolCall): BrahmaSqlToolCallData {
  const { sql, database } = call.arguments;
  const success = call.success ?? false;
  return {
    success,
    sql: typeof sql === 'string' ? sql : null,
    database: typeof database === 'string' ? database : 'main',
    envelope: call.result && typeof call.result === 'object' ? (call.result as BrahmaSqlToolCallData['envelope']) : null,
    errorText: call.pending || success ? null : call.error?.trim() ? call.error : 'The query failed.',
    pending: call.pending,
  };
}
