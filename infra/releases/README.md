# Backend reviewed release artifacts

`mf06-reviewed-manifest.json` is the reviewed authority source/runtime inventory,
not a generated assertion that arbitrary new code has been reviewed. It contains
no credentials, Site records, images or model weights.

The normal Backend Docker build checks all listed source and Linux runtime pins,
then calls the production `verifyMainAuthorityCutoverRelease` verifier before
copying the exact manifest and source bytes into `/app/reviewed-manifest.json` and
`/app/reviewed-source`. A missing, changed, synthetic or incomplete artifact fails
the build. The runtime's checks stay enabled.

Cloud Build must use the versioned `cloudbuild.backend.yaml`, rather than an
out-of-band inline build definition. It verifies the image offline, deploys an
immutable digest without traffic, verifies the exact revision and Git SHA, checks
readiness, promotes100 percent and verifies the resulting traffic. A previously
healthy revision cannot make a failed new deployment count as successful. An
older concurrent trigger build cannot overwrite a newer Main build's traffic.

Main commits that do not change the reviewed pins reuse this artifact and the
existing authority epoch. Changes to pinned authority code require a reviewed
replacement inventory, Linux runtime hashes, migration rehearsal and canonical
epoch rollover with the actual expected previous epoch. Do not edit hashes merely
to pass the build, set review flags without reviewing writer changes, disable the
worker, or rewrite history. The deploy script explicitly stops before rollout if
the service still uses a different manifest pin.

For the initial transition from the former private image overlay, retain the old
image and database backup, apply reviewed compatible forward migrations, drain
old worker jobs, execute `dist/scripts/activate-authority-cutover.js` using the
existing authenticated operator flow, and switch the image plus all four
`MF06_CUTOVER_*` settings together. Then point the Main trigger at this versioned
build file. Do not leave two different-manifest MF06 workers active across the
epoch boundary. Startup migrations and `synchronize` remain disabled.

## General application migrations

Add ordinary application migrations to
`apps/backend/src/database/migrations.ts`. The connection policy in
`typeorm.options.ts` stays pinned and copies that registry; the authority profile
and its critical migrations remain pinned separately. Do not move authority
journal/cutover migrations into the general registry or use this separation to
skip review of schema changes affecting authority history.

This extraction changes only the source/runtime pins for `typeorm.options`.
The replacement inventory references immutable source commit
`5f9bfc09d6a4be7371001803841ddbea8c8cfef1`, whose pinned sources match this
extraction. The writer review and the other 210 pins are unchanged. The manifest
diff is a proposed replacement requiring human release review before merge;
a passing package check is not operational approval or an epoch activation.

For this one-time transition, retain the previous image/manifest and follow the
canonical epoch rollover above with the actual previous epoch. Do not change
production settings merely to get deployment past its manifest guard. Subsequent
general migration registrations reuse this inventory only while all reviewed
source/runtime bytes stay unchanged. Apply normal forward migrations explicitly.

To reproduce Linux runtime bytes before packaging a reviewed replacement, build
the Backend Dockerfile's `compile` target. The default final image still goes
through the `build` stage and the complete production release verifier.

Before Docker build and push, `cloudbuild.backend.yaml` runs
`infra/cloud-run-release.sh preflight` to skip superseded trigger builds and
confirm the Cloud Run service template `MF06_CUTOVER_MANIFEST_SHA256` matches
`infra/releases/mf06-reviewed-manifest.json`, without gating on old serving
revision readiness or leaking runtime environment values. Candidate readiness
checks stay enforced in `promote` before shifting traffic.

## Camera assignment 3-file release inventory proposal

This inventory replacement proposal references immutable source commit
`bbc4ecd48b2243acb9835a72844df0feccee9969` and updates only the three canonical
camera source/runtime pin pairs already tracked in
`mf06-reviewed-manifest.json`:

- `apps/backend/src/modules/cameras/camera-configuration-acknowledgement.ts` and
  `modules/cameras/camera-configuration-acknowledgement.js`
- `apps/backend/src/modules/cameras/camera-configuration.service.ts` and
  `modules/cameras/camera-configuration.service.js`
- `apps/backend/src/modules/cameras/camera-event-admission.service.ts` and
  `modules/cameras/camera-event-admission.service.js`

Inside `writerReview`, the 105-method / 40-file closure,
`sourceRegistryHash`, `sourceIndexSha256`, and all 97 unrelated writer rows
(including separate attendance inventory rows) remain unchanged. Within the 8
rows across the 3 camera files, all 6 protected `CameraConfigurationService`
writer method bodies keep identical `methodBodySha256` digests (with refreshed
`fileSha256`), while the 2 modified `OUTSIDE_MASK` bodies
(`recordCameraConfigurationAcknowledgement` and
`CameraEventAdmissionService.check`) record updated `methodBodySha256` digests
computed with the exact existing TypeScript AST printer convention
(`ts.createPrinter({ newLine: ts.NewLineKind.LineFeed, removeComments: true })`).
Independent 3-file writer delta review confirmed protected authority writes are
unchanged, new assigned ACK / generation scope / browser reader checks fail
closed, and no identity or permission model changes were introduced.

