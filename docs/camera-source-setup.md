# Camera source connection workspace

The existing camera registration fields describe a camera; they do not establish
video transport. Enable `VITE_SMARTSITE_ENABLE_SOURCE_SETUP=true` to show the new
connection workspace for the selected registered camera.

Configure `SMARTSITE_AI_SOURCE_HOSTS` as a JSON array of operator-owned entries:
`{"id":"edge-demo","label":"Site AI computer","siteIds":["11111111-1111-4111-8111-111111111111"],"origin":"https://ai.example.invalid"}`.
The default is an empty list. Only HTTPS is accepted in production; HTTP loopback
is permitted for local development. The AI service token stays on the Backend.
Origins and tokens are never sent to the Web app.

`GET /api/v1/sites/:siteId/cameras/:cameraId/source-hosts` lists scoped host
capabilities. `POST` to the same path plus `/:hostId/probe` tests a source.
Only the assigned Site Manager can test; authorized camera readers can inspect
capabilities. Authentication is checked again after the upstream operation.
Requests and responses are bounded, redirects refused, and cancellation propagated.
The Web app uses the shared API client and shared source-setup DTOs.

When multiple eligible hosts are available, the RTSP form can use
`POST /api/v1/sites/:siteId/cameras/:cameraId/source-hosts/probe` with the same
RTSP draft. The Backend attempts compatible, apply-capable hosts configured for
the camera's Site within one request deadline. It returns `hostId`,
`sourceRevision` and `result`. The apply command uses that host, revision and
receipt together. Connection testing grants no activation or additional camera
access. Web enables automatic testing only when the Backend advertises
`automaticRtspProbeSupported` on an available host. An older Backend retains the
existing explicit-source test flow.

Automatic testing rejects malformed URLs and unpaired credentials before host
I/O. A valid RTSP target outside one host's network policy, or that host's source
test timeout, can fall through to another approved host within the same deadline.
Only the exact bounded `SOURCE_NOT_ALLOWED` and `SOURCE_TEST_TIMEOUT` probe errors
qualify; unrelated malformed responses, host authentication errors and ownership
conflicts stop the attempt. User/Site authorization remains mandatory. Failed
probes create no source activation or reusable apply receipt; only the successful
host's receipt and revision can be applied. Manual host probes preserve their
existing public status codes.

The workspace separates a host webcam/USB device, an IP camera with RTSP and
separate credentials, an approved recorded video (REPLAY), and this browser's
camera. Browser capture requires Backend `BROWSER_CAMERA_UPLINK_ENABLED=true` and
its migration. The scoped browser-uplink status controls availability independently
of physical source hosts. Local devices are listed before capture and refreshed
when the browser reports a device change. Camera permission is requested on Start.
Changing draft, site, camera or session invalidates the prior test result.

A successful probe returns a reference image. Applying that exact receipt requires
an apply-capable host and the current source/camera revision. A host that cannot
activate a source remains test-only.

Browser capture uses the selected device on the computer opening the website.
The capturing tab and its authorized login session must remain active. Scoped
viewers receive that camera's uploaded frames. Logging out, stopping capture or
losing ownership ends the source. Another viewer never becomes its producer
automatically. Access requires HTTPS or a supported local secure context.

An actively uploading browser capture refreshes its login credential 60 seconds
before the server-provided expiry. On a compatible Backend, the browser negotiates
the public `smartsite.browser-camera.reauth.v1` WebSocket subprotocol and uses the
`ready.supportsReauth` capability to renew the credential on the existing stream.
The Backend retains the camera lease and AI upstream connection only after the
new credential passes the same user, login session, Site role, camera, lease and
current-generation checks. Frames keep their original freshness and per-frame
authorization checks; credential renewal does not extend the capture lease by
itself. Renewals have correlated request IDs, a bounded timeout and a shared
one-second minimum interval; queued token changes coalesce while frames continue.

Legacy clients receive the original `ready` message without an extra capability.
A new client connected to an older Backend uses its existing reconnect fallback;
an echoed subprotocol alone never enables renewal. Proactive refresh runs only
while a browser capture is uploading and stops with that capture. This reduces
credential-expiry interruptions; it is not a guarantee against network failure,
browser suspension, camera permission loss or frame-processing delay.

RTSP sources require a reachable camera network and credentials. Host USB devices
and approved video files belong to the selected source host. Browser-local USB
cameras can use browser capture instead. Docker Desktop USB access requires
platform configuration. A container does not inherit every host camera.

Operators configure infrastructure eligibility once in `SMARTSITE_AI_SOURCE_HOSTS`
and the corresponding AI source-control scope. Exact Site UUID lists remain the
default restricted mode. An explicitly shared operator can use Backend
`"siteIds":["*"]` paired with AI host `"scopes":[["*","*"]]`; newly created Sites
then use that same running service without per-Site environment edits. Mixed
wildcard/UUID lists are rejected. This infrastructure setting grants no user
permissions: active role, requested Site, registered camera, source/capture lease
and current generation checks still apply. Without an eligible reachable operator,
physical source testing/processing remains unavailable. Registration alone does
not prove connectivity, inference or deployed readiness.

# Resume an accepted monitoring configuration

Source replacement and configuration resume are separate operations. The opt-in
Manager endpoint `POST /sites/:siteId/cameras/:cameraId/source-hosts/:hostId/resume`
accepts only command ID, expected source revision and accepted configuration version.
Backend binds the current generation/session, immutable bundle hash and current view
under the Camera issuance lock. It does not retire the confirmed view or rewrite
geometry. Stale state, revoked access and unavailable ownership fail closed.

