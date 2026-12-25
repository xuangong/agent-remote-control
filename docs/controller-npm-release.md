# Controller npm releases

The public package is `@orchardworks/agent-remote-controller`; its executable
remains `agent-remote-controller`. It supports macOS, Linux and native Windows.
The source workspace stays private. Always publish the generated tarball, never
the repository root or the internal workspace package.

## Operational acceptance

Follow the [routine website and Relay procedure](owner-release.md#routine-website-and-relay-deployment)
for autonomous deployments. Device changes require the [independent owner control and recovery drill](owner-release.md).
Before any deployment or device update, [verify the merged and pushed commits on
origin/main](owner-release.md#source-required-for-every-deployment-and-device-update).
For a routine release or update requested by the owner, the assistant commits,
merges, pushes and reads back `origin/main` without separate manual confirmation.
Use `--yes` only when all external steps of that command are within scope.
Escalate actual risk decisions to the owner.
Keep rollout paused without a tested driver. Publication and Relay deployment
are intermediate milestones. For ordinary releases update every eligible online Host in parallel,
catch up offline Hosts on return and verify existing Codex sessions and Team
operations independently. Preserve queued work and original IDs.
Pending delivery, acknowledgements or notification failures alone must never
block upgrade or recovery. Isolate uncertain effects without replay. Isolate recovery to the failed installation. Require final fleet verification for
operational completion.

## A self-contained package

`pnpm build:agent-remote-controller` (`scripts/build-agent-host.mjs`) installs the providers' SDK dependencies into the package with
npm on the build machine (`--omit=optional --ignore-scripts`) and lists them as `bundleDependencies`, so the tarball (about 15.5 MB)
holds its whole dependency tree and declares no optional or peer dependency. Any npm install of it asks a registry for nothing (npm's
own check for a newer npm is not awaited): a Host update with `npm install --offline`, the online install of the updater in Controllers
before 0.3.61, and first installs. The Copilot CLI's native runtime (about 300 MB per platform) is not in the package; the build also
removes the platform list from the bundled `@github/copilot` manifest so that no install reaches for it, and the Controller prepares
the runtime in its state directory ([Controller updates](controller-updates.md)). The build leaves Koffi out, an FFI binding the
Copilot SDK loads only to run the CLI inside the process, whose install script compiles from source. The build needs registry access;
the Hosts do not. `pnpm test:agent-remote-controller-package` checks that every dependency is bundled, that nothing optional, no
install script and no native binary is in the package, and that both the updater before 0.3.61 and the current one install it against
a registry that accepts requests and never answers, with an empty cache.

## GitHub release workflow

`.github/workflows/publish-controller.yml` builds and tests on GitHub-hosted Linux,
macOS and Windows runners. Windows runs the platform-specific suite and the real
installed-package lifecycle tests. The publish job waits for all three platforms and publishes the
exact Linux-built tarball using npm Trusted Publishing (OIDC) with provenance.
No long-lived npm token is needed after initial setup.

The workflow starts only through an explicit `workflow_dispatch`. Publishing a
GitHub Release, pushing commits, and creating tags do not start it. Manual
runs must target a release tag, not a branch. The tag must match the version
in `packages/agent-controller/package.json`, and its commit must be on `main` history.
Prerelease versions are deliberately excluded from this workflow.

A release is cut on `main` after the last merge's `pnpm postmerge` (README,
"Merging into main"), with one command:

```sh
pnpm release:controller 0.3.9 --summary "what changed" [--gate-passed <log>|<receipt.json>,<receipt.json>] [--yes] [--dry-run]
```

Use `--controller-only` for an authorized GitHub publication without a Relay deployment.
First verify compatibility with the deployed Relay. Separate publication does not authorize device changes.
The command omits step e entirely, keeps the release commit and scope across retries, and accepts a fresh
gate run or matching JSON receipts. It cannot take a Team drain plan. A GitHub release makes the
version discoverable to owners. It neither installs the package on Hosts nor publishes to npm.
A later deployment still compares against the deployed Relay tag.

It runs explicit steps and checks each one's precondition first; `--dry-run` prints every command and
simulates effects using local Git refs only. Preview output cannot establish current remote state or a gate pass. Progress is kept in
the git directory (`arc-release-<version>.json`), so after a failure the same command skips the
finished steps and continues at the failed one.

| Step | What it does |
| --- | --- |
| a. preconditions | On `main`, clean tree, at `origin/main` (after a fetch). |
| b. bump | Sets the version of `packages/agent-controller/package.json`, runs `pnpm install --lockfile-only`, `pnpm compatibility:update` and `pnpm compatibility:check`, and commits those three files only as `release: Controller <version> (<summary>)`. |
| c. gate | `pnpm gate:release`; `--gate-passed <log>` skips it for a gate you already ran on this commit, and `--gate-passed <receipt>,<receipt>` for gates run on two machines (below). |
| d. push | `git push origin main`. Needs `--yes` or an interactive yes. |
| e. deploy | When a Team drain plan is supplied or the Relay or the website changed since the commit production runs (see the base below), otherwise it says it is skipped. Records the current Worker version for compatibility review, builds, `wrangler deploy`, then `scripts/deploy-readiness.mjs` (deadline 480 s), then tags the deployed commit `relay-deployed-<UTC yyyymmddHHMMSS>` and pushes the tag. Needs `--yes` or yes. |
| f. release | Builds the package, checks upgrade continuity on the archive, creates the manifest (`scripts/controller-release.mjs`) and `gh release create controller-v<version>` with the four assets at the release commit. Needs `--yes` or yes. |
| g. report | Reports deployment status and leaves Host rollout and business recovery unverified. Follow [independent release control](owner-release.md). |

### Controller upgrade continuity

The verify tier runs `node scripts/controller-upgrade-continuity.mjs --workspace`
after the workspace build. The release step checks the actual archive again
before creating its manifest, including when using earlier gate receipts.
The package suite in the release workflows also runs the archive check.
On macOS and Linux a keyless installation must reconnect with the same ID,
advertise browser enrollment and managed updates, preserve its old receipt,
and accept an exclusively created test public key only after a restart.
These checks use a loopback WebSocket and require no release download.
They do not grant browser access, approve an outage or test Windows ACLs.

The historical regression is a separate Mac drill with public release downloads.
After building the workspace, run `timeout 620 node --test scripts/local/controller-upgrade-history.mjs`.
Optionally set `ARC_RELEASE_DIR` to a directory holding the original 0.3.65 tarball.
This drill expects the 0.3.66 refusal after a keyless 0.3.65 update and compares it
with a direct 0.3.70 update. In a temporary installation without a pending request
it verifies the 0.3.70 availability check before and after reloading a test key.
Reproducing the refusal alone cannot qualify a candidate. Follow
[the separate recovery procedure](team-maintenance.md#isolating-an-unresolved-0366-to-0367-update)
for an unresolved 0.3.67 request.

A Relay-only deploy (no Controller release) runs just step e on `main` at `origin/main`:
`pnpm deploy:relay [--yes] [--dry-run]`. For a first protected Team deployment, both commands require the [reviewed scope and offline checks](team-maintenance.md#offline-deployment-preflight) and `--team-drain-plan FILE`. Keep the same binding on the protected recovery build. A legacy Worker cannot restore these holds. The command also leaves the `relay-deployed-*` tag, so the next
gate does not diff against an older base.

Create the tag through the GitHub release (step f), then explicitly dispatch npm publication when requested. A manual retry uses the same tag:

```sh
gh workflow run publish-controller.yml --ref controller-v0.1.0
```

## Scoped release gate

`pnpm gate:release [--base <ref>] [--plan] [--full] [--from <tier>] [--only <tier>,...] [--browsers all|chromium|webkit] [--workers <tier>=N,...] [--serial] [--max-parallel N] [--reserve-gib N]` decides what to run from the files changed
since the commit production runs (default base: the newest `relay-deployed-*` tag, falling back to the newest `controller-v*` tag when no deployment tag exists, after `git fetch --tags origin`) and
`architecture/modules.json`, prints the plan with the reason for each tier, runs the tiers (see below for which run together), and after a failure starts nothing new, lets the
running tiers finish and prints the failed logs (`.artifacts/gate-release/<time>/<tier>.log`).
`--plan` only prints; `--full` runs every tier. After a known flake, `--from <tier>` resumes at that
tier (earlier ones print as `skipped: --from`) and `--only <tier>,<tier>` runs just those; the tier
names are `verify`, `components`, `preview-browser`, `e2e-chromium`, `e2e-webkit`, `smoke`, and any
other name is refused.

| Tier | Runs when |
| --- | --- |
| `pnpm verify` | Always. |
| `pnpm test:components`, `pnpm test:preview-browser` | The client (`agent-client`, `agent-client-web`, `agent-remote-lab`, `agent-timeline`), the protocol or a root manifest changed. These tiers render the client on builder states without a Relay or Controller. |
| `pnpm test:e2e:flows`, then `E2E_BROWSER=webkit` | Every flow when the client, protocol or a root manifest changed. After a Relay or Controller change, only the flow files whose id (`E1`, `E14b`, ...) a changed module names in its `flows` in `modules.json`; none when no flow does. A new flow file must be named by a module (a unit test checks it). The bot flows (E15, E15b, E15c, E15d) run in Chromium only (`scripts/lib/chromium-only-flows.mjs`); under `E2E_BROWSER=webkit` they are excluded, and the gate has no WebKit tier when a selection holds only them. |
| `pnpm smoke:quick` | The client, Relay or smoke harness changed. The gate starts a private instance with `ARC_LOCAL_JOURNALS=1` and `ARC_LOCAL_CODEX_ONLY=1`, then stops and removes it. The ordinary instance stays untouched. |

### Tiers that run together

Before it starts a tier, and every two seconds while one waits, the gate reads the machine: memory it can give away (free, inactive and
purgeable pages from `vm_stat`, `MemAvailable` on Linux), the macOS memory pressure level, the load average and the core count. A tier
starts when the tiers it needs have finished and its measured peak memory and CPU fit on top of what is running, after
keeping `--reserve-gib` (default 2) free for other apps and 40 percent of the cores free; at most `--max-parallel` (default 3) run at once. The measured costs are
`TIER_PROFILES` in `scripts/lib/gate-scheduler.mjs`. In practice:

- `verify` runs first and alone. Its build step rewrites the package outputs and the Workbench `dist` that every other tier reads, and
  its process-spawning unit tests failed under concurrent browser load. Routine test durations are diagnostic only.
- `components` takes as many Playwright workers (`--workers`, at most 2) as the memory and cores allow, and the e2e tiers as many Vitest
  workers (`--fileParallelism --maxWorkers`, at most 2). `e2e-chromium`, `e2e-webkit`, `components` and `preview-browser` use a free
  port or a fixed Vite port of their own and a temporary directory per stack, and run together.
- In a parallel run `components` and the e2e tiers retry a failed test once; a test that passes on its retry is listed as flaky in the log.
  Tiers beside each other produced load-induced failures that passed alone (a flow timing out at 25 s that takes 9 s, two layout specs).
  `--serial` runs without retries.
- `smoke` runs alone and last: `pnpm local up` rebuilds the Relay, the devbox and the Workbench for the local instance.
- Under memory pressure (`warn` or `critical`) or with less than the reserve available, no new tier starts until it recovers; a lone
  tier waits at most two minutes, then starts anyway. A tier's running memory is the resident size of its process tree (and, for the
  WebKit tiers, the Playwright WebKit helpers). Every decision is printed with the readings, and the summary lists each tier's peak.
- `--serial` is the old behaviour: one tier at a time, with its output on the terminal.

The regenerated compatibility digest alone changes nothing. Run the gate on the release commit
(or on `main` before it) and pass its log to `release:controller --gate-passed`, or let step c run it.

### A gate split between two machines

The Mac runs WebKit; a Linux test Host runs everything else (its Host note has the commands). `--browsers chromium` runs every part
that needs no WebKit: `verify`, `smoke`, `e2e-chromium`, and the Chromium part of `components` (`--project=*chromium*`) and of
`preview-browser` (the tests whose name does not say `webkit`); `--browsers webkit` runs only the WebKit parts, and `components:visual`:
the visual-regression scene (`visual-surfaces.spec.ts`) on chromium-desktop against its darwin baselines, which only the Mac has.
That part runs with `ARC_VISUAL_BASELINES=required` and `--update-snapshots=none`, so a missing baseline fails it instead of
skipping; the component shards leave the scene out. No other component or preview test skips on a missing platform file. `--workers
components=8,e2e-chromium=16` raises a tier's worker ceiling on a larger machine; the room the scheduler measures still decides.
`--max-cores 28` caps the cores the gate keeps busy in whole cores (the Host's load limit) instead of 60 percent of them. With
it, the preview tier runs beside the components; the flows never do, on any machine, and run before or after them. Verify runs
alone first and smoke alone last: while smoke runs nothing else starts. Each was measured on the 32-core Host (2026-12-09): browser
tiers beside verify's unit tests took the load to 43 and four Controller journal tests timed out; smoke beside the components took
M1's first screen to 307–309 ms against its 300 ms budget; the flows beside the components took the load to 36.7 and ran 144 s
instead of 68 s. Smoke fails on a failed check as well as on an error.

The smoke receipt records the Codex profile, session count and passed scenarios (M1, M2, M4 and M7).
The gate requires released Codex sessions. Mixed and missing profiles cannot certify smoke. The optional
`pnpm smoke:claude` run is separate and the release receipt makes no claim about Claude Code.
M1 keeps the existing Codex timing label and adds a separate label for the independent session.

Smoke's timing budgets (M1's first screen: 300 ms, a product target) are printed after the summary, each value next to its budget
with the share left, and a warning for any with less than 10 percent left, so a slow drift shows before it fails. Each is also compared
with the last release's timings, from that release's `timing-baseline.json` asset for this machine's platform (else its receipt on this
machine), and a rise of more than 20 ms is a warning. The release step uploads `timing-baseline.json` from the gate receipts' timings.

A passing run writes `receipt.json` beside its logs: the commit and its tree, whether the tree had uncommitted changes, the base,
the planned tiers, the parts it covers and the parts it left, the core cap it ran with, smoke's timing budgets with their headroom,
each tier's exit, time and log hash, and the machine with its Node and Playwright versions. A tier that never started fails the run, and the cut refuses a receipt
that covers a part without a result for its tier.

1. After step b, push the release commit to a branch (`git push origin HEAD:refs/heads/gate/controller-v<version>`) for testing only. After the gate passes, step d pushes the approved release commit to `main` before deployment.
2. On the Linux Host, at exactly that commit: `pnpm gate:release --browsers chromium --workers components=8,e2e-chromium=16
   --max-cores 28`.
3. On the Mac: `pnpm gate:release --browsers webkit`.
4. `pnpm release:controller <version> --summary ... --gate-passed linux.json,mac.json` refuses unless each receipt is for HEAD and its
   tree, ran on a clean tree, compares with the current release base, passed every tier it ran, both name the same planned tiers, and
   together they cover every part of the plan; it names what is missing.

The workflow never overwrites a published npm version. If publication succeeds
but the final registry check fails, inspect npm before retrying; an already
published version will be rejected. Change the package version for new releases.

## First publication

npm requires a package to exist before a trusted publisher can be configured.
If the package already exists and the account has publish permission, skip the
bootstrap publication and configure trust directly.

1. Merge and push this workflow and the package changes to `main`.
2. In npm, create a short-lived granular token with package write permission
   (publish, not stage-only), permission for the `@orchardworks` scope, and
   **Bypass two-factor authentication** enabled.
3. In the GitHub repository, open **Settings → Secrets and variables → Actions**.
   Add a repository secret named **NPM_BOOTSTRAP_TOKEN**. Paste the token there;
   do not put it in chat, source files, command arguments, or logs.
4. Create and push `controller-v0.1.0` at the intended merged commit. Run:

   ```sh
   gh workflow run publish-controller.yml --ref controller-v0.1.0 -f bootstrap=true
   ```

   Alternatively use **Actions → Publish Controller to npm → Run workflow**,
   select that tag, and enable the first-publication checkbox. Publishing a
   GitHub Release does not dispatch npm publication.
5. Once npm confirms the package exists, configure its Trusted Publisher as below.
6. Delete the GitHub bootstrap secret and revoke the temporary token in npm.
   Subsequent releases leave `bootstrap` false and use OIDC only. There is no
   automatic token fallback if OIDC fails.

## npm Trusted Publisher settings

In npm, open **Packages → @orchardworks/agent-remote-controller → Settings →
Trusted publishing**, select **GitHub Actions**, and enter:

| Field | Value |
| --- | --- |
| Organization or user | `xuangong` |
| Repository | `agent-remote-control` |
| Workflow filename | `publish-controller.yml` |
| Environment name | Leave empty |
| Allowed actions | Enable direct `npm publish` |

The npm owner is `orchardworks`; the GitHub owner is `xuangong`. These fields
identify the GitHub repository, not the npm account. Enter only the workflow
filename, without `.github/workflows/`. New trust configurations default to
staged publication, so explicitly allow direct publication for this workflow.

The workflow grants `id-token: write` only to the publish job and uses npm
11.15.0 with Node 22.23.2. The generated package includes the matching public
GitHub repository URL required for provenance. After the first successful OIDC
release, npm's **Require two-factor authentication and disallow tokens** setting
can prevent future token-based publication while keeping OIDC publication working.

See [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/) and
[npm trust prerequisites](https://docs.npmjs.com/cli/v11/commands/npm-trust).
