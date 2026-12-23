# Backend reviewed release artifacts

`mf06-reviewed-manifest.json` is the reviewed authority source/runtime inventory,
not a generated assertion that arbitrary new code has been reviewed. It contains
no credentials, Site records, images or model weights.

The normal Backend Docker build checks all listed source and Linux runtime pins,
then calls the production `verifyMainAuthorityCutoverRelease` verifier before
copying the exact manifest and source bytes into `/app/reviewed-manifest.json` and
`/app/reviewed-source`. A missing, changed, synthetic or incomplete artifact fails
the build. The runtime's checks stay enabled.

## M1 physical camera viewer sharing proposal

Source 8b89b233a147e8d1110ce601930802b3a5bd3e5b changes two Camera files and
adds the scoped live feed helper. The corresponding three runtime pins are
included. No authority writers, migrations or source registry changes.
Linux reproduction and human operational release approval are required before
merge and the paired MF06 transition. Keep the previous manifest and revision
together. See [camera capacity](../../docs/camera-source-setup.md).

## M6 live Face viewer proposal

Candidate source `92eddf9b14d07291b13ca1ab65838b3fc1b2a6af` adds two Camera
helpers. Nine existing source pins and five loaded Backend pins change. The
Camera module registration row binds the full module bytes. It only wires
read-only live suggestions for scoped viewers. Enrollment uses the new version
for the opted-in MF05 receipt and keeps MF06 on its existing version.
No permission, identity confirmation, incident writer or schema is added.

Local packaging verified 443 source and 307 runtime entries. Linux reproduction,
independent review and operational epoch approval remain pending. Preserve the
previous revision and paired manifest. Do not switch traffic independently of
the approved MF06 transition. See [live display](../../docs/live-face-overlay.md).

## M6 PPE Face inbox proposal (PR #529)

Integrated source `fdd858b9c7dff29f4dba7497b4a3c55a6c53d697` retains the camera
inventory from #526 and #528 on `27fff460`. The original PPE Face delta from
`72b9e7a543d94459f21c6c38ede3ef5112721044` limits automatic PPE names to
the original subject and labels them as suggestions. The five source inventory
changes include the generated contract JS. Three Backend runtime files change.
The body of `SafetyEpisodeInboxService.read` matches main byte for byte. No new
authority writer, schema, permission or manual resolution is introduced.

Windows packaging passed locally. Linux reproduction, independent human review
and epoch activation are pending. Keep the previous paired image and manifest
for rollback. Do not activate this candidate without the canonical transition.

## Enrollment URL and MF06 identity configuration replacement proposal

PR #486 proposes immutable source
`8cec468fc92b74b2c84f5789c08d8b15cee9b3df`. The shared enrollment URL no longer
implicitly enables MF06 Face identity; `MF06_FACE_MODEL_VERSION` explicitly opts
in. Configured Face identity retains HTTPS, local evidence-root and service-token
validation. Without a Face model, MF06 retains unavailable identity results and
does not grant access on missing identity.

Only the source/runtime pairs for `mf06-worker-environment` and
`mf06-assessment-worker-runtime.service` change. All other 419 source pins, 287
runtime pins, 78 contract runtime pins, 175 inventoried writer bodies in 55 files,
source registry and historical source-index metadata remain unchanged. Local
Windows compilation reproduced the replacement bytes; Linux CI must independently
verify the entire inventory, migrations, integration tests and container smoke.
Local Docker reproduction was unavailable because Docker Desktop failed startup.

This is a proposed replacement inventory. The `releaseReview` metadata records
Linux reproduction and human artifact approval as pending; earlier review hashes
are not presented as evidence for this candidate. Passing packaging checks does
not grant operational approval. Human release review remains required before
merge, followed by the canonical epoch rollover with the actual previous epoch
before deployment. No Cloud Run settings, runtime guards or CI checks are changed.

## Browser camera shape-recovery replacement proposal

PR #479 proposes the inventory for immutable source
`687de505b11fc939c79c9740e012d4fe2598808d`. A changed browser image shape
retires its incompatible reference and requires a fresh reference and explicit
region confirmation; an unconfigured camera retains HTTP authoring pixels.

Five source pins and three loaded Backend runtime pins change; the new
`camera-browser-view-dimensions` helper adds one source/runtime pair. The 175
inventoried authority bodies in 55 files, source registry, historical index,
models, permissions and database schema remain unchanged.

The proposed target uses `OPERATIONAL_REVIEWED` for the normal production package
verifier on this draft PR. Its review metadata explicitly records that human
artifact approval, Linux reproduction and activation have not occurred. The
Windows full checks, isolated PostgreSQL tests and independent source/inventory
reviews support preparation, not deployment acceptance. Required human release
review and Linux CI must pass before merging. Retain the previous image/manifest
and perform the canonical epoch transition before any paired Backend/Web rollout;
do not bypass the manifest guard or automatically confirm existing polygons.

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

The original extraction changed only the source/runtime pins for `typeorm.options`.
That inventory referenced immutable source commit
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

### Cloud Run release identity is synchronized with the candidate image

After the manifest approval check, `prepare` reads the release commit from the
image receipt produced by offline verification and updates all four
`MF06_CUTOVER_*` settings together with the immutable image, on the no-traffic
candidate revision. Other environment variables (including `DATABASE_URL`) are
preserved. Operators do not need to copy the commit or packaged paths manually.
The release commit identifies reviewed authority sources; it is not necessarily
the latest application Main commit.