The other 103 source and 103 runtime pins (206 unaffected pins) remain
unchanged. Other authors' new or unpinned helper/source/browser-uplink/dispatch
modules are intentionally not added to the cutover pin list, and no new review
approval flags are added or forced to `true`.

This diff is a proposed replacement inventory only: a passing packager or
container compile check does not grant operational approval, merge clearance,
or runtime epoch activation. **Tuan / human release review** before merge and a
**canonical epoch rollover** (updating all `MF06_CUTOVER_*` settings together
with the actual previous epoch without weakening Cloud Run guards) remain
required before deployment.

### Follow-up refresh for Neon session locks and shared AI host site scope

The follow-up inventory refresh updates `releaseCommit` to the combined
immutable source commit `617dd1a3de06f32b66a2bb6b7b126fe4a6cd7c39`, integrating:

- Automatic browser worker dispatch runtime (`2774e821`),
- Dedicated direct Neon session connections for `pg_advisory` locks
  (`3492e49d`: `camera-session-connection.ts`, `camera-source.service.ts`, and
  `camera-browser-worker-dispatch.ts`), and
- Explicit operator opt-in shared-site scope for `SMARTSITE_AI_SOURCE_HOSTS`
  (`dd3dc581`: `sourceHostSiteIdsSchema` / `hostSupportsSite` in
  `camera-source-contract.ts`, wired across unpinned camera source/preview/
  authority/uplink/dispatch/recovery helpers).

Under this explicit operator scope delta, `SMARTSITE_AI_SOURCE_HOSTS` entries may
use either an explicit Site UUID allowlist or the single wildcard tuple `['*']`
to allow that trusted AI host infrastructure across active Sites, while existing
user role assignments, Site/Camera ownership, worker credentials, generation
expiry, and `CURRENT_BROWSER_CAPTURE_SQL` session checks remain mandatory and
unchanged. Because none of the files modified in `3492e49d` (including
`camera-source.service.ts`) or `dd3dc581` are in the 106-file cutover pin set,
zero additional source, runtime, or AST writer digests changed beyond the
3-file camera delta pinned from `fcdc9288`. Tuan / human release review and
canonical epoch rollover remain required before merge or deployment, with no
guard weakening or runtime activation.

### Proposed current-session read optimization on composed Task 4 candidate

The composed Task 4 replacement proposes immutable source commit
`2218b421cc8c94365c7cab4623d177ef7510bace` (incorporating Root Auth commit
`005cd9907617aee317e3ad844a260b2a7f69d6a4`, aligned with PR #412 inventory
proposal `9011695e9e7c0b5851423d33399e175d8d418320`). Beyond
`617dd1a3de06f32b66a2bb6b7b126fe4a6cd7c39`, only the source/runtime pin pair for
`AuthService` changes (`auth.service.ts` / `auth.service.js`): ordinary reads
load the active account, current session, and roles in one database snapshot
with zero authorization cache. The transactional mutation path and
`AuthService.changePassword` AST method body are unchanged; its writer row
refreshes only the enclosing file digest and delta explanation. All other 105
source/runtime pins, `sourceRegistryHash`, `sourceIndexSha256`, and all 105 AST
writer method digests remain unchanged.

The complete PostgreSQL integration suite passed 750 tests on the Auth source
before composition, and packaging plus its regression tests run against the
composed build. Linux CI must independently reproduce the runtime digest before
this proposed inventory can be accepted. This is a source proposal requiring
human release review before operational use; it does not grant operational
approval, activate an epoch, change Cloud Run settings, or assert deployment
approval. Retain the previous image/inventory and use canonical authenticated
rollover when releasing the reviewed replacement.

## Proposed explicit Mask admission reader inventory

The Task 5 source proposal references commit
`694e1cd7` (full immutable SHA in the manifest). Only the source/runtime pair for
`CameraEventAdmissionService` and its SELECT-only `check` review row change.
The reader selects retained v2.1 policy bytes for an explicitly validated v1.8
producer; generation, Site/camera, lease, original-receipt and source checks stay
in place. Independent source review found no P0/P1. This is a proposed inventory,
not operational approval, an epoch activation or a deployment instruction.

Keep the current shared PPE/Zone runtime on its compatible v1.7 profile: MF06 has
not adopted v1.8/v2.1 yet. Do not switch an operating camera merely because this
opt-in source or inventory packages successfully. Future combined adoption needs
paired MF06 compatibility, model qualification, release review and the canonical
rollover. All other pins and the authority source registry remain unchanged.
