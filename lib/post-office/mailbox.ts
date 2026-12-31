/**
 * The Post Office — mailbox storage layer
 *
 * Thin, mail-specific wrappers over the mount-index document-store service
 * helpers. A character's mailbox is the root-level `Mail/` folder in that
 * character's database-backed vault; one Markdown file per letter, delivery
 * metadata in the frontmatter.
 *
 * These helpers call the service functions directly (not the `doc_*` tool
 * handlers) because both the `send_mail` handler and the Commonplace-time mail
 * check run server-side without the tool-dispatch context. Everything here but
 * {@link discardLetter} is a content read/write or a folder ensure — no
 * link/folder GC. `discardLetter` goes through `deleteDatabaseDocument`, the
 * same chokepoint `doc_delete_file` uses, whose `deleteWithGC` is buffered
 * whole in the forked child and replayed (hard-link group and file-row GC
 * included) on the parent. All of it is safe to run from the child.
 *
 * @module post-office/mailbox
 */

import { createServiceLogger } from '@/lib/logging/create-logger';
import {
  ensureFolderPath,
} from '@/lib/mount-index/folder-paths';
import {
  listDatabaseFiles,
  readDatabaseDocument,
  writeDatabaseDocument,
  deleteDatabaseDocumentIfExists,
  DatabaseStoreError,
} from '@/lib/mount-index/database-store';
import {
  FrontmatterUnreadableError,
  describeBrokenFrontmatter,
  isBrokenFrontmatter,
  readFrontmatter,
  serializeFrontmatter,
  updateFrontmatterInContent,
} from '@/lib/doc-edit/markdown-parser';
import { isStoreShut } from '@/lib/mount-index/file-op-error';
import { storeTakesWrites } from '@/lib/mount-index/store-write-guard';
import { formatDateTime } from '@/lib/format-time';
import { slugify } from '@/lib/utils/slug';
import { getErrorMessage } from '@/lib/error-utils';

const logger = createServiceLogger('PostOffice:Mailbox');

/** Root-level folder, in every character's vault, where letters are delivered. */
export const MAIL_FOLDER = 'Mail';

/**
 * Frontmatter the delivery system stamps on every letter. The sender never
 * writes any of this — `send_mail`'s `message` is body only.
 */
export interface MailFrontmatter {
  /** Sender character's display name at send time. */
  from: string;
  /** Sender's workspace character id. */
  fromCharacterId: string;
  /** ISO 8601 delivery timestamp. */
  sentAt: string;
  /** Flips true once Suparṇā has announced the letter. */
  alerted: boolean;
  /** Path of the letter being replied to (in the SENDER's mailbox), or null. */
  inReplyTo: string | null;
  /**
   * A letter addressed to a disguise and delivered to whoever wears it: the
   * disguise's id and name as addressed, and the character whose postbox took
   * it. Absent on an ordinary letter, which stays byte-identical.
   */
  forDisguiseId?: string;
  forDisguiseName?: string;
  deliveredToCharacterId?: string;
  /**
   * `false` on a letter for a disguise: no doc tool, search or shared-vault
   * read by anyone may open it and learn whose postbox takes the disguise's
   * letters. The mail tools read through this service and are unaffected.
   */
  character_read?: boolean;
}

/** A letter addressed to a disguise: who it was for. */
export interface ForDisguise {
  disguiseId: string;
  disguiseName: string;
}

/** A parsed letter: its metadata plus the body the recipient should read. */
export interface ParsedLetter {
  frontmatter: MailFrontmatter;
  body: string;
  /** What is wrong with the letter's frontmatter, when it is there and cannot be read: `frontmatter` is then only defaults. */
  brokenFrontmatter?: string;
}

/** Summary of a delivered letter, used by listings and the mail check. */
export interface DeliveredLetterSummary {
  /** The vault-relative path — also the agent-facing message id. */
  path: string;
  from: string;
  sentAt: string;
  body: string;
  alerted: boolean;
  inReplyTo: string | null;
  /** Set when the letter was addressed to a disguise the recipient wears. */
  forDisguiseName?: string;
  /** Set when the letter's frontmatter cannot be read, so whether it was announced is not known. */
  brokenFrontmatter?: string;
}

