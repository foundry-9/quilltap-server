# Quilltap Changelog

## Recent Changes

### 4.18-dev

#### Server fixes

- Fixed: the job child no longer logs "Read after buffered write on same table" on every chat turn (#647, S8.P12). `backgroundJobs.findAbsorbers` now sees the jobs the running job has already queued, so a deduped enqueue in a job no longer warns and a second enqueue of the same key in one job reuses the first job instead of queueing a duplicate. The conversation-render read was already fixed in 4.17.0. The warning now includes the job type and still fires for every other read.
- Fixed: `TITLE_UPDATE` now reads the chat for a hand rename before it records the title check's token/cost event, so the read no longer follows a buffered write of its own. The `READ_AFTER_WRITE_EXEMPTIONS` entry that hid the warning for that read is gone. The title check, the hand-rename rule and the cost event are unchanged (#647).
- Fixed: embedding jobs no longer fail and retry to DEAD when their embedding profile's provider needs an API key and the profile has none, as after a restore into another instance (#648, S5.P17). `enqueueEmbeddingGenerate`, `enqueueEmbeddingGenerateMany` and the reindex fan-out write such a job `HELD` with one info line, and a job that finds its key gone when it runs queues itself again held and completes. "Has a key" is `resolveProfileApiKey`, so Built-in and other keyless providers are never held. Creating, importing or changing an API key, the key association sweep, and saving an embedding profile with a new key release the held jobs (`releaseEmbeddingJobsAwaitingKey`). A full reindex also removes superseded held jobs. The Tasks Queue shows them as "Waiting for an API key", and the restore summary lists the embedding profiles that need a key (`embeddingProfilesNeedingKey`).
- Fixed: the setup wizard and Quick Setup no longer store a second copy of an API key when they are run again in another tab or browser (#646, S5.P17). They now send `reuseMatching: true` on `POST /api/v1/api-keys`, which answers an active stored key of the same provider and decrypted value (`200`, `reused: true`) instead of inserting a row, so the profiles they save point at the one key. A different value still stores a new key, and a reused key is never overwritten by a later re-validation.

#### Docs: the 4.17 changelog moves to its own file

- The `### 4.17.0` section is now `docs/changes/CHANGELOG_V4.17.md`, unchanged. `docs/CHANGELOG.md` holds 4.18-dev only.
