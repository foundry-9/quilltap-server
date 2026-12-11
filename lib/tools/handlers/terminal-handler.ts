import fs from 'fs/promises';
import { ptyManager } from '@/lib/terminal/pty-manager';
import { renderTranscript, type ScreenRendering } from '@/lib/terminal/screen';
import { getRepositories } from '@/lib/repositories/factory';
import { logger } from '@/lib/logger';
import type { ToolContext } from '../registry';
import type { TerminalReadInput, TerminalReadOutput } from '../terminal-read-tool';
import type { TerminalListInput, TerminalListOutput } from '../terminal-list-tool';
import { getErrorMessage } from '@/lib/error-utils';

const moduleLogger = logger.child({ module: 'terminal-tool-handler' });

export class TerminalToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TerminalToolError';
  }
}

const MAX_RETURN_LINES = 2000;

/** How much of an exited session's transcript is replayed through the emulator. */
const TRANSCRIPT_REPLAY_BYTES = 4 * 1024 * 1024;

/** How much of the raw byte stream `raw: true` returns. */
const RAW_RETURN_CHARS = 64 * 1024;

/** Geometry assumed for a transcript recorded before sessions stored theirs. */
const DEFAULT_COLS = 80;
const DEFAULT_ROWS = 24;

/**
 * Resolve a possibly-negative line index to a concrete in-range index.
 * Negative values count back from the last line number (last_index - abs(value)).
 */
function resolveIndex(value: number, lastIndex: number): number {
  if (value < 0) return lastIndex - Math.abs(value);
  return value;
}

interface SliceResult {
  text: string;
  count: number;
  startLine: number;
  endLine: number;
  truncated: boolean;
}

function sliceByRange(
  all: string[],
  start: number | undefined,
  end: number | undefined,
): SliceResult {
  const total = all.length;
  if (total === 0) {
    return { text: '', count: 0, startLine: 0, endLine: 0, truncated: false };
  }
  const lastIndex = total - 1;
  const rawStart = start === undefined ? 0 : resolveIndex(start, lastIndex);
  const rawEnd = end === undefined ? lastIndex : resolveIndex(end, lastIndex);
  const lo = Math.max(0, Math.min(rawStart, rawEnd));
  const hi = Math.min(lastIndex, Math.max(rawStart, rawEnd));
  let truncated = false;
  let effectiveHi = hi;
  if (hi - lo + 1 > MAX_RETURN_LINES) {
    effectiveHi = lo + MAX_RETURN_LINES - 1;
    truncated = true;
  }
  const slice = all.slice(lo, effectiveHi + 1);
  return {
    text: slice.join('\n'),
    count: slice.length,
    startLine: lo,
    endLine: effectiveHi,
    truncated,
  };
}

function tailByCount(all: string[], n: number): SliceResult {
  const total = all.length;
  if (total === 0) {
    return { text: '', count: 0, startLine: 0, endLine: 0, truncated: false };
  }
  const cap = Math.min(n, MAX_RETURN_LINES);
  const lo = Math.max(0, total - cap);
  const hi = total - 1;
  const slice = all.slice(lo, hi + 1);
  return {
    text: slice.join('\n'),
    count: slice.length,
    startLine: lo,
    endLine: hi,
    truncated: lo > 0,
  };
}

async function tailFile(path: string, maxBytes: number): Promise<string> {
  const fh = await fs.open(path, 'r');
  try {
    const stat = await fh.stat();
    const start = Math.max(0, stat.size - maxBytes);
    const buf = Buffer.alloc(stat.size - start);
    await fh.read(buf, 0, buf.length, start);
    return buf.toString('utf8');
  } finally {
    await fh.close();
  }
}