export interface DeliverLetterParams {
  recipientVaultId: string;
  /** Sender's display name. */
  fromName: string;
  /** Sender's workspace character id. */
  fromCharacterId: string;
  /** ISO 8601 send time (also the source of the filename's epoch prefix). */
  sentAt: string;
  /** The delivered body (already includes any reply preface). */
  body: string;
  /** Path of the replied-to letter in the sender's mailbox, or null. */
  inReplyTo: string | null;
  /** Set when the letter was addressed to a disguise; `recipientCharacterId` is its wearer. */
  forDisguise?: ForDisguise & { recipientCharacterId: string };
}

/** A letter's bare file name (`1718370000000-from-ariadne.md`) from its
 *  vault-relative `Mail/…` path. This is the handle characters are given. */
export function letterFileName(path: string): string {
  const prefix = `${MAIL_FOLDER}/`;
  return path.toLowerCase().startsWith(prefix.toLowerCase()) ? path.slice(prefix.length) : path;
}

/**
 * Resolve a character-supplied letter reference to its vault-relative
 * `Mail/…` path. Accepts the bare file name (the canonical handle), and — so a
 * model echoing an older instruction still lands — the `Mail/…` path or its
 * `qtap://self/Mail/…` URI. The `.md` extension is optional. Anything that
 * would escape the `Mail/` folder (sub-paths, `..`) resolves to null.
 */
