'use strict';

/**
 * Turn a time argument typed on the command line into an ISO-8601 UTC string
 * that compares correctly against the ISO timestamps the database stores.
 *
 * Accepted forms:
 *   - an ISO date or date-time: `2026-03-01`, `2026-03-01T12:00`,
 *     `2026-03-01T12:00:00Z`, `2026-03-01T12:00:00.250+02:00`. A date alone is
 *     midnight UTC; a date-time without a zone is local time (as JavaScript
 *     reads it).
 *   - `now`, `today` (local midnight), `yesterday` (local midnight the day
 *     before).
 *   - a span back from now: a whole number and one of `m` (minutes), `h`
 *     (hours), `d` (days) or `w` (weeks), such as `30m`, `12h`, `7d`, `2w`.
 *
 * Anything else throws, with a message that names the flag and the forms.
 */

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/i;
const SPAN_RE = /^(\d+)([mhdw])$/i;
const SPAN_MS = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 7 * 86_400_000 };

const ACCEPTED_FORMS =
  'an ISO date or date-time (YYYY-MM-DD, YYYY-MM-DDTHH:MM[:SS][Z]), now, today, yesterday, ' +
  'or a span back from now such as 30m, 12h, 7d or 2w';

function localMidnight(date, daysBack) {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate() - daysBack);
  return d.toISOString();
}

/**
 * @param {string} value  what was typed
 * @param {{ now?: Date, flag?: string }} [opts]  `now` for tests; `flag` names
 *   the option in the error message
 * @returns {string} an ISO-8601 UTC timestamp
 */
function parseTimeArg(value, { now = new Date(), flag = 'time' } = {}) {
  const raw = typeof value === 'string' ? value.trim() : '';
  const fail = () => {
    throw new Error(`${flag} '${value === undefined ? '' : value}' is not a time I can read. Use ${ACCEPTED_FORMS}.`);
  };
  if (!raw) fail();

  const word = raw.toLowerCase();
  if (word === 'now') return now.toISOString();
  if (word === 'today') return localMidnight(now, 0);
  if (word === 'yesterday') return localMidnight(now, 1);

  const span = SPAN_RE.exec(raw);
  if (span) {
    const n = Number(span[1]);
    return new Date(now.getTime() - n * SPAN_MS[span[2].toLowerCase()]).toISOString();
  }

  const iso = ISO_RE.exec(raw);
  if (!iso) fail();
  const [, y, mo, d, hh, mi, ss] = iso;
  // Reject a calendar date that does not exist (2026-02-30), which some
  // parsers roll over into the next month.
  const probe = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)));
  if (
    probe.getUTCFullYear() !== Number(y) ||
    probe.getUTCMonth() !== Number(mo) - 1 ||
    probe.getUTCDate() !== Number(d)
  ) {
    fail();
  }
  if ((hh !== undefined && Number(hh) > 23) || (mi !== undefined && Number(mi) > 59) || (ss !== undefined && Number(ss) > 59)) {
    fail();
  }
  const ms = Date.parse(raw.replace(' ', 'T'));
  if (Number.isNaN(ms)) fail();
  return new Date(ms).toISOString();
}

module.exports = { parseTimeArg, ACCEPTED_FORMS };
