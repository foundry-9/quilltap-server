/**
 * Search & Replace over projects' and groups' own records: the name, the
 * description and the standing instructions.
 *
 * Both are a slim row plus an official store, written through their
 * repository's `update`, which validates the new text (a description or an
 * instruction has a length limit) and routes it into the store's overlay
 * files. A record whose store cannot be read is not listed (`findAll` drops
 * it), so nothing is written over files that could not be read.
 *
 * @module search-replace/global/owner-records
 */

import { getRepositories } from '@/lib/repositories/factory';
import { logger } from '@/lib/logger';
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

interface OwnerKind {
  id: OwnerTargetId;
  /** "Project" / "Group", for labels. */
  noun: string;
  list(): Promise<OwnerRecord[]>;
  update(id: string, patch: Partial<Record<OwnerField, string>>): Promise<unknown>;
}

function ownerKinds(): OwnerKind[] {
  const repos = getRepositories();
  return [
    {
      id: 'groups',
      noun: 'Group',
      list: () => repos.groups.findAll(),
      update: (id, patch) => repos.groups.update(id, patch),
    },
    {
      id: 'projects',
      noun: 'Project',
      list: () => repos.projects.findAll(),
      update: (id, patch) => repos.projects.update(id, patch),
    },
  ];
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
      for (const record of await kind.list()) {
        const rewrite = planOwnerRewrite(record, run.matcher, `${kind.noun}: ${record.name}`, tally.samplesWanted);
        if (rewrite) tally.add(rewrite.occurrences, rewrite.samples);
      }
      previews.push(tally.done());
    }
    return previews;
  },

  async apply(run: ReplaceRun, wanted, report: ProgressReporter): Promise<TargetOutcome[]> {
    const outcomes: TargetOutcome[] = [];
    for (const kind of wantedKinds(wanted)) {
      const tally = new OutcomeTally(kind.id);
      // A stop leaves the kinds not yet reached at zero; the engine notes it.
      const records = run.stopRequested() ? [] : await kind.list();
      for (let i = 0; i < records.length; i++) {
        if (run.stopRequested()) break;
        const record = records[i];
        const label = `${kind.noun} "${record.name}"`;
        const rewrite = planOwnerRewrite(record, run.matcher, label, 0);
        if (rewrite) {
          try {
            await kind.update(record.id, rewrite.patch);
            // The overlay files are documents in the official store: their
            // writes re-chunk them and queue the embedding.
            const filesTouched = rewrite.patch.description !== undefined || rewrite.patch.instructions !== undefined;
            tally.changed(rewrite.occurrences, { queued: filesTouched ? 1 : 0 });
            log.debug('Replaced text in an owner record', {
              kind: kind.id,
              id: record.id,
              fields: Object.keys(rewrite.patch),
            });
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