export function resolveMailPath(ref: string): string | null {
  let name = ref.trim().replace(/^qtap:\/\/self\//i, '').replace(/^\/+/, '');
  const prefix = `${MAIL_FOLDER}/`;
  if (name.toLowerCase().startsWith(prefix.toLowerCase())) name = name.slice(prefix.length);
  if (!name || name.includes('/') || name.includes('\\') || name === '.' || name === '..') return null;
  if (!name.toLowerCase().endsWith('.md')) name = `${name}.md`;
  return `${MAIL_FOLDER}/${name}`;
}

/**
 * Slugify a sender's name for the filename: accents folded, lowercase, runs of
 * non-alphanumerics collapse to a single hyphen, no leading/trailing hyphen.
 * Made once per new letter; a delivered letter keeps its file name.
 */
export function slugifySenderName(name: string): string {
  return slugify(name, { fallback: 'someone' });
}

/** Compose the on-disk letter content: frontmatter + a blank line + body. */
export function composeLetterContent(frontmatter: MailFrontmatter, body: string): string {
  return `${serializeFrontmatter(frontmatter as unknown as Record<string, unknown>)}\n${body}`;
}

/** Parse a delivered letter's content into structured metadata + body. */
export function parseLetter(content: string): ParsedLetter {
  const read = readFrontmatter(content);
  const data = read.kind === 'block' ? read.data : {};
  const bodyStartOffset = read.kind === 'block' || read.kind === 'unreadable' ? read.bodyStartOffset : 0;
  const body = content.slice(bodyStartOffset).replace(/^(?:\r?\n)+/, '');
  return {
    frontmatter: {
      from: typeof data.from === 'string' ? data.from : 'Someone',
      fromCharacterId: typeof data.fromCharacterId === 'string' ? data.fromCharacterId : '',
      sentAt: typeof data.sentAt === 'string' ? data.sentAt : '',
      alerted: data.alerted === true,
      inReplyTo: typeof data.inReplyTo === 'string' ? data.inReplyTo : null,
      ...(typeof data.forDisguiseId === 'string' ? { forDisguiseId: data.forDisguiseId } : {}),
      ...(typeof data.forDisguiseName === 'string' ? { forDisguiseName: data.forDisguiseName } : {}),
      ...(typeof data.deliveredToCharacterId === 'string' ? { deliveredToCharacterId: data.deliveredToCharacterId } : {}),
    },
    body,
    ...(isBrokenFrontmatter(read) ? { brokenFrontmatter: describeBrokenFrontmatter(read) } : {}),
  };
}

/**
 * Build the quoted reply preface from an original letter's body. Body only —
 * the original's frontmatter is never quoted. Each line is prefixed `> `.
 */
export function buildReplyPreface(originalBody: string, originalSentAt: string): string {
  const when = formatDateTime(originalSentAt, { monthStyle: 'long' }) || 'an earlier date';
  const quoted = originalBody
    .split('\n')
    .map((line) => (line ? `> ${line}` : '>'))
    .join('\n');
  return `> In reply to your letter of ${when}:\n>\n${quoted}`;
}

/**
 * List the letters (files only) in a vault's `Mail/` folder. Missing or empty
 * folder → `[]`, never an error.
 */
async function listMailEntries(vaultId: string): Promise<string[]> {
  const entries = await listDatabaseFiles(vaultId, { folder: MAIL_FOLDER });
  return entries
    .filter((e) => e.kind !== 'folder' && e.relativePath.toLowerCase().endsWith('.md'))
    .map((e) => e.relativePath);
}

/**
 * Pick a non-colliding `Mail/<epoch>-from-<slug>.md` path. Two letters delivered
 * in the same millisecond from the same sender would otherwise clobber; append a
 * numeric suffix until the name is free.
 */
async function pickFreeMailPath(
  vaultId: string,
  epochMillis: number,
  fromName: string,
): Promise<string> {
  const slug = slugifySenderName(fromName);
  const existing = new Set((await listMailEntries(vaultId)).map((p) => p.toLowerCase()));
  const base = `${MAIL_FOLDER}/${epochMillis}-from-${slug}`;
  let candidate = `${base}.md`;
  let n = 2;
  while (existing.has(candidate.toLowerCase())) {
    candidate = `${base}-${n}.md`;
    n += 1;
  }
  return candidate;
}

/**
 * Deliver a letter into the recipient's `Mail/` folder. Stamps the frontmatter,
 * picks a collision-free path, ensures the folder exists, and writes the file.
 * Returns the delivered vault-relative path.
 */
export async function deliverLetter(params: DeliverLetterParams): Promise<{ path: string }> {
  const { recipientVaultId, fromName, fromCharacterId, sentAt, body, inReplyTo, forDisguise } = params;
  const epochMillis = Number.isFinite(Date.parse(sentAt)) ? Date.parse(sentAt) : 0;

  const frontmatter: MailFrontmatter = {
    from: fromName,
    fromCharacterId,
    sentAt,
    alerted: false,
    inReplyTo,
    // Only a letter for a disguise carries these; an ordinary one is unchanged.
    ...(forDisguise
      ? {
          forDisguiseId: forDisguise.disguiseId,
          forDisguiseName: forDisguise.disguiseName,
          deliveredToCharacterId: forDisguise.recipientCharacterId,
          character_read: false,
        }
      : {}),
  };

  const path = await pickFreeMailPath(recipientVaultId, epochMillis, fromName);

  // ensureFolderPath is idempotent (mkdir -p); writeDatabaseDocument also creates
  // parents, but we call it explicitly so the folder row exists even before the
  // first listing.
  await ensureFolderPath(recipientVaultId, MAIL_FOLDER);
  await writeDatabaseDocument(recipientVaultId, path, composeLetterContent(frontmatter, body));

  return { path };
}

/**
 * Read a single letter from a vault by its `Mail/…` path. Returns null if the
 * file is absent (caller decides whether that's an error).
 */
export async function readLetter(vaultId: string, path: string): Promise<ParsedLetter | null> {
  try {
    const { content } = await readDatabaseDocument(vaultId, path);
    return parseLetter(content);
  } catch (err) {
    if (err instanceof DatabaseStoreError && err.code === 'NOT_FOUND') return null;
    throw err;
  }
}

/**
 * Collect every letter in `vaultId`'s mailbox, newest-first. Used by listings.
 */
export async function listMailbox(vaultId: string): Promise<DeliveredLetterSummary[]> {
  const paths = await listMailEntries(vaultId);
  const summaries: DeliveredLetterSummary[] = [];
  for (const path of paths) {
    const letter = await readLetter(vaultId, path);
    if (!letter) continue;
    summaries.push({
      path,
      from: letter.frontmatter.from,
      sentAt: letter.frontmatter.sentAt,
      body: letter.body,
      alerted: letter.frontmatter.alerted,
      inReplyTo: letter.frontmatter.inReplyTo,
      ...(letter.frontmatter.forDisguiseName ? { forDisguiseName: letter.frontmatter.forDisguiseName } : {}),
      ...(letter.brokenFrontmatter ? { brokenFrontmatter: letter.brokenFrontmatter } : {}),
    });
  }
  return sortNewestFirst(summaries);
}

/**
 * Collect the letters that have NOT yet been announced by Suparṇā, newest-first.
 * Missing/empty mailbox → `[]`, never an error.
 *
 * A letter whose frontmatter cannot be read is left out: its mark is lost and
 * cannot be written ({@link markAlerted}), so it would be announced on every
 * turn. It stays in the mailbox and can be read. For the same reason nothing is
 * announced from a vault that is switched off or being converted; its letters
 * are once it takes the mark again.
 */
export async function collectUnalertedMail(vaultId: string): Promise<DeliveredLetterSummary[]> {
  const all = await listMailbox(vaultId);
  if (all.every((letter) => letter.alerted === true)) return [];
  if (!(await storeTakesWrites(vaultId, 'post-office.collectUnalertedMail'))) {
    logger.debug('Letters are not announced while the vault takes no write', { vaultId });
    return [];
  }
  return all.filter((letter) => {
    if (letter.brokenFrontmatter) {
      logger.warn('A letter is not announced: its frontmatter cannot be read', {
        vaultId, path: letter.path, problem: letter.brokenFrontmatter,
      });
      return false;
    }
    return letter.alerted !== true;
  });
}

/**
 * Flip a letter's `alerted` flag to true (content update; no link/folder GC, so
 * it replays safely from the forked child). No-op + warn if the letter is gone,
 * or if its frontmatter cannot be read: such a letter is never announced, and
 * reading it must not fail for want of a mark. Nor may it when the vault takes no
 * write right now. Answers whether the mark was written.
 */
export async function markAlerted(vaultId: string, path: string): Promise<boolean> {
  try {
    const { content } = await readDatabaseDocument(vaultId, path);
    const updated = updateFrontmatterInContent(content, { alerted: true });
    await writeDatabaseDocument(vaultId, path, updated);
    return true;
  } catch (err) {
    if (err instanceof DatabaseStoreError && err.code === 'NOT_FOUND') {
      logger.warn('markAlerted: letter no longer present', { vaultId, path });
      return false;
    }
    if (err instanceof FrontmatterUnreadableError) {
      logger.warn('markAlerted: the letter is left as it is; its frontmatter cannot be read', {
        vaultId, path, problem: err.problem, line: err.line,
      });
      return false;
    }
    if (isStoreShut(err)) {
      logger.debug('markAlerted: the letter is left unmarked; its vault takes no write', { vaultId, path });
      return false;
    }
    throw err;
  }
}

/**
 * The letters one turn announced to its character, owed an `alerted` flip once
 * the turn has delivered them. `buildContext` collects and announces; it never
 * marks — a provider failure or an abort before anything is persisted must
 * leave the letters unalerted so the next attempt offers them again.
 */
export interface MailAlertsOwed {
  vaultId: string;
  paths: string[];
}

/**
 * Mark a turn's announced letters `alerted`. Called only once the turn is known
 * to have reached the model and ended in something the chat keeps: a persisted
 * reply (finalizer or preserved partial), tool results saved without prose, or
 * a deliberate pass. Warn-only per letter — a mail failure never breaks a turn.
 */
export async function markMailAlertsDelivered(
  owed: MailAlertsOwed | null | undefined,
  context: { chatId: string; via: string },
): Promise<void> {
  if (!owed || owed.paths.length === 0) return;
  let marked = 0;
  for (const path of owed.paths) {
    try {
      if (await markAlerted(owed.vaultId, path)) marked++;
    } catch (err) {
      logger.warn('markMailAlertsDelivered: could not mark letter alerted', {
        chatId: context.chatId,
        vaultId: owed.vaultId,
        path,
        error: getErrorMessage(err),
      });
    }
  }
  logger.debug('Mail alerts marked delivered', {
    chatId: context.chatId,
    vaultId: owed.vaultId,
    via: context.via,
    requested: owed.paths.length,
    marked,
  });
}

/**
 * Discard a letter from a vault. Deletes through `deleteDatabaseDocument` —
 * never a raw link delete — so a hard-linked letter loses only this link, a
 * group of one is dissolved, and the file row and its content are collected
 * once no link remains. It is closed wherever it is open in Document Mode. Returns
 * false when there was no such letter.
 */
export async function discardLetter(vaultId: string, path: string): Promise<boolean> {
  // Loaded when needed: the document core reaches the job host, which releases held letters through here.
  const { deleteClosingDocuments } = await import('@/lib/documents/core');
  const deleted = await deleteClosingDocuments(
    { mountPointId: vaultId, relativePath: path }, () => deleteDatabaseDocumentIfExists(vaultId, path));
  logger.debug('Letter discarded', { vaultId, path, deleted });
  return deleted;
}

/** Sort summaries newest-first by `sentAt`, falling back to path order. */
function sortNewestFirst(letters: DeliveredLetterSummary[]): DeliveredLetterSummary[] {
  return [...letters].sort((a, b) => {
    const ta = Date.parse(a.sentAt);
    const tb = Date.parse(b.sentAt);
    if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return tb - ta;
    return b.path.localeCompare(a.path);
  });
}