This does not approve a new authority release or activate a database epoch.
A different manifest still stops at preflight pending the reviewed migration and
epoch rollover described above. Ordinary application migrations whose registration
does not change pinned authority bytes continue to reuse the existing manifest.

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

## Proposed owner URL and default migration replacement

The current branch proposes source commit
`2af85a3a282b240978f5d0f1d7a8ee8c704188c7`: production accepts database owners,
and the ordinary migration CLI defaults to the complete authority profile on
`public`. The two changed source/runtime pairs are `typeorm.data-source` and
`mf06-assessment-worker-runtime.service`. Linux hashes were reproduced using the
Dockerfile's `compile` target. All other pins, the source registry and writer
review rows are unchanged; this change adds no authority writers.

The PostgreSQL rehearsal covered owner startup, incomplete schema, unsafe session,
fresh migration and repeat migration with no pending work. Schema/session checks,
API authorization and the release verifier remain enabled. Database owners retain
DDL/audit control, as explicitly requested for this project.

The final Linux runtime image also passed an isolated PostgreSQL Compose smoke:
111 migrations applied, production MF06 worker enabled with the pinned release,
liveness/readiness returned 200 and an unauthenticated account request returned 401. This verifies startup and HTTP boundaries, not seeded MF06 processing.

This manifest diff is a proposed replacement requiring human release review before
merge or deployment. Keeping the existing provenance/writer-review fields does not
assert that this new replacement has received that approval. Packaging only checks
byte integrity. No production epoch activation or rollout is part of this change;
use the canonical authenticated cutover above when releasing it. Seed is deferred.

## Combined camera and current Main inventory

The combined branch retains the three reviewed camera pin pairs together with
Main #408 owner-URL/default-migration pins and #415 attendance query-optimization
pins. Changes are disjoint and were reconciled against their common ancestor.
The protected attendance refresh AST digest remains unchanged. This proposed
inventory does not activate an authorization epoch or change cloud settings.

## Task 5 retained Mask admission reader

The Task 5 proposal combines current Main's inventory with the previously
reviewed `CameraEventAdmissionService.check` source/runtime pair for explicit
v1.8 events and retained v2.1 policy bundles. Both hashes were reproduced from
the combined source and compiled output. All other source/runtime pairs and
authority writer method bodies remain unchanged. The manifest identifies the
immutable combined source commit; it does not grant operational approval.

MF06 now reads that explicit version pair while preserving sealed-frame,
capture-time configuration, Site/camera and evidence bindings. A PostgreSQL HTTP
regression covers a mixed Mask PPE and Zone frame, grouped Officer inbox and
retry behavior. This does not make the public policy writer issue v2.1 bundles
or qualify a Mask detector. Keep the existing runtime profile until paired
model/configuration readiness and the canonical operational rollout are verified.

## Grouped Safety inbox reader proposal

The proposed inventory references immutable source commit
`5cadd4f3b03856a42ad4e628408303799b700350`. Only the
`SafetyEpisodeInboxService` source/runtime pair changes: `list` and `listFrames`
filter the review queue before pagination while retaining Site authorization and
full detail context. The `read` writer AST body is identical to the previous
pinned source; its row refreshes only the enclosing file digest and explanation.
All other 107 source/runtime pairs, writer body digests, `sourceRegistryHash` and
`sourceIndexSha256` remain unchanged.

The local build reproduces the updated runtime hash and the other 107 runtime
pins. Packaging must verify every source/runtime pin before accepting this
proposal. Independent Linux CI reproduction and human release review remain
required before merge or operational use. This change does not grant operational
approval, activate an epoch, deploy a release or change Cloud Run settings.

### Combined with current Main

The combined proposal references source commit `7831fcfb69bc8af857e3347ccee9018af63ad436`.
It retains Main `0a35c964` camera admission pins and its `check` writer row
alongside the Safety inbox reader pins and unchanged `read` body. All 108
source/runtime pairs match the combined local build; registry/index hashes and
unrelated writer rows are preserved. Linux CI verification and human operational
review remain required before release. No deployment or epoch activation is part
of this merge.

## PPE and area-access inbox replacement proposal (PR #503)

The proposed inventory references immutable source commit
`95aa17d292e5f37c404e7d09289b72af9f021895`. It updates four pins: the
`SafetyEpisodeInboxService` TypeScript/loaded JavaScript pair and the
`contracts/src/safety-episode-api.ts` / `contracts/dist/safety-episode-api.js`
pair. The contract runtime mirror is refreshed to the same compiled bytes.
All other 436 source pins and 302 Backend runtime pins remain unchanged.

The Backend delta only joins the Zone name within the same Site for an inbox
read; the management parser accepts an optional, nullable name. Existing
status/reason decisions, authorization, Zone policy, schema and data are
unchanged. The normalized `SafetyEpisodeInboxService.read` method body retains
its exact digest and classification; its writer row refreshes only the enclosing
file digest and explanation. All writer body digests/classifications, registry
and source-index metadata remain unchanged.

Local compilation reproduced the replacement bytes and independent source review
confirmed the read-only scope. The candidate's `releaseReview` explicitly leaves
Linux reproduction, human artifact approval, epoch and camera activation pending
or false. The prior release review is preserved as historical metadata under
`safetyInboxAreaAccessReview`; its approvals do not transfer to this candidate.
Exact-head Linux CI and human release review are required before merge. Packaging
does not authorize deployment, operational acceptance or an epoch rollover.
