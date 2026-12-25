# Release checklist: Docker Image Scan

A step brief for [/release-checklist](../commands/release-checklist.md). The coordinator's rules on commits apply. Runs in a subagent, alone, right after the **deps** step: what it fixes are dependencies too (a base image, a system package, an npm override), and they should be in place before anything is audited or tested.

**Goal:** The Docker image this release publishes carries as few known vulnerabilities as we can manage. Build the image, scan it, find where each finding comes from, and fix the ones that can be fixed.

**This step is best effort.** Advisories are published faster than anyone can keep up with, and many have no fix yet. Fix what has a fix, write down what is left and why, and move on. Nothing found here blocks the release by itself, and the step never stops the walk: a finding that looks serious and cannot be fixed goes in the report for the human.

## Steps

1. **Is Docker here?**
   ```bash
   docker version --format '{{.Server.Version}}'
   docker scout version
   ```
   With no Docker daemon (a cloud session, Docker Desktop not running) or no `docker scout`, report the step as **skipped**, with the reason, and stop. Do not install a scanner and do not start Docker.

2. **Build the image from this tree**, with fresh base images and an SBOM, as the release workflow does:
   ```bash
   docker buildx build --pull --target production --sbom=true --provenance=mode=max \
     -t quilltap-scan:local --load .
   ```
   A cold build takes ten minutes or more; run it in the background. `--pull` matters: a stale local copy of `node:24-bookworm-slim` gives an old Node, and findings the release will not have.

3. **Scan it.**
   ```bash
   docker scout cves local://quilltap-scan:local
   docker scout cves --format sarif --output <scratchpad>/scout.sarif local://quilltap-scan:local
   ```
   For each finding the SARIF file gives the package (a purl), the installed and the fixed version, and the file in the image the package was found in. Count the findings by severity before you change anything.

   The image users have today can be scanned the same way (`docker scout cves foundry9/quilltap:dev`, or `:latest`). It shows what a rebuild alone will clear, but the tree is what ships.

4. **Trace each finding to its source.** The purl and the file say which of these it is:

   | Source | How to tell | What can fix it |
   |---|---|---|
   | A Wolfi system package | `pkg:apk/wolfi/<name>` | A newer build of the package, removing the package, or another source for what it provides |
   | Node itself | `node@24.x` | A newer `node:24-bookworm-slim`, which is where the image's Node binary comes from |
   | An npm package | `pkg:npm/<name>`, under `/app/node_modules` or in the server's bundle | A newer version in range, or an `overrides` entry |
   | A library inside a prebuilt native package | `pkg:cargo/…` or `pkg:generic/…`; the file is an SBOM or a binary under `/app/node_modules/<package>/` (`@napi-rs/canvas-*`, `@img/sharp-*`, `better-sqlite3`) | Only a new release of that npm package |

   **A Wolfi package.** First ask whether the image needs it at all: the production stage installs four packages by name, and the rest come with `wolfi-base` or as dependencies. Then see which builds exist:
   ```bash
   docker run --rm cgr.dev/chainguard/wolfi-base:latest sh -c 'apk update -q; apk policy <name>'
   ```
   - The fixed version is listed: the build should have taken it (the production stage takes the versions off `/etc/apk/world` and upgrades). If the image has an older one, find out why before changing anything.
   - The fixed version is not listed, and the newest build is days old: Wolfi has not built it yet. Nothing to do; note it.
   - The fixed version is not listed, and the newest build is weeks old while upstream has released since: Wolfi has stopped building that line. Its public repository does this to older lines of a package once a newer one arrives. Take the software from somewhere that still maintains it. This is how the image came to copy Node from the official image; the comment above that `COPY` in [Dockerfile](../../Dockerfile) tells the story.

   **Node.** Compare what the official image has with what upstream has released:
   ```bash
   docker run --rm node:24-bookworm-slim node --version
   curl -fsS https://nodejs.org/dist/index.json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).find(r=>r.version.startsWith("v24.")).version))'
   ```
   If the official image is behind, it usually catches up within days: note it. If the 24 line itself no longer gets fixes, say so in the report. A new Node major is the human's decision.

   **An npm package.** `npm ls <name>` says what brings it in. The deps step has already taken the newest version every range allows, so what is left needs an `overrides` entry in the root `package.json` (on a direct dependency it must be written `"$name"`) or a new major version. Take the override if the fixed version is a patch or minor release; report a major and leave it. After an override: `npm install`, `npm run build:plugins` if a bundled plugin uses the package, `npx tsc`, and the tests of the code that uses it.

   **A library inside a prebuilt native package.** `npm view <package> version`. If we are on the newest release, it waits on upstream: note it. If a newer one exists, find out why the deps step did not take it.

5. **Fix what can be fixed**, the most direct way first: remove what the image does not need, take the fixed version, change where the software comes from.
   - `Dockerfile` and `Dockerfile.ci` have the same production stage. Change both, and keep their comments in step.
   - A finding is fixed when the vulnerable code is gone from the image. Never make one disappear any other way: no deleting an SBOM file from the image, no scanner ignore list, no exception or VEX statement.
   - No new major version of anything, and no package added to the image, without the human.
   - A change that would take more than an hour or so, or that changes how the image is built or what it contains beyond a version, goes in the report as a proposal. Do not start it.

6. **After any change, build again, scan again, and prove the image still runs.**
   ```bash
   docker run --rm -v "$PWD/.claude/release-checklist/image-smoke.js:/app/smoke.js:ro" \
     --entrypoint node quilltap-scan:local /app/smoke.js              # ends "image smoke passed"
   docker run -d --name quilltap-scan -p 127.0.0.1:<free port>:3000 quilltap-scan:local
   curl -s http://127.0.0.1:<free port>/api/health                    # "status":"healthy"
   docker exec quilltap-scan quilltap lock status                     # ACTIVE
   docker exec quilltap-scan sh -c 'which npm npx git curl perl'      # prints nothing
   docker logs quilltap-scan 2>&1 | grep -c '"level":"error"'         # 0
   docker stop quilltap-scan
   docker inspect quilltap-scan --format '{{.State.ExitCode}}'        # 0
   docker rm quilltap-scan
   ```
   [image-smoke.js](image-smoke.js) loads every native module the image ships and uses each one. The container has no volume, so it is a new instance that lives and dies with the container; no instance of the human's is involved. Never publish port 3000, which is their dev server's.

   If you changed `Dockerfile.ci`, or anything in how Node or the system packages arrive, say so plainly in the report: the coordinator may want the fuller [Docker test plan](../../docs/developer/DOCKER_TEST_PLAN.md) run before release, and the CI build of the other architecture has only been read, not run.

7. **Clean up** what you made: the `quilltap-scan` container and the `quilltap-scan:local` image. Leave every other image, container and the build cache alone.

## What is written where

Findings that are fixed are described in `docs/CHANGELOG.md` like any other fix. Findings that are left are **not** written to any tracked file: put them in `.claude/plans/image-scan-<release version>.md` (not tracked), one line each with its source and why it stays, and give the same list in your report. The ledger gets counts only.

## Report

Either "skipped", with the reason, or: the findings by severity before and after; what was fixed, how, and in which files; what is left, each with its source and the reason (waiting on Wolfi, waiting on an upstream release, needs a major version, proposal for the human); the result of the smoke test and the container checks; and whether anything changed that the Docker test plan should cover.
