# Quilltap Changelog

## Recent Changes

### 4.18-dev

#### Server fixes

- Fixed: the job child no longer logs "Read after buffered write on same table" on every chat turn (#647, S8.P12). `backgroundJobs.findAbsorbers` now sees the jobs the running job has already queued, so a deduped enqueue in a job no longer warns and a second enqueue of the same key in one job reuses the first job instead of queueing a duplicate. The conversation-render read was already fixed in 4.17.0. The warning now includes the job type and still fires for every other read.
- Fixed: `TITLE_UPDATE` now reads the chat for a hand rename before it records the title check's token/cost event, so the read no longer follows a buffered write of its own. The `READ_AFTER_WRITE_EXEMPTIONS` entry that hid the warning for that read is gone. The title check, the hand-rename rule and the cost event are unchanged (#647).

#### Docs: the 4.17 changelog moves to its own file

- The `### 4.17.0` section is now `docs/changes/CHANGELOG_V4.17.md`, unchanged. `docs/CHANGELOG.md` holds 4.18-dev only.
