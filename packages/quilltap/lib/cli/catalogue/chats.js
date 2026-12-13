'use strict';

/**
 * `quilltap chats`: list, read, search and export chats (spec 4.17 CLI
 * surface, §5.8). Every verb reads the main database read-only and works with
 * the server running or stopped.
 */

/** Which rows count (§5.8, "Which messages count"). */
const LEVEL_FLAGS = [
  { name: 'staff', type: 'boolean', summary: 'Also the Staff\'s messages and announcements' },
  { name: 'all-rows', type: 'boolean', summary: 'Every row: also tool results, system lines and bookkeeping events' },
  { name: 'all-swipes', type: 'boolean', summary: 'Every stored variant of a regenerated reply, not only the one the Salon shows' },
];

const LEVEL_TEXT =
  'By default only what the characters and you said counts (the rows the Salon\'s search covers); --staff adds ' +
  'the Staff\'s messages and announcements; --all-rows adds every row, tool results and bookkeeping events included. ' +
  'A regenerated reply counts once, as the variant the Salon shows (the newest); --all-swipes counts every stored variant.';

const MESSAGE_FIELDS =
  'Each message is { id, createdAt, speaker, role, kind, content }; speaker is the character\'s name, the Staff ' +
  'member\'s or announcer\'s name, or "user" for a message of yours with no character; kind is message, staff, tool ' +
  'or event.';

