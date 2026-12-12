# Quilltap Changelog

## Recent Changes

### 4.18-dev

#### Server fixes

- Fixed: the job child no longer logs "Read after buffered write on same table" on every chat turn (#647, S8.P12). `backgroundJobs.findAbsorbers` now sees the jobs the running job has already queued, so a deduped enqueue in a job no longer warns and a second enqueue of the same key in one job reuses the first job instead of queueing a duplicate. The conversation-render read was already fixed in 4.17.0. The warning now includes the job type and still fires for every other read.
- Fixed: `TITLE_UPDATE` now reads the chat for a hand rename before it records the title check's token/cost event, so the read no longer follows a buffered write of its own. The `READ_AFTER_WRITE_EXEMPTIONS` entry that hid the warning for that read is gone. The title check, the hand-rename rule and the cost event are unchanged (#647).
- Fixed: embedding jobs no longer fail and retry to DEAD when their embedding profile's provider needs an API key and the profile has none, as after a restore into another instance (#648, S5.P17). `enqueueEmbeddingGenerate`, `enqueueEmbeddingGenerateMany` and the reindex fan-out write such a job `HELD` with one info line, and a job that finds its key gone when it runs queues itself again held and completes. "Has a key" is `resolveProfileApiKey`, so Built-in and other keyless providers are never held. Creating, importing or changing an API key, the key association sweep, and saving an embedding profile with a new key release the held jobs (`releaseEmbeddingJobsAwaitingKey`). A full reindex also removes superseded held jobs. The Tasks Queue shows them as "Waiting for an API key", and the restore summary lists the embedding profiles that need a key (`embeddingProfilesNeedingKey`).
- Fixed: the setup wizard and Quick Setup no longer store a second copy of an API key when they are run again in another tab or browser (#646, S5.P17). They now send `reuseMatching: true` on `POST /api/v1/api-keys`, which answers an active stored key of the same provider and decrypted value (`200`, `reused: true`) instead of inserting a row, so the profiles they save point at the one key. A different value still stores a new key, and a reused key is never overwritten by a later re-validation.

#### Interface fixes

- Fixed: an error toast for the Wardrobe dialog's portrait action stayed on screen after the same action was retried and succeeded (#651, S13.P12). A toast can now carry a stable id (`ToastOptions.id`, built with `toastIdFor`): showing another toast with the same id replaces it, and `dismissToast(id)` clears it. **Preview** (out of a chat) and **Generate avatar** (in a chat) each give their error toast an id, dismiss it on the next success, and replace it on a second failure.
- Fixed: on a character's physical description, each prompt's `n/max` counter was drawn above its editor, under the previous field, so it read as that field's count (#650, S13.P12). The counter is now under its own editor. The "Physical Description" group note is a paragraph, not a `<label>` with no field (`PromptFieldLabel` gained a `note` mode).
- Fixed: `/setup` and `/unlock` no longer fill the console with 503 and 423 responses on a new or locked instance (#649, S13.P12). The session read and the instance-settings read mounted at the app root now wait until `GET /api/v1/system/unlock` reports the instance ready (`resolved`, or `needs-vault-storage`), polling it every 2 seconds until then. `useUnlockStateQuery` (`lib/hooks/use-instance-ready.ts`) is now the one client query of that endpoint (the auto-lock provider and the Auto-Lock settings card read through it), and `isInstanceReadyState` is the one readiness rule (the start-up gate and the unlock page use it).

#### Docs: the 4.17 changelog moves to its own file

- The `### 4.17.0` section is now `docs/changes/CHANGELOG_V4.17.md`, unchanged. `docs/CHANGELOG.md` holds 4.18-dev only.
