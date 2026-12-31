/**
 * The catalogue of what the Library's Search & Replace can rewrite.
 *
 * Pure data: no Node built-ins, safe on the client. The tool's page draws its
 * list of classes from it, the API validates a request's `targets` against it,
 * and the server maps every id to the code that scans and rewrites that class
 * (`lib/search-replace/global/registry.ts`, a total record, so an id without an
 * implementation does not compile).
 *
 * Adding a class is one entry here and one implementation there.
 *
 * `reembed` says what happens to embeddings when a class is rewritten, and it
 * is a statement about the write door each class goes through, not a wish:
 *
 *  - `immediate`: the record is embedded again before it is written, and a
 *    record that cannot be embedded is left unchanged (memories).
 *  - `queued`: the write itself re-chunks the text and queues embedding jobs
 *    (documents in a store), or the tool queues a fresh render of the
 *    conversation archive (messages).
 *  - `none`: nothing embedded is derived from the text.
 *
 * @module search-replace/targets
 */

export type ReembedMode = 'immediate' | 'queued' | 'none';

export const REPLACE_TARGET_GROUPS = [
  { id: 'conversations', label: 'Conversations' },
  { id: 'memory', label: 'Memory' },
  { id: 'cast', label: 'Characters & Groups' },
  { id: 'library', label: 'Library' },
  { id: 'objects', label: 'Objects' },
] as const;

export type ReplaceTargetGroupId = (typeof REPLACE_TARGET_GROUPS)[number]['id'];

export interface ReplaceTargetDefinition<Id extends string = string> {
  id: Id;
  group: ReplaceTargetGroupId;
  /** The class's name in the list. */
  label: string;
  /** One sentence on what the class covers. */
  description: string;
  /** Singular and plural of one record of the class, for counts. */
  noun: readonly [string, string];
  reembed: ReembedMode;
  /** One sentence on what becomes of the embeddings. */
  reembedNote: string;
}

