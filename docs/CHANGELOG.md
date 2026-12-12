# Quilltap Changelog

## Recent Changes

### 4.18-dev

#### Server fixes

- Fixed: the job child no longer logs "Read after buffered write on same table" on every chat turn (#647, S8.P12). `backgroundJobs.findAbsorbers` now sees the jobs the running job has already queued, so a deduped enqueue in a job no longer warns and a second enqueue of the same key in one job reuses the first job instead of queueing a duplicate. `chats.findById` in `TITLE_UPDATE` after the title event's `chats.addMessage` is listed as an exemption, with its reason, in `READ_AFTER_WRITE_EXEMPTIONS`. The conversation-render read was already fixed in 4.17.0. The warning now includes the job type and still fires for every other read.

#### Docs: the 4.17 changelog moves to its own file

- The `### 4.17.0` section is now `docs/changes/CHANGELOG_V4.17.md`, unchanged. `docs/CHANGELOG.md` holds 4.18-dev only.
