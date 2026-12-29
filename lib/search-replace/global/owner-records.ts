/**
 * Search & Replace over projects' and groups' own records: the name, the
 * description and the standing instructions.
 *
 * Both are a slim row plus an official store, written through their
 * repository's `update`, which validates the new text (a description or an
 * instruction has a length limit) and routes it into the store's overlay
 * files. The records are read strictly (`readOwnedGroups` /
 * `readOwnedProjects` with `strict`): a failed table read throws, and the
 * engine notes the class as not rewritten. A record whose store cannot be
 * read is left alone, so nothing is written over files that could not be
 * read, and is reported (a note in the preview, a failure in the result)
 * rather than silently skipped.
 *
 * @module search-replace/global/owner-records
 */

import { getRepositories } from '@/lib/repositories/factory';
import { logger } from '@/lib/logger';
import { readOwnedGroups, readOwnedProjects } from '@/lib/backup/owned-rows';
import { yieldToEventLoop } from '@/lib/utils/sleep';
import type { TextMatcher } from '../text-matcher';
import type { ReplaceTargetId } from '../targets';
import type { ReplaceSample, TargetOutcome, TargetPreview } from '../types';
import {
  errorText,
  OutcomeTally,
  PreviewTally,
  type ProgressReporter,
  type ReplaceRun,
  type ReplaceTargetHandler,
} from './handler';

const log = logger.child({ module: 'search-replace:global:owner-records' });

type OwnerTargetId = 'groups' | 'projects';

const IDS = ['groups', 'projects'] as const satisfies readonly OwnerTargetId[];

const FIELDS = ['name', 'description', 'instructions'] as const;
type OwnerField = (typeof FIELDS)[number];

/** The text of a project or group that a replace covers. */
interface OwnerRecord {
  id: string;
  name: string;
  description?: string | null;
  instructions?: string | null;
}

interface OwnerListing {
  /** Records whose store was read: the ones a replace may rewrite. */
  records: OwnerRecord[];
  /** Records whose store could not be read: left alone and reported. */
  unreadable: OwnerRecord[];
}

interface OwnerKind {
  id: OwnerTargetId;
  /** "Project" / "Group", for labels. */
  noun: string;
  list(): Promise<OwnerListing>;
  /** One record as it stands now; null when it is gone. Throws when its store cannot be read. */
  read(id: string): Promise<OwnerRecord | null>;
  /** Null when the record has gone. */
  update(id: string, patch: Partial<Record<OwnerField, string>>): Promise<unknown>;
}

/** Split the strict owned-rows read into readable records and unreadable ones. */
function splitOwned(owned: { rows: OwnerRecord[]; unreadable: string[] }, kind: OwnerTargetId): OwnerListing {
  const unreadableIds = new Set(owned.unreadable);
  const listing: OwnerListing = { records: [], unreadable: [] };
  for (const row of owned.rows) {
    (unreadableIds.has(row.id) ? listing.unreadable : listing.records).push(row);
  }
  log.debug('Listed owner records', { kind, records: listing.records.length, unreadable: listing.unreadable.length });
  return listing;
}

function ownerKinds(): OwnerKind[] {
  const repos = getRepositories();
  return [
    {
      id: 'groups',
      noun: 'Group',
      list: async () => splitOwned(await readOwnedGroups({ strict: true }), 'groups'),
      read: (id) => repos.groups.findById(id),
      update: (id, patch) => repos.groups.update(id, patch),
    },
    {
      id: 'projects',
      noun: 'Project',
      list: async () => splitOwned(await readOwnedProjects({ strict: true }), 'projects'),
      read: (id) => repos.projects.findById(id),
      update: (id, patch) => repos.projects.update(id, patch),
    },
  ];
}

function unreadableNote(noun: string, count: number): string {
  return `${count} ${noun.toLowerCase()}${count === 1 ? '' : 's'} could not be read and ${count === 1 ? 'was' : 'were'} not searched.`;
}

interface OwnerRewrite {
  patch: Partial<Record<OwnerField, string>>;
  occurrences: number;
  samples: ReplaceSample[];
}

