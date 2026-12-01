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

## Proposed current-session read optimization

The task 4 replacement proposes immutable source commit
`b609f536f3f35bf04a20fa21376f98fa6168340d`. Only the source/runtime pair for
`AuthService` changes: ordinary reads load the active account, current session and
roles in one database snapshot. No authorization cache is introduced. The
transactional mutation path and `changePassword` AST method body are unchanged;
its writer row refreshes only the enclosing file digest and delta explanation.
All other source/runtime pins and the source registry remain unchanged.

The complete PostgreSQL integration suite passed 750 tests on the Auth source,
and packaging plus its five regression tests passed locally. Linux CI must
independently reproduce the runtime digest before this proposed inventory can be
accepted. This is a source proposal requiring human release review before
operational use. It does not activate an epoch, change Cloud Run settings or
assert deployment approval. Retain the previous image/inventory and use the
canonical authenticated rollover when releasing the reviewed replacement.
