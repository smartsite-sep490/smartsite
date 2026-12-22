# SmartSite

SmartSite is an AI-assisted construction site management platform for workforce operations, attendance, visitor access, safety monitoring, incident handling, environmental monitoring, work progress, and operational reporting.

The platform treats AI as a supporting capability. Business authorization, access decisions, alert verification, and incident lifecycle decisions remain under the SmartSite backend and authorized users.

## Repository Scope

This repository contains the main SmartSite application platform:

- **Web** — React management application.
- **Backend** — NestJS business API and application services.
- **Mobile** — React Native / Expo application for worker-facing workflows.
- **Contracts** — shared API and cross-service contracts.
- **Infrastructure** — Docker and local service orchestration.
- **Documentation** — architecture decisions and repository guides.

Computer-vision and AI workloads live in the companion repository: [smartsite-sep490/smartsite-ai](https://github.com/smartsite-sep490/smartsite-ai).

Before contributing or using a coding assistant, read [AGENTS.md](AGENTS.md) for the mandatory architecture, security, testing, Git, and code-quality rules, then follow [CONTRIBUTING.md](CONTRIBUTING.md) for the team workflow.

## Request-driven physical camera recovery

`SMARTSITE_AI_PHYSICAL_RECOVERY_ENABLED` defaults to `false`. Enable only after the
paired host supports authenticated `runtime-status`, guarded EXITED preparation
and a reviewed memory-admission threshold. The host's threshold is capacity
configuration, not a universal guarantee against native allocation failures.

Authorized visible video/preview reads can recover a known exited physical child.
Two identical EXITED/resource-ready observations must span at least 30 seconds;
reads coalesce and host inspection runs at most once per five seconds per camera.
If a background sweep reaches a pending confirmation up to one second early,
it waits out the remaining cooldown before inspecting the host again. Removing
the camera from scope or shutting down cancels that confirmation.
The Backend rechecks current Site/Camera/source/configuration and obtains a fresh
generation through normal source resume. It never restarts from a preview503 or
reuses a consumed generation. Manual stop, unknown ownership, insufficient memory,
expired authority and changed configuration do not trigger recovery.

This path stays disabled while the legacy autonomous SOURCE_GAP recovery policy
is configured, preventing overlapping restart budgets. There are no idle polling timers. At most three starts per camera are attempted in
one Backend process, with 128 active observation slots and one startup allocation
per host origin in that process. A background sweep frees slots for cameras
that leave scope. A separate history retains spent generations for up to 256
Site/Camera pairs, including outstanding reservations. At capacity,
`PHYSICAL_RECOVERY_HISTORY_FULL` in the budget warning blocks starts for new
pairs without forgetting prior attempts. Known pairs retain their remaining
budget. Multiple Backend instances do not share
this in-memory budget; multi-instance startup admission requires separately
coordinated host capacity. Lost/uncertain prepare or commit commands require
manual reconciliation; this release never retries them with a new command. This
opt-in does not prove model accuracy or full deployed PPE/Face/Zone acceptance.

Canonical protocol: [source runtime status](contracts/source-runtime-status.md).

## Experimental camera source connection workspace

`VITE_SMARTSITE_ENABLE_SOURCE_SETUP=true` enables source-specific connection
tests for a selected registered camera. The Backend's optional
`SMARTSITE_AI_SOURCE_HOSTS` JSON array contains trusted entries with `id`,
`label`, `siteIds` and `origin`. The default empty list disables testing. Use
HTTPS in production; HTTP loopback is allowed only outside production. Origins
and the existing server-only AI service token never go to the browser.

The shared API client reads scoped host capabilities using
`GET /api/v1/sites/:siteId/cameras/:cameraId/source-hosts` and tests sources with
`POST` to that path plus `/:hostId/probe`. The assigned Site Manager can test;
existing authorized camera readers can inspect capabilities. Authentication is
rechecked after the remote call. Draft/scope changes cancel pending tests.

An active Site Manager or Safety Officer assigned to the exact Site can read
camera monitoring metadata, live media, analyzed previews and observation-area
context. Managers can open PPE/Zone monitoring directly after setup. This camera
read permission does not grant Safety Officer case, evidence-archive, identity
review or inbox actions. Admin alone does not grant operational camera access.

USB webcams belong to the selected AI host; approved recorded videos are REPLAY;
IP/RTSP cameras use a separate URL and credentials. With browser webcam upload
enabled, a Site Manager can send bounded JPEG frames from the webcam of the
computer running the browser. This path uses the selected camera and signed-in
session. The browser does not need a physical AI host to send or preview frames.
Capture continues in the same authenticated tab while moving from setup to regions,
PPE or Zone monitoring. The ongoing capture bar identifies its camera and stops
the stream. Stop that capture before starting a different Site/camera. Signing
out, losing Site Manager scope, changing the session token or closing the page
stops local capture; ordinary token refresh retains the capture lease while
revalidating the owner session. Uploading frames
does not by itself establish AI analysis readiness.

A delayed frame rejected as stale triggers a bounded WebSocket reconnect on the
same active capture lease. Recovery captures a new image; rejected images are not replayed.

PPE/Zone live viewing uses an authenticated WebSocket preview transport so leaving
the page closes its viewer on Cloud Run. Browser credentials are sent in the first
bounded message, never the URL. Existing Site role, camera scope, freshness and
viewer limits still apply. The HTTP NDJSON endpoint remains available for older
clients. A live view requires an active source; opening another viewer does not
start a different computer's webcam or grant camera permission automatically.

For a reviewed paired AI runtime, setting
`SMARTSITE_AI_BROWSER_SESSION_GENERATIONS_ENABLED=true` gives a browser capture
one execution generation for up to seven hours and 57 minutes, capped by the owning login
session's expiry. The default remains the legacy two-minute generation budget.
The AI control profile must explicitly support the same bounded lifetime using
`browserWorkerGenerationMaxLifetimeSeconds=28800` before enabling this flag.
The three-minute difference preserves clock headroom between the database and AI host.
Reader and capture leases still expire independently; logout, revoked scope or
loss of capture stops processing. This does not renew an expired generation or
extend login permission. It avoids periodic generation changes splitting an
otherwise continuous tracked person into new cases.

Successful host connection tests show a real image but do not persist source changes or start AI:
`applySupported=false` on a test-only host. An operator-configured source driver
and `SMARTSITE_AI_SOURCE_APPLY_ENABLED=true` enable receipt-bound LIVE source
activation for an active monitoring Camera through its scoped Site Manager and
configured Site host. Verified prepare binds the tested receipt and stores the
immutable host/source assignment with issuance, including newly registered Cameras
outside static lists. The old owner stops
before trusted generation renewal; the new source starts only after prior views
are retired. Settings are encrypted on the host. Failure leaves an explicit
reconciliation state; browser disconnect cannot undo a committed transition.
No generation secret is returned to the browser. Apply does not claim inference
or business alert readiness; a fresh view and PPE configuration are still required.
Configuration-only resume can renew an expired current physical-camera owner for
the scoped Site Manager after the trusted host confirms that exact owner stopped.
It preserves the accepted source, view and PPE bundle; expired running credentials
are never reused. A restored database whose owner differs from the host journal
requires reconciliation and cannot be repaired by retrying resume.
A live viewer can follow a physical worker lease renewal within its original
ten-minute limit. On clean EOF the Backend briefly waits for the assignment
transaction (up to 750 ms of backoff), checks access again and opens a new
generation-bound stream only for the same host, camera, source revision and
verified probe. Only a confirmed successor returning HTTP 503 gets up to
four retries (50, 100, 200 and 400 ms) within the original viewer deadline
and two-second open timeout. Each retry checks access and source ownership.
The viewer slot stays reserved. Revocation, changed input and
invalid packets do not carry frames or overlay state into the replacement.
Browser webcam upload defaults to off. Apply `CameraBrowserUplinkFrame1795824000000`
before enabling `BROWSER_CAMERA_UPLINK_ENABLED=true` on the Backend. The latest
authorized frame is temporary and clears on stop. Preview through this endpoint
does not start analysis. Replay activation and general remote-host rollout remain
unfinished. Native RTSP redirect/SDP egress still needs deployment-level enforcement.

Tracked frame recovery defaults to the `recovery.mode="TIMER"` policy.
Timer recovery requires CPU outside
requests; Cloud Run request-based billing does not guarantee that CPU.
For a paired producer that supports request-bound progress, configure
`AI_TRACKED_FRAME_RUNTIME_POLICY.recovery.mode="REQUEST_DRIVEN"` instead.
This disables the tracked recovery timer. After all raw parts and required
evidence have been stored, the producer sends a bodyless authenticated
`POST /api/v1/integrations/ai/cameras/:cameraId/generations/:generationId/sessions/:streamSessionId/tracked-frames/:frameId/process`.
It must still obtain and validate the existing GET result seal before advancing
tracking. A terminal review-only frame returns
`{ "kind": "TRACKED_FRAME_CHECKED", "frame": { "status": "REVIEW_ONLY" } }`.
Paired producers must stop awaiting a seal and request source recovery on that
marker; it never permits tracking or confirmed alerts to advance. Older producers
can ignore this additive field; nonterminal responses retain the existing shape.
The command uses the existing admission, scope and idempotency checks;
it cannot accept policy, identity or configuration input. Pending work is retried
by later bounded producer commands, not by detached background work. Deploy the
Backend first and then the opted-in producer. This mode cannot be combined with
autonomous source-gap resume and does not change other modules' background jobs
or the Cloud Run billing configuration. Camera inference and deployed delivery
still require paired operational verification.

Timer recovery can opt into Backend-owned source-gap resume through
`AI_TRACKED_FRAME_RUNTIME_POLICY.recovery.automaticResume`, for example
`{"hostId":"local-ai","minPersistentMs":2000,"maxStarts":3}`. Omit it to keep
manual recovery. The host must already be configured for the Camera's Site and
legacy Cameras must pass both camera allowlists. New physical Cameras may enter
recovery through a current, unexpired immutable LIVE assignment to a configured
host for the exact Site, with an `EPISODE_TRACKED` route. Browser generations,
inactive/Gate Cameras and removed host/Site assignments are excluded. Tracked
runtime and source apply must also be enabled. Detection must occur before the pending-frame TTL.
Recovery rechecks the current gap, owner and accepted configuration under the
existing source-operation lock, then reuses the normal prepare/renew/commit
lifecycle. Old evidence and cases remain; subjects are not linked across the
new session. Sequence/time continuity bounds are not relaxed.

Recovery reloads this scope every sweep; invalid/ambiguous host configuration
stops the sweep. Enumeration is bounded to 256 legacy plus 256 assigned Cameras
and never replaces per-frame admission or source-owner checks. Automatic recovery
retains a maximum of 512 distinct Camera budgets per process; exceeding this bound
stops the sweep and requires operator attention.

Automatic attempts are limited to at most three per Camera per Backend process.
For physical recovery, failure during read-only preflight (including host
capability checks and source lock contention) or at the final readiness check
resets the observation window without spending a start. Once the host prepare
command could have been sent, the worker
generation remains fenced even if a region or configuration version changes.
This conservative circuit breaker resets only on an explicit process restart;
it is not a cluster-wide durable retry budget. A failed or uncertain attempt is
not automatically retried for that generation. Exhaustion/failure emits a safe
operational log and requires operator attention. Shutdown stops accepting new
work and drains operations already started. This opt-in source capability does
not activate a deployed host or qualify unattended multi-instance operation.

### Physical camera recovery without viewers

Set `SMARTSITE_AI_PHYSICAL_RECOVERY_BACKGROUND=true` on one always-on Backend
process with CPU available between requests. Leave it off on other replicas.
It defaults to false and requires `SMARTSITE_AI_PHYSICAL_RECOVERY_ENABLED`,
`SMARTSITE_AI_SOURCE_APPLY_ENABLED`, `AI_TRACKED_FRAME_RUNTIME_ENABLED`, a database
and configured source hosts. Legacy `recovery.automaticResume` disables this path.
An instance that scales to zero cannot run the timer.

The first sweep starts after 30 seconds. Subsequent sweeps wait 30 seconds after
completion. Each sweep considers up to 128 active physical LIVE assignments on
configured Sites, with up to four concurrent checks. Over-capacity or failed
discovery skips that sweep and logs `PHYSICAL_RECOVERY_DISCOVERY_UNAVAILABLE`.
While polling is active, preview and video reads skip recovery probes. Otherwise
authorized reads drive recovery. Each previously observed host occupies one
check slot and processes its cameras in turn. New cameras are probed
independently. Host hints never replace a fresh authority check.
Crash recovery requires confirmed EXITED and repeated positive resource checks.
Background lease rotation is separate. With a paired renewal-capable host and
memory admission configured, the sweep prepares a controlled handoff when more
than 90 seconds and at most five minutes remain on a running physical lease.
It uses a fresh session and generation (12 hours) without a viewer. A brief
reader interruption is possible. Check PHYSICAL_LEASE_RENEWED or
PHYSICAL_LEASE_RENEWAL_UNAVAILABLE. A failed or uncertain handoff requires
checking the authoritative owner before manual reconciliation. Manual stops, expired assignments, browser uploads, ambiguous
ownership and unreachable hosts do not trigger restarts.

Check paired browser observations independently of the host exit code.
Run `node scripts/check-viewer-soak.mjs <directory> <start-ISO> <end-ISO> <max-gap-ms>`
on local `manager.jsonl` and `safety.jsonl` logs for the same camera. Use an
explicit UTC interval of at least 12 hours and agree the maximum time between
advancing frames before the run. Each sample records epoch milliseconds in
`ts`, media `session`, integer `seq`, `available`, `hidden`, `err` and overlay
`state`. A pass requires visible, available, error-free `aligned_exact` frames,
matching session transitions and coverage through both ends of the interval.
Both viewers must advance in every observed session and catch up with one
another within the supplied budget. Use UTC timestamps ending in Z, e.g.
`2026-12-19T16:00:00Z`, and a budget in milliseconds (e.g. 2000).
Exit 1 means incomplete or discontinuous evidence. Exit 2 means malformed
input or an unreadable file. Only aggregate measurements are printed. This
checks sampled browser continuity. Verify worker renewal separately from
host receipts and never commit raw logs.

Before Zone/PPE setup, an eligible physical camera may have no current view
or no issued bundle for its current LIVE view. A capable host advertises
`captureResumeSupported: true` on its private control endpoint. The same
supervisor can rotate an exited, untracked generation using the stored source.
It preserves the source revision and never fabricates geometry or policy.
An older host skips this path. Update Backend first because older strict
capability readers reject new fields. See [the local rollout plan](docs/camera-continuity-plan.md).
An accepted start does not prove that a fresh image or AI result has arrived.

`PHYSICAL_RECOVERY_BUDGET_EXHAUSTED` identifies a camera whose next eligible
generation could not start because it reached the process restart limit.
Repeated checks of the same blocked generation produce one warning. A changed
generation, interrupted readiness or lost scope requires a fresh observation
and cooldown before another warning. None of these resets the spent budget.
Check the source operator, memory admission and current binding before a
manual recovery. Do not repeatedly restart the Backend to clear this guard.

`PHYSICAL_RECOVERY_RESUMED` records a successful resume command. Verify fresh
video and tracked frames separately. To disable polling, remove the background
flag and restart the designated Backend process. Stopping the process drains
the current sweep and leaves the cameras under their existing ownership.

The Backend also accepts the explicit `1.1.0` unowned PREPARED receipt for a
genuinely new allowed Camera. This uses guarded first issuance, not a fabricated
previous generation or automatic owner recovery. Existing `1.0.0` owned receipts
and public RUNNING results are unchanged. The paired AI producer/operator profile
must be deployed separately; consumer support alone does not enable first-camera
setup. See [source bootstrap contract](contracts/camera-source-bootstrap.md).

## Explicit Mask policy management (source only)

The scoped management API has separate v2.1 routes under
`/api/v1/sites/:siteId/cameras/:cameraId/ppe-policy/v21`: GET/PATCH the camera
policy, POST `/initialize`, GET/PATCH `/regions/:regionId`, and POST
`/regions/:regionId/activate`. Writes require the active Site Manager assigned
to that exact Site, a replay command ID and the expected configuration version.
Existing read guards allow the scoped Safety Officer to inspect saved policies.

Initialization explicitly adopts or upgrades to v2.1 and requires choices for
all active Regions. v2.1 supports the existing five required items plus MASK;
HARNESS and HOOK remain unsupported requirements. The existing endpoints remain
five-item strict, cannot downgrade v2.1, and retain their old replay hashes.
Replaying a previous receipt never writes a downgraded revision. Geometry and
configuration mutations retain the issued schema and exact retained policies.
Saved policy is not proof of worker application or camera inference.

The existing worker `/configuration-bundle/v2` route returns the camera's
current issued schema (2.0 or 2.1), retaining service allowlists and assigned
worker authority checks. Old geometry delivery remains closed after adoption,
including during configuration counter gaps. Worker consumers must support the
returned schema before adopting v2.1.

The new explicit `tracked-v18-identification-ppe-mask` database migration
profile adds the guarded Mask storage migration to the v1.7 PPE storage profile.
It requires an explicit schema; no default profile changes or automatic migrations
occur. Startup checks its recorded migration and validated storage guard. This is
a storage/management profile: it does not install the separate MF06 authority
journal migrations and cannot replace a qualified operational authority release.
Existing authority installations and history are untouched.

The separate opt-in `tracked-v18-identification-ppe-mask-authority` profile extends
the complete `tracked-v17-identification-ppe-authority` inventory with the existing
guarded Mask migration. It retains authority journal, cutover, exact event-time
and retrospective storage; only these two complete authority profiles permit
retrospective enqueue. The storage-only Mask profile remains distinct. Selecting
the combined profile does not qualify a release or activate an epoch. See the
[combined profile boundary](docs/architecture/mask-authority-profile.md) for
capture preservation and pending release/rollover requirements.

This contribution is limited to source and isolated PostgreSQL verification.
The shared client exposes versioned methods. No authoritative per-camera Mask UI
capability/picker is enabled. The existing grouped frame inbox supplies the Safety bell: multi-PPE findings
share one frame notification and one subject case, with replay deduplication.
The legacy flat `user_notification` feed does not support Mask. Paired AI deployment, model qualification, runtime activation and production
rollout remain unverified. Only explicit Missing evidence may become an alert;
unknown or absent evidence is not Missing.

## Architecture

```text
Web (React)                      Mobile (React Native)
     \                                 /
      \                               /
       -------- NestJS Backend --------
                      |
           +----------+-----------+
           |                      |
  PostgreSQL / Neon       SmartSite AI Service
                                  |
                         RTSP / Detection
                         Tracking / PPE
                         Restricted Zones
                         Identity Experiments
                         OpenAI Evidence Analysis
```

The backend is the source of truth for Site and Zone assignments, worker and contractor state, access authorization, alert lifecycle, incident workflow, and role/data-scope enforcement. AI detections are supporting evidence, not final business conclusions.

## Technology Stack

| Area            | Technology                                |
| --------------- | ----------------------------------------- |
| Web             | React, TypeScript, Vite, TanStack Query   |
| Backend         | NestJS, TypeScript                        |
| Mobile          | React Native, Expo Router, TanStack Query |
| Database        | PostgreSQL                                |
| Hosted database | Neon                                      |
| Data access     | TypeORM (PostgreSQL)                      |
| API             | REST, OpenAPI                             |
| Monorepo        | pnpm workspaces, Turborepo                |
| Infrastructure  | Docker, Docker Compose                    |
| CI              | GitHub Actions                            |
| AI              | Separate FastAPI service                  |

## Repository Structure

```text
apps/
  web/              React web application
  backend/          NestJS backend
  mobile/           React Native / Expo application

packages/
  api-client/       Shared API client for Web and Mobile

contracts/          Cross-service contracts
docs/               Architecture decisions and repository guides
infra/              Dockerfiles and local Compose configuration
```

The current foundation contains shared infrastructure and the existing MF05/MF06 observation ingestion, Zone context and Safety evaluation modules. Further business modules are introduced together with reviewed domain workflows rather than as empty placeholders. See the [Backend guide](apps/backend/README.md) for module ownership and HTTP boundaries.

Gate configuration and registered FACE sources for Site Manager/Security are documented in [Gate registry](docs/operations/gate-registry.md). The schema cutover accepts a clean target or validated legacy Zone cameras without Gate-flow history; ambiguous legacy data requires an explicit migration plan.

## Getting Started

Shift template archival, data retention and manual checks are documented in [Shift archival (MF03/MF07)](docs/operations/shift-archival.md).
Team/worker assignment previews, finite weekly repetition and protected schedule changes are documented in [Team schedule assignments](docs/operations/team-schedule-assignments.md).

Site Managers configure shifts, schedule versions and the shifts available to each contractor.
Contractor Representatives preview, assign and change worker/team schedules within their own
active Site/Contractor scope. Both single-worker and batch assignment APIs enforce this boundary;
Site Managers can read assignments but need an explicit Contractor Representative role and grant
to assign workers. No schema migration is required for this authorization correction.

Scheduled no-shows, in-app notifications and worker calendar `ABSENT` status are documented in [Scheduled absence](docs/operations/attendance-absence.md). Apply the attendance-absence migration before enabling the updated Backend.

Planned and emergency Worker leave, retrospective reporting, contractor representative approval and Mobile entry points are documented in [Worker leave and overtime](docs/operations/worker-leave.md). Apply `LeaveNotice1795046400000` before deploying this Backend and Mobile change.

The read-only attendance summary and worker reports, rate definitions and shared client usage are documented in [Attendance reporting API](docs/operations/attendance-reports.md).

Mobile team leader roll call, compact day-calendar sheets and document viewing/submission are documented in [Team Zone attendance](docs/operations/team-zone-attendance.md). Apply the additive team-attendance migration before updating Backend and Mobile.

### Prerequisites

- Node.js **24.x**
- pnpm **12.4.2**
- Docker with Docker Compose

Install the expected pnpm version:

```sh
npm install --global pnpm@12.4.2
```

Install dependencies:

```sh
pnpm install --frozen-lockfile
```

### Run Web and Backend locally

Copy the Backend example without replacing an existing configuration, start PostgreSQL, and apply migrations (PowerShell and Linux):

```sh
node -e "const fs=require('node:fs'); if (!fs.existsSync('apps/backend/.env')) fs.copyFileSync('apps/backend/.env.example','apps/backend/.env')"
pnpm dev:db
pnpm --filter @smartsite/backend db:migrate:run
```

Start the development applications:

`pnpm dev:db` starts only the local PostgreSQL service and requires Docker Desktop to be running. It reuses the existing development volume and does not build application images.

```sh
pnpm dev
```

Default development endpoints:

| Service           | URL                                       |
| ----------------- | ----------------------------------------- |
| Web               | http://localhost:5173                     |
| Backend liveness  | http://localhost:3000/api/v1/health/live  |
| Backend readiness | http://localhost:3000/api/v1/health/ready |
| Swagger UI        | http://localhost:3000/api/docs            |

### Run with Docker

```sh
docker compose -f infra/compose.yaml up -d --build --wait
```

To include the sibling AI repository, clone `smartsite-ai` next to this repository and run:

```sh
docker compose -f infra/compose.yaml --profile ai up -d --build --wait
```

For the MF05/MF06 presentation runtime with hidden AI processes, PID identity tracking, named camera
sources and secret-safe process handling, see
[Controlled local demo runtime](docs/operations/controlled-demo-runtime.md).

The AI API is then available at http://localhost:8000.

For the face-enrollment transport demo, Compose wires the Backend's
`SMARTSITE_AI_IDENTITY_URL` to `http://ai:8000` and supplies a matching
service token. It accepts three authenticated JPEG uploads. Completion remains
honestly `AI_UNAVAILABLE` until a reviewed face model and private template store
exist; it never creates a simulated biometric profile or grants access.

Safety camera identity suggestions additionally require
`SMARTSITE_AI_IDENTITY_MODEL_VERSION` to match the enrollment model exactly and
the Worker's separate PPE and/or Zone consent. Apply migrations
`SafetyFacePurposeConsent1796774400000` and `AutomaticSafetyFaceJobs1796774400001`
before serving this Backend. New tracked findings enqueue one durable recognition
job per continuous case and purpose. The AI camera runner opts into
`SMARTSITE_AI_AUTO_FACE_JOB_DRAIN=true` once for all its cameras and polls
`POST /api/v1/integrations/ai/safety-face/jobs/drain` using its service token and
current camera-generation secret. One request processes at most one job; matching
reads a verified original PERSON crop outside database transactions, independently
of camera capture/inference. Failed jobs have at most three attempts with expiring
leases. Camera frames and repeated alert delivery do not enqueue duplicate jobs.

Face matching checks the selected PERSON against every detected PERSON in the
verified complete frame, including subjects delivered in other frame parts.
Overlapping person boxes or incomplete/invalid person geometry make Face
unavailable; this conservative check cannot exclude an undetected background
person. Finalization rechecks the complete-frame context before saving a match.
This does not change PPE evidence or turn an unknown identity into a Zone denial.

The frame inbox returns cached `cases[].faceSuggestions` before anyone opens a
case. The scoped `POST .../face-suggestion` only reads this cache; opening a case
never starts recognition. Every read rechecks active Worker, profile revision,
purpose consent and human decisions. Conflicting PPE/Zone matches are hidden.
Suggestions never create another alert/unread notification, resolve identity or
grant Zone access. Missing configuration, consent, a usable face or a match remains
unavailable. Existing manual identity-card responses stay unchanged. The legacy
MF06 access-assessment Face adapter remains separately controlled by
`MF06_FACE_MODEL_VERSION`; enabling suggestions does not enable that adapter.

### Worker onboarding and document review

Contractor Representatives save intake drafts for their Site and Contractor. They select complete
rows to create linked Worker accounts and queue email credentials. A separate batch action sends
prepared certificates to Safety. Workers update their own profile and both citizen ID images.
Safety reviews original certificates independently of the personal profile.

Labor insurance and a health certificate are required. The Representative declares whether the
Group 3 safety card is required. Safety confirms the official dates and provides a reason when
returning a certificate. Approved originals remain effective until they expire or Safety approves
their replacements. Representatives may request advisory AI analysis of draft certificates.

The Backend validates originals in a private store. For native development, put Poppler's
`pdfinfo` and `pdftoppm` on PATH. The container includes the tools. Apply
`WorkerOnboardingBatch1795737600000` before deploying the updated Backend, Web and Mobile clients.
See [Worker onboarding](contracts/mf01-worker-onboarding.md) and
[Worker documents](contracts/worker-documents.md) for permissions, retries and migration details.

### Account-linked face enrollment

Representatives manage worker status and supervised face enrollment in **Manage worker records** on Web.
The Worker confirms consent during registration. Mobile shows the Worker face status. The Backend
generates the Worker code on creation and keeps existing codes.

Worker entry is evaluated for the Site through the same Face, QR and manual checks at every gate. An approved current Site assignment, valid Worker documents and Contractor participation remain required. There is no separate Worker gate-permission screen or grant. Gate IDs still identify the place of passage and bind QR fallback sessions; visitor visits remain bound to their approved gate. Zone permissions retain their separate scope and rules. Storage changes are applied through the registered [database migrations](apps/backend/src/database/migrations).

Face Enrollment is account-first: search/select an existing active account for the current site,
then enroll its face. `POST /api/v1/sites/:siteId/workers/for-account` idempotently prepares the
internal worker linkage; it never creates a login account or grants entry permissions.
Worker assignments apply to the Site; they have no gate restriction column.
Only face scans resolved to a worker/account persist a decision in `gate_access_log` before acknowledging it.
Gate Desk first checks camera brightness locally, then polls an authenticated, non-persisting face-presence endpoint. Two stable observations trigger verification once; transient face continuity suppresses repeat scans until a different face appears or an observed empty frame persists for two seconds. Continuity is technical evidence, not identity or permission. The opt-in demo uses bounded AI RAM only (128 sessions, 30-second idle expiry); no presence JPEGs/embeddings are stored in DB/files. Camera selection/restart is available; covered/underlit cameras must be physically corrected. Clear explicitly starts a fresh test session. Real-camera continuity accuracy is not yet validated.
Unknown, low-confidence, poor-quality and unavailable scans without an identified account are not retained.
Authorized site gate operators can read the latest 50 records through
`GET /api/v1/sites/:siteId/gates/:gateId/access-logs`; Gate Desk shows these DB records,
including denied scans of identified people. These are software access decisions, not proof of physical passage.
Worker QR fallback is implemented in Site Access on the responsive Web portal. Inconclusive face
verification creates a five-minute fallback session. For unavailable hardware, the authorized gate
operator explicitly reports `CAMERA_UNAVAILABLE` and opens a session. The worker signs in, selects
the same site, enters the operator's session code in **QR của tôi**, and presents the generated QR.
The opening operator scans/confirms at the same gate and direction. Backend checks the account,
worker, face profile, contractor participation and current Site eligibility; QR does not bypass a
denial. QR decisions persist as `method: QR`. Manual identity verification requires an authorized
Security officer, an explicit reason and a separate passage confirmation.

Admin **Site Setup** creates Sites and assigns their Site Manager. Each Site may have only one manager assignment; a newly created Site can await assignment. Disabled managers retain ownership until their assignment is explicitly removed or moved. **Contractors & Zones** is available to the assigned Site Manager, who can create multiple contractors, create or assign their representatives, create Zones and grant contractor Zone permissions within that Site. The manager page has Contractors, Representatives, Zones and Contractor Zone Assignments tabs, with New Zone and Assign Zone shortcuts. It does not mount Worker Zone permissions, attendance or timesheet views. Manager-only accounts have no Site Access navigation; direct /access and /workforce URLs redirect to /site-setup. Contractor Representatives retain Attendance & Access. Representative account creation and contractor linkage are atomic; managers cannot create other account roles or list accounts in other Sites. Admin cannot provision contractors, representatives or Zones through these setup APIs. Legacy unscoped contractor provisioning routes are denied; use the scoped Site routes.

Apply migration `SingleSiteManager1791936000000` before deploying this Backend/Web change. It creates a unique index on Site Manager assignments, including disabled accounts. If historical Sites have multiple managers, migration fails without removing assignments: the team must explicitly resolve ownership before retrying. Rollback removes the index without altering assignments. Existing contractors, representatives and Zones are preserved. For first-time MF05/MF06 demo setup, preconfigure the demo Zones through the assigned Site Manager, or provide SMARTSITE_DEMO_MANAGER_USERNAME and SMARTSITE_DEMO_MANAGER_PASSWORD alongside the existing Admin variables; the script uses the manager session only for Zone creation.

Before registering visitors, an Admin opens **Site Setup**, selects the site and uses **Assign Site
Manager → Create New Site Manager**, or assigns an existing manager. Assigned accounts show whether
they are disabled or ready to approve. An active assigned manager makes the site ready for visitor registration. Site Setup loads every page of
sites, accounts, contractors and representative assignments, and reports unavailable data.
New accounts and password resets use the supplied password immediately, without a mandatory password-change screen. The optional password-change API still verifies the current password and revokes existing sessions; resets also revoke old sessions. Migration `OptionalPasswordChange1791676800002` clears legacy requirements without changing passwords, account activation or roles. Rolling it back restores the old column default but does not add requirements to existing accounts. The manager setup UI does not expose Site Access or Visitor Passes. The existing visitor approval APIs still require the assigned Site Manager; this UI change does not alter their Backend authorization.

To release a Site's manager assignment, an Admin selects the Site, opens **Manage Site Managers** and confirms **Revoke Site Manager**. Only that Site role is removed; other roles are preserved, and the affected user's sessions are revoked when the assignment is removed. A user can temporarily have no roles. Repeating the same revocation is safe and does not remove a subsequently assigned manager. A Site without an active manager cannot accept new visitor registrations until another manager is assigned.

Site Manager forms generate Contractor and Zone codes on the Backend. The Dashboard shows real Site-scoped Contractor/Zone totals and opens Contractor details with active teams, Workers, dated Zone grants and scheduled teams. See [management API semantics and compatibility](docs/site-manager-overview.md); team grouping uses the current roster and schedule data, with a visible date/timezone selector.

Contractor details now show dated Zone assignments under each team, separately from Contractor Zone grants. Global Admin **Site Setup → Contractor Site directory** lists a Contractor's participation intervals across Sites with status and pagination. These reads retain role/data scope checks; manager-only accounts cannot query the global directory. Deploy Backend before Web; no schema migration is added. See [MF03/MF07 API flows](docs/mf03-mf07-api-flow.md) for fields and remaining historical limitations.

Visitor registration is available at `/visits/register`, without a login. Visitor/contact details appear
before site/gate/host/schedule details. One representative provides an email address and registers
the site, group size, contact, host, requested area, gate and schedule. Groups of two or more must
include exactly that many names and 12-digit citizen IDs, including the representative if attending.
Visitors can enter the list manually or import the first sheet of an `.xlsx` workbook (up to 2 MB,
1,000 visitors); a localized template is available. IDs must be unique and retain leading zeros.
The request appears in
**Visitor Passes** for the Site Manager assigned to that site; only that scoped role may approve or
reject it. A site without an active
Site Manager rejects registration. The representative saves the private tracking link returned after
submission, then opens it to see approval and the real QR pass. Approved visitors receive a stable,
random eight-character booking code and QR with no automatic token expiry. Refresh retains the
same code. Entry still requires approval, the approved site/gate and schedule; cancellation blocks
entry and departure remains possible for people already inside. Worker fallback QR remains five-minute,
single-use. Visitor codes are stored as a lookup hash and authenticated ciphertext, with a purpose-specific
key derived from `AUTH_JWT_SECRET`; preserve this secret across restarts to recover existing visitor QRs.
Security scans by camera, uploaded QR image or manual booking code, loads the roster, selects actual
arrivals/departures and can replace an absent visitor's name/ID on entry. Names at checkout must match
entry. The backend locks each visit, checks the roster version, rejects duplicate IDs, invalid slots,
excess counts and inconsistent presence, and binds retries to one passage. History has one record per
passage with actual headcount and expandable identity/replacement snapshots. Earlier count-only visits
retain their whole-group/manual-reconciliation path. Requested area remains subject to Site Manager
approval; QR does not bypass Zone policy. Keep the tracking link and code with the representative.

To email the QR as a PNG attachment after approval, configure backend-only `RESEND_API_KEY` and
`RESEND_FROM_EMAIL` together, using a sender verified in Resend. Both can remain blank for local
development without outbound email. Email uses the registration language (English/Vietnamese).
An approval persists the outgoing request before sending, uses a provider idempotency key, and retries
transient failures with backoff up to five attempts. The Site Manager can retry a failed email from
Visitor Passes. `SENT` means Resend accepted the request, not confirmed inbox delivery. A failed email
does not undo approval; the visitor can still use the private tracking page.
See [visitor QR and Resend setup](docs/operations/visitor-qr-email.md) for configuration and rollout.

Apply migration `VisitorRoster1792022400000` before the updated Backend/Web (after the existing QR/ERD migrations). Browser QR scanning requires
camera permission and HTTPS or localhost. If the face camera is unavailable, use another scanning
device, an uploaded QR image or a scanner/manual token. Worker QR is available through Web on a
phone; it is not an Expo native QR screen.

Face templates now live as encrypted ciphertext in PostgreSQL `face_profile.encrypted_template`.
`worker.user_id` links an explicitly selected account to the worker; `face_profile.user_id` records
the account at enrollment. Raw photos are transient. The Fernet key stays in the AI runtime as
`SMARTSITE_AI_IDENTITY_TEMPLATE_ENCRYPTION_KEY`, never in the database or browser.

An Admin selects an active site-assigned account (or global Admin) in Face Enrollment.
The Backend reuses its linked worker or prepares an internal worker automatically.
The lower-level `PUT /api/v1/sites/:siteId/workers/:workerId/account` endpoint remains available
for explicitly linking an existing worker with `{ "userId": "<account UUID>" }`.
Each account may link to one worker per site. Changing an existing link to another account is rejected.
Then capture three samples with consent. The Backend atomically saves the encrypted template,
account, profile metadata, and completed session. A matching face resolves the worker and account;
Site entry still depends on the Backend's contractor and assignment policy.

Each guided capture has an explicit 3-second countdown, a frozen photo preview and a server quality result.
Enrollment and Gate Desk support camera selection/restart, release stale or disconnected streams, and reject dark/blank feeds before upload. Camera readiness is only a usability guard; server-side face and target-angle checks remain authoritative.
The capture target is required: missing or invalid `target` is rejected rather than silently checked as front-facing. Older browser clients must refresh before enrollment. Completion failures preserve allowlisted quality reasons, including the failed pose and inconsistent samples; the UI does not claim a measured 15-degree yaw.
Only an accepted photo enables the next angle; failed checks explain lighting, sharpness, framing or
relative pose. The AI rechecks front/left/right and sample consistency before producing a template.
Quality/landmark thresholds are demo heuristics, not calibrated yaw measurements or liveness protection.

Deploy the Backend migration `AccountFaceTemplates1790899200000` and both updated services together.
Legacy file-backed active profiles become `NEEDS_REENROLL`; select their account and enroll again.
Old local template files are preserved and are no longer read. Disabled accounts, removed site roles,
inactive workers and revoked profiles are excluded from matching. Revocation clears DB ciphertext.
AI restarts retain enrollment because the templates come from PostgreSQL, but all AI instances must
use the same encryption key and compatible model. Losing/changing the key requires reenrollment.

### Mobile Development

Site Managers can edit and soft-delete Zones from **Contractors & Zones → Zones → Configured Zones**.
Name and policy/PPE edits have separate save actions; the existing permanent policy lock after a camera Region is linked remains enforced.
Deleting a Zone requires confirmation and is blocked by unrevoked Contractor/Worker access assignments, pending/approved Worker assignments, future visitor access or active camera Regions.
Apply `ZoneSoftDeletion1794355200000` before deploying the updated Backend. Deleted Zones are excluded from active selections; historical references are retained. The migration also prevents new Zone references racing with deletion. There is no restore action in this release.

See [apps/mobile/README.md](apps/mobile/README.md) for Expo development instructions.

Mobile now connects Worker and Contractor Representative authentication, scoped schedules/attendance/requests, Worker onboarding/teams/Zone permissions, face enrollment, notifications and assigned safety work to the shared Backend APIs. See the Mobile guide for the exact supported operations and permission boundaries. Automated checks include mobile session/workflow tests and Android/iOS JavaScript exports. Emulator, simulator, and physical-device validation remain separate steps.

## Environment Configuration

Example environment files are provided where required.

The backend validates environment variables with Zod and defaults to local PostgreSQL for development. Only development loads `apps/backend/.env`; production and test ignore it. Set `NODE_ENV` in the process before importing the application. For hosted Neon environments:

- Runtime services use `DATABASE_URL` (pooled TLS connection).
- TypeORM migration CLI commands prefer `DIRECT_URL`, then `DATABASE_URL_UNPOOLED`, within the selected environment source. Process environment values take precedence over the local env file. Neon pooled URLs fail closed when no direct URL is available.
- For local Neon development, link the project and pull only its PostgreSQL variables into the Backend's gitignored `apps/backend/.env`; see [apps/backend/README.md](apps/backend/README.md).
- Deployed environments must supply the same variables through their secret manager.

Production configuration must provide explicit database, browser-origin and AI service-token settings. Secrets must not be committed to Git. The [Backend guide](apps/backend/README.md) documents logging, request IDs, error responses, rate limits and PowerShell/Linux commands.

## Development Commands

```sh
pnpm dev
pnpm dev:web
pnpm dev:api
pnpm dev:mobile
pnpm build
pnpm typecheck
pnpm lint
pnpm test
pnpm check
```

Additional validation used before pull requests:

```sh
pnpm peers check
pnpm --filter @smartsite/mobile check:dependencies
```

## Testing and Quality Gates

Application CI currently verifies:

- frozen dependency installation;
- dependency peer checks;
- ESLint and TypeScript checks;
- automated tests;
- Web and Backend builds;
- React Native JavaScript exports;
- TypeORM configuration and database validation;
- Docker image builds;
- PostgreSQL readiness;
- application container smoke tests.

Pull requests run these checks only for affected workspaces. Web, Backend and Mobile
changes select their own suites; shared package changes also select their indirect
consumers from workspace dependencies. Contracts select all three applications.
Lockfile, shared tooling and unclassified changes select the full suite. Ordinary
documentation-only PRs skip application jobs. Pushes to `main` and manual runs always
run everything. The `verify` check requires every selected job to succeed, including
container smoke checks; a selected skipped or cancelled job is not a passing check.

Web-only container checks start the static Web image without Backend or PostgreSQL.
Backend checks use isolated PostgreSQL, run the already compiled migration CLI and
reuse the unit-test compilation for sequential integration tests. Only the pnpm
store is cached; database tests and Backend test preparation always run. Local
`pnpm check` remains the full repository check. CI selection and its regression
tests live in `scripts/ci-checks.mjs` and `scripts/ci-checks.test.mjs`.

Backend integration tests use a separate PostgreSQL 18 service with ephemeral storage, never the development volume or Neon. To run them locally:

```sh
node -e "const fs=require('node:fs'); if (!fs.existsSync('apps/backend/.env.test')) fs.copyFileSync('apps/backend/.env.test.example','apps/backend/.env.test')"
docker compose -f infra/compose.yaml --profile test up -d postgres-test --wait --wait-timeout 60
pnpm --filter @smartsite/backend test:integration
docker compose -f infra/compose.yaml --profile test down
```

Only `TEST_DATABASE_URL` from the process or the explicit Backend `.env.test` is accepted, with local host and `smartsite_test` user/database. The test runner applies migrations once before sequential integration files. Backend unit files also run sequentially to bound bootstrap/memory contention; concurrency within explicit race tests is preserved. Unit/HTTP tests set `NODE_ENV=test` before imports and discard inherited runtime configuration. See the [Backend guide](apps/backend/README.md) for the complete quality and Compose readiness checks.

Architecture quality is enforced through module boundaries, authorization, validation, tests, auditability, and integration contracts rather than folder structure alone.

## API Documentation

Swagger is available only in development at `http://localhost:3000/api/docs`; it is disabled in test and production.

Shared client code lives in [packages/api-client](packages/api-client). Business contracts will be introduced alongside their corresponding domain modules.

## AI Integration

The intended safety flow is:

```text
Camera
  -> detection and tracking
  -> AI detection event
  -> NestJS Backend
  -> business validation and deduplication
  -> OpenAI supplementary evidence analysis
  -> authorized human verification
```

For restricted-zone monitoring, identity and authorization are separate concerns. A person may remain unidentified; Site/Zone permission is decided by the backend using business data.

## Project Status

**Current phase: runnable project foundation.**

Implemented:

- Web, Backend, and Mobile application foundations;
- TanStack Query integration;
- shared API client foundation;
- validated backend configuration;
- PostgreSQL connectivity and readiness checks;
- Docker-based local environment;
- CI pipelines and automated foundation tests;
- integration point for the separate AI service.
- canonical MF05/MF06 technical-observation contract and RFC 8785 hashing;
- TypeORM MF05/MF06 domain schema and reviewed migration;
- authenticated AI event ingestion with raw-event preservation, idempotency, context validation, and durable alert grouping.
- JWT access/rotating-refresh authentication, global Admin plus Site-scoped role assignments, Admin configuration APIs, and camera-scoped AI configuration reads.
- Site-scoped Admin/Safety Officer alert read and review APIs, including curated source-observation/evidence metadata without exposing raw AI payloads or storage URIs.
- authenticated exact-frame JPEG access through a bounded local development adapter; the Web contract remains storage-neutral for a later object-storage adapter.
- companion AI worker support for finite video, laptop camera, and RTSP sources through the locked YOLO11s detection, tracking, PPE, and restricted-zone pipeline.

Not yet implemented in this foundation:

- áp dụng role theo Site vào từng workflow nghiệp vụ (Auth/Users đã quản lý assignment; Shift/Schedule configuration now supports Site Manager Site scope) và scope Contractor/Zone;
- full workforce, attendance, and incident workflows;
- production Neon integration;
- production multi-camera operations and benchmark evidence;
- MF06 worker identity and Site/Zone permission resolution;
- production object evidence storage and retention;
- OpenAI API calls.

These capabilities are intentionally developed through dedicated feature pull requests after the foundation is merged.

## Documentation

Architecture decisions and technical baselines are maintained under [docs/architecture](docs/architecture).
The verified local YOLO11s-to-alert demonstration is documented in the
[MF05/MF06 end-to-end runbook](docs/operations/mf05-mf06-local-demo.md).

Configuration and processing boundaries for the optional worker are described in the
[tracked camera runtime guide](docs/operations/tracked-frame-runtime.md).

The optional Officer-to-Manager subject identification workflow, evidence publication and
explicit rollout profile are described in the [identification workflow guide](docs/operations/safety-identification-workflow.md).

Per repository policy, generated task plans, execution specs, and working documentation are local-only artifacts and are not committed to Git.

Contribution conventions are documented in [CONTRIBUTING.md](CONTRIBUTING.md).

## Academic Context

SmartSite is developed as a SEP490 capstone project. Public repository visibility supports collaboration and technical review; it does not imply production readiness or certification for real-world construction-site safety operations.
