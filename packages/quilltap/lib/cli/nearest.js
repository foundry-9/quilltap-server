'use strict';

/**
 * The nearest match to a mistyped word, for the parser's "Did you mean"
 * (lib/cli/args.js) and the old-spelling resolver (lib/cli/aliases.js).
 */

function editDistance(a, b) {
  const m = a.length;
  const n = b.length;
  const row = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= n; j++) {
      const tmp = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return row[n];
}

/**
 * The candidate `word` most likely meant: within an edit distance of 2, or
 * the only candidate it is a prefix of. Null when there is none.
 */
function nearest(word, candidates) {
  const w = String(word).toLowerCase();
  let best = null;
  let bestDistance = 3;
  for (const c of candidates) {
    const d = editDistance(w, c.toLowerCase());
    if (d < bestDistance) {
      best = c;
      bestDistance = d;
    }
  }
  if (best) return best;
  const prefixed = candidates.filter((c) => c.toLowerCase().startsWith(w));
  return prefixed.length === 1 ? prefixed[0] : null;
}

module.exports = { nearest, editDistance };
