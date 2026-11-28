# Experimental camera source connection workspace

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

The workspace separates a host webcam/USB device, an IP camera with RTSP and
separate credentials, an approved recorded video (REPLAY), and this browser's
camera. The latter is explicitly unavailable until media ingestion is implemented.
Changing draft, site, camera or session invalidates the prior test result.

A successful test shows a real image but does not save source changes or start
AI. Host capabilities advertise `applySupported=false`. Encrypted durable source
settings, generation-bound apply/rollback, reference-image invalidation and the
browser transport are unfinished. Do not use this feature flag as evidence of a
complete deployed camera onboarding flow. See companion AI `docs/source-control.md`.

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
