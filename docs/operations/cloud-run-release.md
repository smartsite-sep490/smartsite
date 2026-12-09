# Cloud Run release and MF06 package identity

Main builds package and verify the reviewed MF06 source/runtime bytes inside the
new immutable image. `prepare` updates these four settings together from that
package, without copying values from a PR description or editing Cloud Run first:

- `MF06_CUTOVER_MANIFEST_PATH`
- `MF06_CUTOVER_MANIFEST_SHA256`
- `MF06_CUTOVER_RELEASE_ROOT`
- `MF06_CUTOVER_RELEASE_COMMIT`

The candidate initially receives no production traffic. With production MF06
enabled, it must pass both database reachability and release admission before
`/api/v1/health/ready` returns 200. The background assessor uses the same admission
check before claiming a job; zero HTTP traffic alone does not stop background work.

Admission is read-only and checks the configured migration inventory, schema,
current READY authority epoch, exact release manifest hash, source registry and
baseline commit witness. A missing or NULL epoch is not a qualified release.
Event-time permission qualification still runs independently for each assessment.
With MF06 disabled, its optional artifact/epoch dependency is not required; the
configured application migration profile must still be current in production.

Concurrent health checks share a 500 ms release snapshot. Migration checks share
a 1 second snapshot. The worker always reads the current epoch freshly before
claiming work; successful epoch admission is never cached for that path.

## Preconfigure the enrollment and verification AI URL

Set `SMARTSITE_AI_IDENTITY_URL=https://ai.smartsite.fun` in Cloud Run to use a
fixed AI tunnel hostname for face enrollment and verification. The AI process and
tunnel may be offline during Backend startup. Face requests fail closed as
unavailable until the AI service, matching service token and face model are ready.

This URL alone does not enable face identity in the MF06 assessment worker.
Keep `MF06_WORKER_ENABLED=true` for ordinary MF06 processing. Leave
`MF06_FACE_MODEL_VERSION` unset until MF06 face identity is actually configured;
the worker retains its existing unavailable-identity behavior for requests that
require identity and does not call the face resolver.

Setting `MF06_FACE_MODEL_VERSION` explicitly enables MF06 face identity and
requires the shared HTTPS URL, service token, and either
`AI_EVIDENCE_OBJECT_STORAGE_ENABLED=true` (reusing the configured private object
storage frame reader, e.g. R2) or a local `EVIDENCE_LOCAL_ROOT` directory. The
model version must match the running AI model. When using local files instead of
object storage, `EVIDENCE_LOCAL_ROOT` must contain the actual evidence files
accessible to the Backend; a path on another computer or an R2 bucket name is
not a local evidence directory. Do not add a placeholder path to make
configuration validation pass.

Changes to the pinned configuration/runtime files still require the reviewed
replacement inventory and canonical release procedure described in
[Backend reviewed release artifacts](../../infra/releases/README.md). Local tests
do not approve a new release or change the production image.

## When a candidate is held

Container liveness can remain 200 while release readiness is 503. Google marking
the revision Ready does not prove that its application release is qualified.
The existing production revision retains its traffic until promotion succeeds.

The readiness response retains the public `SERVICE_UNAVAILABLE` error contract
and includes a bounded operational reason in its message:

- `SCHEMA_MIGRATION_PENDING`: apply the reviewed migrations for the selected
  database profile using the established operator procedure.
- `MF06_EPOCH_NOT_READY`: bootstrap or qualify the authority epoch through the
  canonical operator procedure; do not write epoch/control rows directly.
- `MF06_EPOCH_MANIFEST_MISMATCH`: complete the reviewed epoch rollover for the
  exact new image. This is separate from updating package environment settings.
- `MF06_SOURCE_REGISTRY_MISMATCH`: reconcile the reviewed authority schema/profile.
- `MF06_RELEASE_UNAVAILABLE`, `MF06_RELEASE_SCHEMA_UNVERIFIED` or
  `MF06_RELEASE_DATABASE_UNAVAILABLE`: inspect the packaged release, schema or
  connectivity. Credentials and SQL errors are not returned to callers.

The canonical cutover CLI remains `dist/scripts/activate-authority-cutover.js`.
Run it against the verified image/package with the actual predecessor epoch and
an authorized private operator input. It reauthorizes, commits transactionally
and reports a commit witness. Keep the existing history and drain incompatible
older assessors as part of the controlled handoff. Do not embed an Admin session
in CI, automatically migrate at application startup, or disable MF06 to force a
green readiness result.

After qualification, rerun the current Main release workflow. Its package settings
are synchronized automatically; promotion checks that exact candidate's HTTP
readiness and refuses superseded builds. Other environment settings are preserved.

The artifact manifest still pins full reviewed bytes. Separating artifact identity
from authority compatibility requires a separate reviewed protocol; this release
change does not reinterpret or weaken historical authorization.

## Frontend PRs carrying an old manifest

The `MF06 manifest reconcile` workflow handles open same-repository PRs targeting
Main when every other changed path belongs to Web, Mobile, documentation or the
root README. It copies the exact current Main manifest and merges Main into the
feature branch without rewriting its history. Backend, contract, dependency and
tooling changes retain their normal release review. Conflicts stop the operation
without discarding feature code.

The privileged workflow runs only the helper checked out from trusted Main. It
never builds or executes PR code. The manifest commit uses an expected-head check
to reject concurrent branch changes. It dispatches the ordinary read-only
repository/application workflows after repair; their checks must still pass.
For a failed dispatch, rerun the reconciliation workflow with the PR number and
current head SHA. This does not authorize merging or deploying the PR.