export const REPLACE_TARGETS = [
  {
    id: 'messages',
    group: 'conversations',
    label: 'Messages',
    description:
      'What you and your characters have said, in every conversation, alternate takes included.',
    noun: ['message', 'messages'],
    reembed: 'queued',
    reembedNote:
      'Each conversation touched is rendered afresh for the archive and re-embedded in the background.',
  },
  {
    id: 'staff-messages',
    group: 'conversations',
    label: 'Staff announcements',
    description:
      'Lines posted by the staff: the Host’s comings and goings, the Librarian’s summaries, Aurora’s notes on dress, and the rest of the household.',
    noun: ['announcement', 'announcements'],
    reembed: 'queued',
    reembedNote:
      'Each conversation touched is rendered afresh for the archive and re-embedded in the background.',
  },
  {
    id: 'chat-titles',
    group: 'conversations',
    label: 'Conversation titles',
    description: 'The names on the conversations themselves.',
    noun: ['title', 'titles'],
    reembed: 'none',
    reembedNote: 'Titles carry no embeddings.',
  },
  {
    id: 'summaries',
    group: 'conversations',
    label: 'Running summaries',
    description:
      'The standing précis each long conversation keeps of itself, and the copy filed in every participant’s vault.',
    noun: ['summary', 'summaries'],
    reembed: 'queued',
    reembedNote: 'The copy in each vault is rewritten, re-chunked and queued for embedding.',
  },
  {
    id: 'memories',
    group: 'memory',
    label: 'Memories',
    description: 'Every character’s Commonplace Book: the memory, its summary and its keywords.',
    noun: ['memory', 'memories'],
    reembed: 'immediate',
    reembedNote:
      'Each memory is embedded anew as it is rewritten. One that cannot be embedded is left exactly as it was.',
  },
  {
    id: 'characters',
    group: 'cast',
    label: 'Characters',
    description:
      'Names, aliases, titles, identities, descriptions, manifestos, personalities, first messages, example dialogues, physical descriptions, system prompts and scenarios. Archived characters are left to their rest.',
    noun: ['character', 'characters'],
    reembed: 'queued',
    reembedNote: 'The files in each character’s vault are re-chunked and queued for embedding.',
  },
  {
    id: 'groups',
    group: 'cast',
    label: 'Groups',
    description: 'Group names, descriptions and standing instructions.',
    noun: ['group', 'groups'],
    reembed: 'queued',
    reembedNote: 'The group’s own files are re-chunked and queued for embedding.',
  },
  {
    id: 'projects',
    group: 'library',
    label: 'Projects',
    description: 'Project names, descriptions and standing instructions.',
    noun: ['project', 'projects'],
    reembed: 'queued',
    reembedNote: 'The project’s own files are re-chunked and queued for embedding.',
  },
  {
    id: 'documents',
    group: 'library',
    label: 'Documents',
    description:
      'Text documents in every store of the Scriptorium that is not frozen: project files, knowledge, notes and the like.',
    noun: ['document', 'documents'],
    reembed: 'queued',
    reembedNote: 'Each document rewritten is re-chunked and queued for embedding.',
  },
  {
    id: 'scenarios',
    group: 'library',
    label: 'Scenarios',
    description:
      'Scenarios kept for general use, for a project or for a group. A character’s own scenarios go with the character.',
    noun: ['scenario', 'scenarios'],
    reembed: 'queued',
    reembedNote: 'Each scenario rewritten is re-chunked and queued for embedding.',
  },
  {
    id: 'mail',
    group: 'library',
    label: 'Letters',
    description: 'The post your characters have sent one another.',
    noun: ['letter', 'letters'],
    reembed: 'queued',
    reembedNote: 'Each letter rewritten is re-chunked and queued for embedding.',
  },
  {
    id: 'atlas',
    group: 'objects',
    label: 'The Atlas',
    description: 'Atlas entries: names, aliases, knowledge and picture prompts.',
    noun: ['entry', 'entries'],
    reembed: 'queued',
    reembedNote: 'Each entry rewritten is re-chunked and queued for embedding.',
  },
  {
    id: 'wardrobe',
    group: 'objects',
    label: 'Wardrobe',
    description: 'Garments and outfits: titles, descriptions and picture prompts.',
    noun: ['item', 'items'],
    reembed: 'queued',
    reembedNote: 'Each item rewritten is re-chunked and queued for embedding.',
  },
  {
    id: 'inventory',
    group: 'objects',
    label: 'Inventory',
    description: 'The objects your characters carry, or might pick up.',
    noun: ['object', 'objects'],
    reembed: 'queued',
    reembedNote: 'Each object rewritten is re-chunked and queued for embedding.',
  },
  {
    id: 'disguises',
    group: 'objects',
    label: 'Disguises',
    description: 'The faces your characters may wear for an evening.',
    noun: ['disguise', 'disguises'],
    reembed: 'none',
    reembedNote: 'Disguises are never embedded.',
  },
] as const satisfies readonly ReplaceTargetDefinition[];

export type ReplaceTargetId = (typeof REPLACE_TARGETS)[number]['id'];

/** Every class id, in list order. */
export const REPLACE_TARGET_IDS = REPLACE_TARGETS.map((target) => target.id) as [
  ReplaceTargetId,
  ...ReplaceTargetId[],
];

const TARGETS_BY_ID = new Map<string, ReplaceTargetDefinition<ReplaceTargetId>>(
  REPLACE_TARGETS.map((target) => [target.id, target]),
);

export function findReplaceTarget(id: string): ReplaceTargetDefinition<ReplaceTargetId> | undefined {
  return TARGETS_BY_ID.get(id);
}

/** "1 message" / "12 messages" for a class. */
export function countOfTarget(id: ReplaceTargetId, count: number): string {
  const noun = TARGETS_BY_ID.get(id)?.noun ?? ['record', 'records'];
  return `${count.toLocaleString('en-US')} ${count === 1 ? noun[0] : noun[1]}`;
}
