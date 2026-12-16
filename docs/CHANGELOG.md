# Quilltap Changelog

## Recent Changes

### 4.19.1

#### Release process

- CI on `bugfix` no longer fails after a release. Starting a new version line (`4.19.1-bugfix.0`) changes the version the build stamps into every bundled plugin, but the release steps did not rebuild the bundles, so lint's stale-bundle check and four plugin version tests failed on every push. `/tag-for-release` now runs `npm run build:plugins` with each new-line stamp and commits `plugins/dist`, and says how to resolve `plugins/dist` when a bugfix release merges back into main. The bundles are rebuilt for 4.19.1.

#### Docs

- The `### 4.19.0` section is now `docs/changes/CHANGELOG_V4.19.md`, unchanged, the same file as on `main`. `docs/CHANGELOG.md` holds 4.19.1 only.
