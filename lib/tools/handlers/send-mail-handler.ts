/**
 * Send Mail Tool Handler (The Post Office)
 *
 * Delivers a letter from the acting character into the recipient character's
 * vault `Mail/` folder. Calls the mailbox service helpers directly (no
 * `doc_*` tool dispatch). No "Sent" copy is written into the sender's vault —
 * by design, a character replies to letters it RECEIVED (which sit in its own
 * mailbox), not to letters it sent.
 *
 * All failure modes return an in-voice error string; the handler never throws
 * out to the tool executor for an expected condition.
 */

import { logger } from '@/lib/logger';
import { validateSendMailInput } from '../send-mail-tool';
import type { SendMailToolOutput } from '../send-mail-tool';
import { postalIdentityFor, resolveMailRecipient } from '@/lib/post-office/address';
import { composeAndDeliverLetter } from '@/lib/post-office/deliver';
import { getRepositories } from '@/lib/repositories/factory';
import { isStoreShut } from '@/lib/mount-index/file-op-error';
import { docStoreUriFor } from '@/lib/doc-edit/uri-producers';
import { toError } from '@/lib/error-utils';
import { toolErrorMessage } from '@/lib/tool-failure';

export type { SendMailToolOutput };

export interface SendMailToolContext {
  userId: string;
  chatId: string;
  /** The acting character (the sender). Required — only characters post mail. */
  characterId?: string | null;
  callingParticipantId?: string | null;
}

const moduleLogger = logger.child({ module: 'send-mail-handler' });

function fail(message: string): SendMailToolOutput {
  return { success: false, message, error: message };
}

export async function executeSendMailTool(
  input: unknown,
  context: SendMailToolContext,
): Promise<SendMailToolOutput> {
  try {
    const parsed = validateSendMailInput(input);
    if (!parsed) {
      return fail('A letter wants both a recipient and words; one or the other arrived missing.');
    }
    if (!context.characterId) {
      return fail('Only a character may post a letter, and no character holds this pen.');
    }

    const repos = getRepositories();
    const sender = await repos.characters.findByIdRaw(context.characterId);
    if (!sender) {
      return fail('The Post Office cannot find your own postbox; your character seems to have gone astray.');
    }
    if (sender.archivedAt) {
      return fail('That character is archived; rehydrate it to continue.');
    }

    const inReplyTo = parsed.in_reply_to ?? null;
    const target = await resolveMailRecipient(parsed.character, {
      userId: context.userId,
      chatId: context.chatId,
      sender,
      inReplyTo,
    });
    if (!target) {
      return fail('No soul by that name keeps a postbox here.');
    }
    if (target.kind === 'character' && target.character.archivedAt) {
      return fail('That recipient is archived; rehydrate them to continue.');
    }
    // Signed by the disguise the sender wears here, or answers as (D65, D66).
    const signer = await postalIdentityFor(context.chatId, sender, inReplyTo);

    // Compose + deliver via the shared Post Office service (the same path the
    // Salon "Compose Mail" action uses), so the tool and the UI stay in lockstep.
    const result = await composeAndDeliverLetter({
      sender,
      signer,
      recipient: target,
      message: parsed.message,
      inReplyTo,
    });
    if (!result.ok) {
      return fail("That letter isn't in your own postbox, so there's nothing to reply to.");
    }

    // A letter for a disguise names no postbox: the address would be its wearer's vault.
    if (target.kind === 'disguise' || result.path === null) {
      const name = target.kind === 'disguise' ? target.disguiseName : target.character.name;
      return {
        success: true,
        message: `Suparṇā has the letter in hand for ${name}.`,
        path: result.path ?? '',
      };
    }
    const recipient = target.character;

    // The confirmation describes the RECIPIENT's postbox, so address it with
    // the recipient store's qtap:// URI (its name, UUID fallback if ambiguous)
    // — never qtap://self/, which would name the sender's own vault. Falls back
    // to the raw path if the recipient's vault mount can't be resolved.
    let postboxRef = result.path;
    try {
      const recipientMountId = recipient.characterDocumentMountPointId;
      if (recipientMountId) {
        const mp = await getRepositories().docMountPoints.findById(recipientMountId);
        if (mp) {
          const uri = await docStoreUriFor({
            mountPointId: mp.id,
            mountPointName: mp.name,
            relativePath: result.path,
          });
          if (uri) postboxRef = uri;
        }
      }
    } catch {
      // Keep the raw path if anything goes sideways resolving the recipient vault.
    }

    return {
      success: true,
      message: `Suparṇā has the letter in hand and is already winging it to ${recipient.name}. It will rest in their postbox at ${postboxRef}.`,
      path: result.path,
    };
  } catch (error) {
    if (isStoreShut(error)) {
      // The recipient's vault, whose name is not the sender's to know.
      moduleLogger.debug('send_mail: the postbox takes no letter right now', { chatId: context.chatId, error: error.message });
      return fail('The letter could not be delivered: that postbox takes no letters right now. Nothing was sent. Do not send it again in this turn.');
    }
    const msg = toolErrorMessage(error, 'Unexpected error in send_mail handler');
    moduleLogger.error(
      'send_mail handler threw unexpectedly',
      { chatId: context.chatId },
      toError(error),
    );
    return fail(`The Post Office stumbled and the letter went unsent — ${msg}`);
  }
}

export function formatSendMailResults(output: SendMailToolOutput): string {
  return output.success ? output.message : output.error || output.message;
}
