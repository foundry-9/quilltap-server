#!/usr/bin/env node
// Fails when a tracked file holds a merge-conflict marker. A marker that
// survives a merge still parses as prose in Markdown, so nothing else catches
// it there. Run by `npm run lint`.
import { execFileSync } from 'node:child_process';

let found = '';
try {
  found = execFileSync(
    'git',
    ['grep', '-n', '-I', '-E', '^(<<<<<<< |>>>>>>> |=======$)', '--', '.', ':!scripts/check-conflict-markers.mjs', ':!*.snap', ':!*.rst'],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
} catch (error) {
  // git grep exits 1 when nothing matches.
  if (error.status !== 1) throw error;
}

// A row of seven equals signs alone is also a Setext heading underline, so it
// counts only beside an opening or closing marker in the same file.
const byFile = new Map();
for (const line of found.split('\n').filter(Boolean)) {
  const [file, , ...rest] = line.split(':');
  const text = rest.join(':');
  const entry = byFile.get(file) ?? { sides: 0, lines: [] };
  if (!text.startsWith('=======')) entry.sides += 1;
  entry.lines.push(line);
  byFile.set(file, entry);
}
const bad = [...byFile.values()].filter((entry) => entry.sides > 0).flatMap((entry) => entry.lines);

if (bad.length > 0) {
  console.error('check-conflict-markers: merge-conflict markers left in tracked files:');
  for (const line of bad) console.error(`  ${line.slice(0, 160)}`);
  process.exit(1);
}
console.log('check-conflict-markers: no merge-conflict markers in tracked files.');