export async function executeTerminalReadTool(
  input: TerminalReadInput,
  ctx: ToolContext,
): Promise<TerminalReadOutput> {
  if (!ctx.chatId) {
    throw new TerminalToolError('No chat context available');
  }

  const repos = getRepositories();
  const session = await repos.terminalSessions.findById(input.sessionId);

  if (!session) {
    throw new TerminalToolError(`Terminal session not found: ${input.sessionId}`);
  }

  if (session.chatId !== ctx.chatId) {
    throw new TerminalToolError('Session does not belong to this chat');
  }

  // Text is rendered through a terminal emulator, never by stripping escape
  // codes: a full-screen program (Claude Code, vim, less) draws with cursor
  // addressing that stripping turns into fragments (bug 255).
  let rendering: ScreenRendering | null = null;
  let raw = '';

  const liveSession = ptyManager.get(input.sessionId);

  if (liveSession && session.exitedAt == null) {
    rendering = await ptyManager.renderScreen(input.sessionId);
    raw = ptyManager.getRingBuffer(input.sessionId) ?? '';
  } else if (session.transcriptPath) {
    try {
      raw = await tailFile(session.transcriptPath, TRANSCRIPT_REPLAY_BYTES);
      rendering = await renderTranscript(
        raw,
        session.cols ?? DEFAULT_COLS,
        session.rows ?? DEFAULT_ROWS,
      );
    } catch (err) {
      moduleLogger.warn('Failed to read transcript file', {
        sessionId: input.sessionId,
        transcriptPath: session.transcriptPath,
        error: getErrorMessage(err),
      });
    }
  }

  const allLines = rendering?.lines ?? [];
  const totalLines = allLines.length;

  const useSlice = input.start !== undefined || input.end !== undefined;
  const result = useSlice
    ? sliceByRange(allLines, input.start, input.end)
    : tailByCount(allLines, input.lines ?? 200);

  const status = session.exitedAt == null ? 'live' : 'exited';

  moduleLogger.debug('Terminal read executed', {
    sessionId: input.sessionId,
    status,
    mode: useSlice ? 'slice' : 'tail',
    startLine: result.startLine,
    endLine: result.endLine,
    linesReturned: result.count,
    totalLines,
    truncated: result.truncated,
    buffer: rendering?.buffer ?? null,
    raw: input.raw === true,
  });

  const output: TerminalReadOutput = {
    sessionId: input.sessionId,
    shell: session.shell,
    cwd: session.cwd,
    status,
    exitCode: session.exitCode ?? null,
    lines: result.count,
    totalLines,
    startLine: result.startLine,
    endLine: result.endLine,
    truncated: result.truncated,
    buffer: rendering?.buffer ?? 'normal',
    scrollback: result.text,
  };

  if (input.raw === true) {
    output.rawScrollback = raw.slice(-RAW_RETURN_CHARS);
  }

  return output;
}

export async function executeTerminalListTool(
  _input: TerminalListInput,
  ctx: ToolContext,
): Promise<TerminalListOutput> {
  if (!ctx.chatId) {
    throw new TerminalToolError('No chat context available');
  }

  const repos = getRepositories();
  const sessions = await repos.terminalSessions.findByChatId(ctx.chatId);

  const output: TerminalListOutput = {
    sessions: sessions.map((session) => ({
      sessionId: session.id,
      label: session.label ?? null,
      shell: session.shell,
      cwd: session.cwd,
      startedAt: session.startedAt,
      status: session.exitedAt == null ? 'live' : 'exited',
      exitCode: session.exitCode ?? null,
    })),
  };

  moduleLogger.debug('Terminal list executed', {
    chatId: ctx.chatId,
    sessionCount: sessions.length,
  });

  return output;
}

export function formatTerminalReadResults(out: TerminalReadOutput): string {
  const statusBadge = out.status === 'live' ? '🔴 LIVE' : '⚫ EXITED';
  const exitCodeStr = out.exitCode !== null ? ` (exit code: ${out.exitCode})` : '';
  const rangeStr = out.totalLines > 0
    ? `Lines: ${out.lines} (showing ${out.startLine}–${out.endLine} of ${out.totalLines})`
    : `Lines: 0`;
  const screenStr = out.buffer === 'alternate'
    ? '\nScreen: a full-screen program has the terminal; these lines are its current screen, not scrollback.'
    : '';
  const truncationStr = out.truncated ? '\n\n[scrollback truncated — output exceeded the per-read line cap]' : '';
  const rawBlock = out.rawScrollback !== undefined
    ? `\n\nRaw (ANSI preserved):\n\`\`\`\n${out.rawScrollback}\n\`\`\``
    : '';

  return `${statusBadge}${exitCodeStr}
Shell: ${out.shell}
Working Directory: ${out.cwd}
${rangeStr}${screenStr}

\`\`\`
${out.scrollback}
\`\`\`${truncationStr}${rawBlock}`;
}

export function formatTerminalListResults(out: TerminalListOutput): string {
  if (out.sessions.length === 0) {
    return 'No terminal sessions in this chat.';
  }

  const lines = out.sessions.map((s) => {
    const statusEmoji = s.status === 'live' ? '🔴' : '⚫';
    const label = s.label ? ` "${s.label}"` : '';
    const exitStr = s.exitCode !== null ? ` [exit ${s.exitCode}]` : '';
    return `${statusEmoji} ${s.sessionId}${label} — ${s.shell} in ${s.cwd}${exitStr}`;
  });

  return `**Terminal Sessions**\n\n${lines.join('\n')}`;
}
