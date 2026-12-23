# L25 — The setup wizard in Settings: what the census still lists, and why

Each line is one the census prints for L25 (`npx tsx scripts/port-census.ts L25`), with its reason (spec 2 §5.9).

- `hook: qt-badge-secondary` — the provider tile, ported by A5 as `web/src/app/startup/first-run/provider-tile.ts` because Quick Setup draws it too; the census reads only this lane's folder. `web/src/app/startup/first-run/provider-tile.spec.ts` sees the hook, and the steps here draw that tile.
- `string: &mdash;` — the string is assembled differently but reads the same: each line of the summary is one string with its dashes in it, where React writes the dash as a piece of its own. `web/src/app/surfaces/settings-wizard/steps/test-confirm-step.spec.ts`, "sums up what was chosen", sees every line.
- `string: Manual &mdash;` — the same, and the same test.

## Done differently on purpose

- **Save reads the instance's profiles at the save.** React's Settings wizard uses the profiles it read when it opened, and first run's reads none. If a save is refused part way (the chat profile made, the embedding profile refused), React's second try makes the chat profile again under a name now taken, and the server refuses it. Here the second try finds what the first made and keeps it. The rule is the one Quick Setup follows (`docs/developer/rules/frontend.md`, "First-run setup has two routes and one save"), and first run's Angular step already did this before the wizard replaced it. `test-confirm-step.spec.ts`, "says why a save was refused, and a second try keeps what the first one made".

## Found in React, and kept

- **Settings starts from keys, not from profiles.** The providers ticked at the start are those with a stored API key. A provider that needs none (Ollama, an OpenAI-compatible server) is not ticked even when the default profile uses it, and its stored address is not shown: the field starts at the provider's default.
- **An unchanged model keeps the whole profile.** When the provider and model are those of the existing profile, Save writes nothing to it, so a new address or a newly stored key is accepted, reported as saved, and not used.
- **A model list is asked for once a run.** Validating a different key or address does not ask again.
- **Test All's marks outlive what they tested.** Go back, choose another model and return, and the earlier ticks and "Chat works" are still there.
- **A new embedding or image provider without a model leaves the earlier choice standing.** The card shows the new provider; Next keeps the old provider's model, and the review shows it.
- **Two quick picks of an embedding or image provider can show the first one's models** under the second, if the first answer arrives last.
- **A refused save says why twice,** once above the step and once under Test All.
- **The Built-in search configures nothing when picked by hand.** The review says "Skipped". Preloaded from an existing Built-in profile, it reads "BUILTIN" and the profile's model.
- **The words "Embedding Model", "Image Model" and the background model's "Model" are React label elements that name no field.** Here they are plain text of the same look; each field carries its own `aria-label`.
- **Next is not held by an address that was never validated** when the provider needs no key.

## For other lanes

- Nothing is left empty. `qt-provider-wizard` (`provider-wizard.ts`) is the whole wizard, for `mode="setup"` and `mode="settings"`.