module.exports = [
  {
    name: 'chats',
    group: 'data',
    summary: 'List, read, search and export chats',
    details:
      'Reads the instance\'s database directly, so it works whether or not the server is running. A chat is named ' +
      'by its id or by part of its title.',
    examples: [
      'quilltap chats ls --instance Sandbox',
      'quilltap chats grep "brass key" --by-chat --instance Sandbox',
      'quilltap chats show "Sunday Coffee" --instance Sandbox',
    ],
  },
  {
    name: 'chats ls',
    summary: 'List chats, most recent first',
    grammar: '[query] [--character <name|id>] [--project <name|id>] [--type <type>] [--since <time>]',
    details:
      'Newest message first. query matches part of a title. With --json, each chat is { id, title, chatType, ' +
      'messageCount, lastMessageAt, project, participants: [{ name, controlledBy }] }.',
    args: [{ name: 'query', summary: 'Part of a chat title' }],
    flags: [
      { name: 'character', type: 'string', value: 'name|id', summary: 'Only chats this character takes part in' },
      { name: 'project', type: 'string', value: 'name|id', summary: 'Only chats in this project' },
      { name: 'type', type: 'enum', values: ['salon', 'help', 'autonomous', 'brahma', 'calliope'], value: 'salon|help|autonomous|brahma|calliope', summary: 'Only chats of this type' },
      { name: 'since', type: 'time', value: 'time', summary: 'Only chats with a message at or after this time' },
    ],
    effect: 'read',
    needsServer: 'never',
    list: true,
    output: 'ChatList',
    examples: [
      'quilltap chats ls --instance Sandbox',
      'quilltap chats ls --character Lorian --since 7d --instance Sandbox',
      'quilltap chats ls coffee --json --instance Sandbox',
    ],
    aliases: [{ spelling: 'db chats' }],
    handler: ['chats-commands', 'ls'],
  },
  {
    name: 'chats show',
    summary: 'A chat\'s participants and its latest messages',
    grammar: '<chat> [--staff | --all-rows] [--all-swipes]',
    details:
      `The 20 newest messages, printed oldest first; --limit, --offset and --all page back through the chat, and ` +
      `--limit 0 gives the chat's card alone. ${LEVEL_TEXT} With --json, data is { chat: { id, title, chatType, ` +
      `participants: [{ name, controlledBy, connectionProfile }] }, messages }. ${MESSAGE_FIELDS}`,
    args: [{ name: 'chat', required: true, summary: 'A chat id or part of its title' }],
    flags: [
      ...LEVEL_FLAGS,
      { name: 'last', type: 'integer', min: 0, value: 'n', hidden: true, summary: 'Old spelling of --limit' },
    ],
    effect: 'read',
    needsServer: 'never',
    list: true,
    defaultLimit: 20,
    output: 'ChatShow',
    examples: [
      'quilltap chats show "Sunday Coffee" --instance Sandbox',
      'quilltap chats show <chat-id> --limit 0 --json --instance Sandbox',
      'quilltap chats show "Sunday Coffee" --staff --limit 50 --instance Sandbox',
    ],
    handler: ['chats-commands', 'show'],
  },
  {
    name: 'chats grep',
    summary: 'Find the messages that contain a phrase',
    grammar: '<phrase> [--chat <chat>] [--character <name|id>] [--project <name|id>] [--since <time>] [--until <time>] [--staff | --all-rows] [--all-swipes] [--by-chat]',
    details:
      'By default this asks the message search index, as the Salon\'s search does: whole words and the start of ' +
      'words, accents ignored ("walk" finds "walking"; "cafe" finds "café"). A phrase with no word of two or more ' +
      'letters, --staff and --all-rows read the stored text instead: that is a substring match, it is slower, and ' +
      'the result carries a SCAN warning. Newest first. With --json, each hit is { chat: { id, title }, message: { ' +
      'id, createdAt, speaker, role, kind }, snippet }; with --by-chat, { chat, hits, lastHitAt }, one per chat. ' +
      LEVEL_TEXT,
    args: [{ name: 'phrase', required: true, summary: 'The words to find; quote several' }],
    flags: [
      { name: 'chat', type: 'string', value: 'chat', summary: 'Only this chat (an id or part of its title)' },
      { name: 'character', type: 'string', value: 'name|id', summary: 'Only chats this character takes part in' },
      { name: 'project', type: 'string', value: 'name|id', summary: 'Only chats in this project' },
      { name: 'since', type: 'time', value: 'time', summary: 'Only messages at or after this time' },
      { name: 'until', type: 'time', value: 'time', summary: 'Only messages at or before this time' },
      ...LEVEL_FLAGS,
      { name: 'by-chat', type: 'boolean', summary: 'One row per chat, with its number of hits' },
    ],
    effect: 'read',
    needsServer: 'never',
    list: true,
    output: 'ChatGrepHits',
    examples: [
      'quilltap chats grep "brass key" --instance Sandbox',
      'quilltap chats grep chronometer --by-chat --json --instance Sandbox',
      'quilltap chats grep "lantern" --character Riya --since yesterday --instance Sandbox',
    ],
    handler: ['chats-commands', 'grep'],
  },
  {
    name: 'chats export',
    summary: 'A whole chat as Markdown, plain text or JSON',
    grammar: '<chat> [--format md|txt|json] [--out <file>] [--staff | --all-rows] [--all-swipes]',
    details:
      `Every message, oldest first, never cut. Printed on stdout, or written to --out (which writes a file, so ` +
      `--read-only refuses it). With --json, data is the "chats show" object holding every message; with --out it ` +
      `is { out, format, bytes, messages }. --format md is a plain dump of those messages with their stored times; ` +
      `it is not the Salon's Export Markdown, which picks its own messages, shows one swipe of each and uses the ` +
      `chat's story time, so the two files differ. ${LEVEL_TEXT}`,
    args: [{ name: 'chat', required: true, summary: 'A chat id or part of its title' }],
    flags: [
      { name: 'format', type: 'enum', values: ['md', 'txt', 'json'], value: 'md|txt|json', summary: 'The transcript\'s form (default md)' },
      // Not an input of `quilltap mcp`: it takes a host path.
      { name: 'out', type: 'string', value: 'file', complete: 'file', mcp: false, summary: 'Write it to this file' },
      ...LEVEL_FLAGS,
    ],
    effect: 'read',
    raises: { out: 'write' },
    needsServer: 'never',
    output: 'ChatExport',
    examples: [
      'quilltap chats export "Sunday Coffee" --instance Sandbox',
      'quilltap chats export "Sunday Coffee" --format txt --out coffee.txt --instance Sandbox',
    ],
    handler: ['chats-commands', 'export'],
  },
];
