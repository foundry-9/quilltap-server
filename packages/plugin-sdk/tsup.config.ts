import { defineConfig } from 'tsup';

// One copy of the contract in a process: the three other entries import it by
// the package name, which is external here, so it is never inlined into them.
// `openai` is reached only by `/openai-compatible`.
export default defineConfig({
  entry: {
    index: 'src/index.ts',
    runtime: 'src/runtime/index.ts',
    'openai-compatible': 'src/openai-compatible.ts',
    testing: 'src/testing/index.ts',
  },
  format: ['cjs', 'esm'],
  dts: true,
  sourcemap: true,
  clean: true,
  splitting: false,
  treeshake: true,
  minify: false,
  external: ['@quilltap/plugin-sdk', '@quilltap/plugin-sdk/runtime', 'zod', 'openai'],
});
