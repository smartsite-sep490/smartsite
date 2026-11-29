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

The general migration registration now lives in `apps/backend/src/database/migrations.ts`,
outside the MF06 pin inventory. `typeorm.options.ts` remains pinned and owns the
connection policy; `typeorm.migration-profile.ts` and the reviewed MF06 migration
bodies remain pinned. Registering an unrelated application migration therefore
does not change the reviewed policy bytes. General migrations still require
review and PostgreSQL integration tests; this manifest is not a checksum of the
entire migration closure. Do not add the general registration file to the MF06
inventory, which would recreate the coupling.

`node scripts/package-mf06-release.mjs --check-source infra/releases/mf06-reviewed-manifest.json`
checks source pins without a compiled runtime or writing an artifact. Packaging
checks source and runtime bytes again and reports the path and both hashes on a
mismatch. It never generates operational review provenance. The Docker `compile`
target can produce Linux runtime bytes for review; it is not a deployable release.

The registration extraction itself changes a pinned source/runtime file once.
Until reviewed replacement pins and a real immutable source commit are supplied,
the previous manifest deliberately remains unchanged and Backend packaging fails
closed. A hash proposal is not an `OPERATIONAL_REVIEWED` replacement. Rehearse on
a disposable database with an existing epoch: use the actual previous epoch for
authenticated rollover, verify its receipt, and verify a wrong previous epoch is
rejected. Keep the production manifest-change guard and complete the existing
operator rollout before automatic promotion; never invent a commit or silently
reuse the old manifest identity for changed policy bytes.

For the initial transition from the former private image overlay, retain the old
image and database backup, apply reviewed compatible forward migrations, drain
old worker jobs, execute `dist/scripts/activate-authority-cutover.js` using the
existing authenticated operator flow, and switch the image plus all four
`MF06_CUTOVER_*` settings together. Then point the Main trigger at this versioned
build file. Do not leave two different-manifest MF06 workers active across the
epoch boundary. Startup migrations and `synchronize` remain disabled.
