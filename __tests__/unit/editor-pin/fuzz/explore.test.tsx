/**
 * The large run of the random differential test, for a person:
 *
 *   FUZZ_FROM=1 FUZZ_COUNT=50000 npx jest __tests__/unit/editor-pin/fuzz/explore.test.tsx
 *   FUZZ_SEED=4711 npx jest __tests__/unit/editor-pin/fuzz/explore.test.tsx     (one seed, written out in full)
 *
 *   FUZZ_CASE='{"md":"a b","actions":[…]}' npx jest …                         (a sequence written by hand)
 *
 * Without those variables it does nothing, so the ordinary suites do not pay
 * for it. It writes every difference to `FUZZ_OUT` (default
 * `fuzz-differences.txt` in the system's temporary directory) and fails when
 * there is one.
 */

import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { generate } from "../../../../web/src/app/editor/pin/fuzz-model";
import { standInForTheBrowser } from "../react-driver";

import { report, runSequence } from "./differential";

const one = process.env.FUZZ_SEED;
const from = Number(process.env.FUZZ_FROM ?? one ?? 0);
const count = one ? 1 : Number(process.env.FUZZ_COUNT ?? 0);
const out = process.env.FUZZ_OUT ?? join(tmpdir(), "fuzz-differences.txt");

describe("the random differential test, at large", () => {
  beforeAll(standInForTheBrowser);

  const run = count > 0 ? it : it.skip;
  run(
    `runs ${count} sequence(s) from seed ${from}`,
    async () => {
      const differences: string[] = [];
      let reactThrew = 0;
      let departed = 0;
      let steps = 0;
      for (let seed = from; seed < from + count; seed++) {
        const written = process.env.FUZZ_CASE;
        const result = await runSequence(
          written ? { seed, ...JSON.parse(written) } : generate(seed),
        );
        steps += result.steps.length;
        if (result.reactThrewAt !== -1) reactThrew += 1;
        if (result.departed) departed += 1;
        if (result.differsAt !== -1) differences.push(report(result));
        else if (one) differences.push(report(result));
      }
      const summary = `${count} sequences, ${steps} steps compared, ${differences.length} differ, ${departed} met a declared rule, React threw in ${reactThrew}`;
      writeFileSync(out, `${summary}\n\n${differences.join("\n\n")}\n`);
      // eslint-disable-next-line no-console
      console.log(`${summary}\n(written to ${out})`);
      if (!one) expect(differences.length).toBe(0);
    },
    24 * 60 * 60 * 1000,
  );
});
