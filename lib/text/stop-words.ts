/**
 * The one list of English stop words a search query ignores.
 *
 * Refactor 4.17 first-party plugins spec §5.11. Keyword fallback search
 * (`extractSearchTerms`, `lib/embedding/embedding-service.ts`) and the
 * Commonplace Book's text recall (`significantQueryWords`,
 * `lib/memory/recall/gather.ts`) both read it. It is the built-in embeddings
 * plugin's `STOP_WORDS` (`plugins/dist/qtap-plugin-builtin-embeddings/
 * porter-stemmer.ts`) word for word. The plugin keeps its own copy, because
 * that list fixes the vocabulary of every stored built-in vector and must
 * never change by accident; `__tests__/unit/lib/text/stop-words.test.ts` holds
 * the two sets equal, so a change to either fails.
 *
 * Proper-noun detection in `lib/memory/admission/novel-details.ts` keeps its
 * own list: it filters capitalised words, a different job.
 *
 * Pure and client-safe.
 */

export const QUERY_STOP_WORDS: ReadonlySet<string> = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'if', 'then', 'else', 'when',
  'at', 'by', 'for', 'with', 'about', 'against', 'between', 'into',
  'through', 'during', 'before', 'after', 'above', 'below', 'to', 'from',
  'up', 'down', 'in', 'out', 'on', 'off', 'over', 'under', 'again',
  'further', 'once', 'here', 'there', 'where', 'why', 'how', 'all',
  'each', 'few', 'more', 'most', 'other', 'some', 'such', 'no', 'nor',
  'not', 'only', 'own', 'same', 'so', 'than', 'too', 'very', 's', 't',
  'can', 'will', 'just', 'don', 'should', 'now', 'i', 'me', 'my',
  'myself', 'we', 'our', 'ours', 'ourselves', 'you', 'your', 'yours',
  'yourself', 'yourselves', 'he', 'him', 'his', 'himself', 'she', 'her',
  'hers', 'herself', 'it', 'its', 'itself', 'they', 'them', 'their',
  'theirs', 'themselves', 'what', 'which', 'who', 'whom', 'this', 'that',
  'these', 'those', 'am', 'is', 'are', 'was', 'were', 'be', 'been',
  'being', 'have', 'has', 'had', 'having', 'do', 'does', 'did', 'doing',
  'would', 'could', 'ought', 'of', 'as',
])