AI must explicitly advertise `configurationResumeSupported`; omitted means false.
Only a positively owned saved LIVE source can resume. Before inference, a reviewed
worker command must verify the required new generation/session and exact fetched
configuration manifest. A generic executable/readiness callback is insufficient.
The optional canonical source-control child profile is POSIX-only pending reviewed
Windows credential ACL handling; it does not bootstrap ownership or replace the
initial source/reference-authoring flow. Existing Windows demo composition remains
a separate local validation, not a qualified portable deployment profile.

Authenticated internal `POST /resume-status` preserves command-bound replay metadata.
Backend accepts only exact `SOURCE_RESUME_NOT_FOUND`404 as a new command; missing
routes, foreign scope, uncertain startup and superseded commands never trigger a
new issuance. Completed retries require current owner/session/configuration match.
No source credential or generation secret is returned to the browser.

The UI action applies saved PPE/regions, not edits to the connection form. `STARTED`
is distinct from configuration ACK, fresh frames and model quality. Only application
status queries are refreshed; refreshing configuration-reference would change the
view. Runtime opt-in, canonical paired contract provenance and camera acceptance
remain release gates; source-only tests do not activate a host or camera.

### Trusted camera identity for source-control hosts

After authorizing the caller's exact Site/camera scope, Backend source-control
requests include `X-SmartSite-Camera-Id` with the registered internal Camera UUID.
The Site and external camera ID remain in the existing scoped URL. The header is
server supplied; the browser cannot use it to override authorization. JSON request
and response shapes are unchanged, and exact-profile legacy hosts may ignore it.

A host supporting dynamic camera templates must authenticate the Backend call,
validate its configured Site policy and bind the external/internal camera IDs
consistently. Capability reads must not allocate per-camera files, preview ports
or hardware leases. Dynamic source allocation is an explicit host capability;
this header alone does not assert AI readiness or create an assignment.

## Automatic browser worker host (operator configuration)

The capturing user selects the webcam in their own browser. The trusted source
operator handles AI processing for that registered camera; the browser never
chooses a processing host or receives its credentials. Before enabling automatic
processing, install the reader/physical assignment migrations and configure a
reachable trusted Site host on the Backend. These are operator permissions; a
camera ID alone does not grant a host access to another Site.

For SmartSite Backend's current single-token AI adapter, the operator's
`SMARTSITE_AI_SOURCE_CONTROL_TOKEN` and `SMARTSITE_AI_PREVIEW_SERVICE_TOKEN` must
both match Backend `SMARTSITE_AI_SERVICE_TOKEN`. The separate AI-to-Backend
credential must match the Backend service authentication configuration too.
Keep these values only in server/host secret storage. Operator APIs may support
separate tokens, but that does not imply this Backend adapter selects two tokens.

A reviewed operator profile opts into a small browser worker preview-port pool
using `browserWorkerPreviewPorts`. Keep those private loopback ports distinct
from the control port, template preview port and enrollment preview ports.
The template supplies approved model/runtime paths; requests cannot provide a
command, model, executable, Backend URL or filesystem path. New camera manifests
and private handoffs are derived by the host and scoped to the issued generation.

Deployment must preserve the exact Backend/AI protocol pairing. Source test
success is not an assertion that the hosted website has installed migrations,
configured host scopes/tokens or is already serving the new revision.

### Connection ownership on Neon

Camera dispatch and source activation retain session advisory locks while making
remote calls outside database transactions. Neon transaction-pooling connections
cannot own those locks. For these lock sessions only, the Backend derives the
direct Neon endpoint by removing the `-pooler` hostname suffix, preserving the
same credentials, database, TLS parameters and configured schema. Each owned lock
uses one bounded direct connection, released after confirmed stop or completion;
ordinary application queries continue using the configured pool. Direct-connection
failure does not fall back to an unsafe pooled lock. Other providers must supply
a connection that supports session state for camera operations.

### Background execution on Cloud Run

Browser worker progress can run inside the capturing Manager's authenticated
`GET browser-uplink/status` request. The caller must poll that endpoint separately
while uploading; frame uploads never await worker startup or renewal. Status
authorizes the Site/camera before advancing only that camera, coalesces concurrent
work and awaits the lifecycle task before responding. New dispatch requires a
fresh uploaded frame and an issued configuration. `POST browser-uplink/stop`
also awaits owner reconciliation, including a start already in flight.

This paired client/server path supports request-based CPU allocation without
depending solely on background timers. Keep the current dispatcher deployment
at one instance: its owner map and reader-renewal tasks are process-local. An
older client that does not poll status still depends on background CPU. Closing
a browser without delivering its stop request also leaves cleanup dependent on
subsequent requests, background execution or instance shutdown; expiry and
durable ownership fences continue to deny unsafe reuse. This does not convert
other background jobs into request-driven work or prove live camera throughput.

Review billing, instance limits and other background jobs with the deployment
owner before changing infrastructure. See Google's
[billing settings](https://docs.cloud.google.com/run/docs/configuring/billing-settings)
and [minimum instances](https://docs.cloud.google.com/run/docs/configuring/min-instances).

## Live viewing capacity (M1)

Assigned physical cameras on metadata v2 multiplex up to eight simultaneous
viewers per camera, sixteen physical viewers per Backend process. The independent
upstream budget stays at two per camera and four per process. Browser uploads,
static sources and legacy modes keep the existing upstream limits. A saturated
budget still returns 429. This does not change Site roles or permissions.

Only readers of the same Site, camera, external ID, host, origin, generation
and session share bytes. A late join skips partial input and metadata for
pre-join pixels. Each viewer keeps independent authorization, frame validation,
Face matching and expiration. A slow subscriber loses its bounded queue rather
than blocking other readers. The last subscriber disconnects the upstream.
Workers still own RTSP capture. Sharing video across Sites requires a separately
approved physical relay and distinct Site camera registrations on the AI host.
