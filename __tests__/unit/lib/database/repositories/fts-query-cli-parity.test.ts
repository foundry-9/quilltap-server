/**
 * The CLI reads chat messages by the server's rules, not by copies of them
 * (refactor 4.17 CLI surface spec, §5.8 and §7 Phase 6).
 *
 * `quilltap chats show` / `chats grep` get `chatMessageVisibilitySql`, the
 * full-text query plan and the snippet builder from the CLI's generated core
 * bundle (`packages/quilltap/lib/cli-core.generated.js`, built from
 * `lib/cli-core/index.ts`). This holds the bundle to the server's modules: the
 * same SQL at every level and alias, the same plan for every query, the same
 * snippet; and the search index's eligibility is the rule's
 * `'conversation'` level, so the index triggers, the server's search and the
 * CLI read the same rows. `npm run lint` fails on a stale bundle; this fails
 * when the bundle stops carrying these exports at all.
 */

import path from 'path';

import {
  CHAT_MESSAGE_VISIBILITY_LEVELS,
  chatMessageVisibilitySql,
  type ChatMessageVisibilityLevel,
} from '@/lib/database/backends/sqlite/chat-message-visibility';
import {
  CHAT_MESSAGE_FTS_SCHEMA_STATEMENTS,
  chatMessageFtsEligibilitySql,
} from '@/lib/database/backends/sqlite/chat-message-fts';
import { buildFtsMatchExpression, tokenizeLikeUnicode61 } from '@/lib/database/repositories/fts-query';
import { createSnippet } from '@/lib/database/repositories/fts-snippet';

const cliCore = require(path.join(process.cwd(), 'packages', 'quilltap', 'lib', 'cli-core.generated.js'));

const ALIASES = ['', 'm', 'mm', 'new'];

describe('the visibility rule', () => {
  it('has three levels, narrowest first, in the server and the bundle alike', () => {
    expect(CHAT_MESSAGE_VISIBILITY_LEVELS).toEqual(['conversation', 'staff', 'all']);
    expect(cliCore.CHAT_MESSAGE_VISIBILITY_LEVELS).toEqual(CHAT_MESSAGE_VISIBILITY_LEVELS);
  });

  const CASES: Array<[ChatMessageVisibilityLevel, string]> = CHAT_MESSAGE_VISIBILITY_LEVELS.flatMap((level) =>
    ALIASES.map((alias): [ChatMessageVisibilityLevel, string] => [level, alias]),
  );

  it.each(CASES)(
    'level %s, alias "%s": the bundle gives the server\'s SQL',
    (level, alias) => {
      expect(cliCore.chatMessageVisibilitySql(alias, level)).toBe(chatMessageVisibilitySql(alias, level));
    },
  );

  it('the search index\'s eligibility is the conversation level, and the default', () => {
    for (const alias of ALIASES) {
      expect(chatMessageFtsEligibilitySql(alias)).toBe(chatMessageVisibilitySql(alias, 'conversation'));
      expect(chatMessageVisibilitySql(alias)).toBe(chatMessageVisibilitySql(alias, 'conversation'));
      expect(cliCore.chatMessageVisibilitySql(alias)).toBe(chatMessageFtsEligibilitySql(alias));
    }
  });

  it('the insert trigger is written with the conversation level', () => {
    const trigger = CHAT_MESSAGE_FTS_SCHEMA_STATEMENTS.find((sql) => sql.includes('"chat_messages_fts_ai"'));
    expect(trigger).toContain(`WHEN ${chatMessageVisibilitySql('new', 'conversation')}`);
  });

  it('each level widens the one before it', () => {
    expect(chatMessageVisibilitySql('m', 'staff')).not.toContain('"systemSender" IS NULL');
    expect(chatMessageVisibilitySql('m', 'staff')).toContain(`m."type" = 'message'`);
    expect(chatMessageVisibilitySql('m', 'all')).toBe('1 = 1');
  });

  it('refuses a level it does not know', () => {
    expect(() => chatMessageVisibilitySql('m', 'everything' as never)).toThrow(/Unknown chat message visibility level/);
  });
});

describe('the full-text query plan and the snippet', () => {
  const QUERIES = ['chronometer', 'brass key', 'walk', 'café', 'C++', 'a b', '!!!', 'Mr. Smith', '"quoted" words', '100%_done'];

  it.each(QUERIES)('%s: the bundle plans it as the server does', (query) => {
    expect(cliCore.buildFtsMatchExpression(query)).toEqual(buildFtsMatchExpression(query));
    expect(cliCore.tokenizeLikeUnicode61(query)).toEqual(tokenizeLikeUnicode61(query));
  });

  it.each([
    ['He wound the brass chronometer twice before breakfast.', 'chronometer'],
    ['The lamp room smelled of café au lait and polish, and the keeper wrote every reading down in a ledger.', 'cafe'],
    ['Nothing here matches at all, though the line runs long enough to need cutting somewhere along the way.', 'zebra'],
  ])('%s / %s: the bundle cuts the snippet the server cuts', (content, query) => {
    expect(cliCore.createSnippet(content, query, 120)).toBe(createSnippet(content, query, 120));
  });
});