function planOwnerRewrite(
  record: OwnerRecord,
  matcher: TextMatcher,
  location: string,
  sampleLimit: number,
): OwnerRewrite | null {
  const rewrite: OwnerRewrite = { patch: {}, occurrences: 0, samples: [] };
  for (const field of FIELDS) {
    const text = record[field];
    if (typeof text !== 'string') continue;
    const replaced = matcher.replace(text);
    if (replaced.count === 0) continue;
    rewrite.patch[field] = replaced.text;
    rewrite.occurrences += replaced.count;
    for (const excerpt of matcher.excerpts(text, sampleLimit - rewrite.samples.length)) {
      rewrite.samples.push({ location, field, excerpt });
    }
  }
  return rewrite.occurrences > 0 ? rewrite : null;
}

function wantedKinds(wanted: ReadonlySet<ReplaceTargetId>): OwnerKind[] {
  return ownerKinds().filter((kind) => wanted.has(kind.id));
}

export const ownerRecordsHandler: ReplaceTargetHandler<OwnerTargetId> = {
  ids: IDS,

  async scan(run: ReplaceRun, wanted): Promise<TargetPreview[]> {
    const previews: TargetPreview[] = [];
    for (const kind of wantedKinds(wanted)) {
      const tally = new PreviewTally(kind.id);
      const { records, unreadable } = await kind.list();
      for (const record of records) {
        await yieldToEventLoop();
        const rewrite = planOwnerRewrite(record, run.matcher, `${kind.noun}: ${record.name}`, tally.samplesWanted);
        if (rewrite) tally.add(rewrite.occurrences, rewrite.samples);
      }
      if (unreadable.length > 0) tally.note(unreadableNote(kind.noun, unreadable.length));
      previews.push(tally.done());
    }
    return previews;
  },

  async apply(run: ReplaceRun, wanted, report: ProgressReporter): Promise<TargetOutcome[]> {
    const outcomes: TargetOutcome[] = [];
    for (const kind of wantedKinds(wanted)) {
      const tally = new OutcomeTally(kind.id);
      // A stop leaves the kinds not yet reached at zero; the engine notes it.
      const { records, unreadable } = run.stopRequested() ? { records: [], unreadable: [] } : await kind.list();
      for (const record of unreadable) {
        tally.fail(`${kind.noun} "${record.name}": its store could not be read, so it was left unchanged`);
        log.warn('Owner record left out of a replace: its store could not be read', { kind: kind.id, id: record.id });
      }
      for (let i = 0; i < records.length; i++) {
        // As in the messages pass: synchronous writes, so give the server a
        // turn (and a Stop request a way in) before each record.
        await yieldToEventLoop();
        if (run.stopRequested()) {
          log.debug('Stopped before the next owner record', { kind: kind.id, done: i, records: records.length });
          break;
        }
        const record = records[i];
        const label = `${kind.noun} "${record.name}"`;
        if (planOwnerRewrite(record, run.matcher, label, 0)) {
          try {
            // Read again: the record may have been edited or deleted since the
            // list was read.
            const current = await kind.read(record.id);
            const rewrite = current ? planOwnerRewrite(current, run.matcher, label, 0) : null;
            if (rewrite && (await kind.update(record.id, rewrite.patch)) !== null) {
              // The overlay files are documents in the official store: their
              // writes re-chunk them and queue the embedding.
              const filesTouched = rewrite.patch.description !== undefined || rewrite.patch.instructions !== undefined;
              tally.changed(rewrite.occurrences, { queued: filesTouched ? 1 : 0 });
              log.debug('Replaced text in an owner record', {
                kind: kind.id,
                id: record.id,
                fields: Object.keys(rewrite.patch),
              });
            } else {
              log.debug('Owner record has gone, or has nothing left to rewrite', { kind: kind.id, id: record.id, found: !!current });
            }
          } catch (error) {
            tally.fail(`${label}: ${errorText(error)}`);
            log.error('Could not replace text in an owner record', {
              kind: kind.id,
              id: record.id,
              error: errorText(error),
            });
          }
        }
        report(kind.id, i + 1, records.length);
      }
      outcomes.push(tally.done());
    }
    return outcomes;
  },
};
