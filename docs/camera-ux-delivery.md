# SmartSite Camera, Monitoring, Zone, PPE & Safety UX Delivery Plan (M1–M9)

> **Scope & Authority:** UI/UX delivery plan for `apps/web` paired with [Camera continuity](camera-continuity-plan.md), [Safety Face consent](safety-face-receipt-store.md), [Production readiness plan](camera-delivery.md), and [AGENTS.md](../AGENTS.md).
> **Trust Boundary:** The SmartSite Backend owns authentication, Site/Contractor/Zone scope, access authorization, alert lifecycle, and verified worker identity. AI produces technical observations only; UI never infers permission, live video health, or identity from saved metadata, track IDs, or unverified `CANDIDATE_REFERENCE` matches.

## Cross-Cutting UX & Engineering Standards (Mandatory Across M1–M9)

| Dimension                                           | Mandatory Standard                                                                                                                                                                                                                                                                                                                                                                |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Product contract**                                | Register once → watch live video immediately without Zone/PPE prerequisites → add/edit Monitoring areas, Zone access policy, and PPE policy independently → inspect honest, scoped alerts in the Safety inbox.                                                                                                                                                                    |
| **Bilingual EN / VI**                               | Every visible label, status, error, and disclosure ships in both English and Vietnamese via `registerFeatureCatalog`. Vietnamese UI must use natural domain terms and must never expose internal tokens (`worker`, `Backend`, `v2`, `UUID`, `edge worker`, `Source ID`) outside explicit technical disclosures.                                                                   |
| **Accessibility (WCAG 2.1 AA)**                     | Semantic landmarks (`nav`, `region`, `dialog`, `ul`), honest live announcements (`role="status"` vs `role="alert"`), explicit `aria-describedby` / `aria-current="step"` / `aria-invalid`, full keyboard operation, visible focus rings (`focus-visible:outline-2`), focus moved to error/recovery region after failed submit, and color never used as the sole status indicator. |
| **Mobile & Responsive (320–390 px & 1080–1366 px)** | Primary and interactive controls use minimum 44 px (`min-h-11`) touch targets on mobile, zero horizontal overflow, `[overflow-wrap:anywhere]` on dynamic Site/Camera/Zone/Worker names, flat compact action rows without nested card soup, and progressive `<details>` disclosure for technical IDs/revisions.                                                                    |
| **Scope & Error Discipline**                        | URL carries active `siteId`, `cameraId`, and task context (`action`). Switching Site/Camera/Zone or receiving `401`/`403` fails closed immediately: clears dependent selections, drops stale async responses, strips secrets (RTSP passwords, tokens), and never caches personal names after removal/revocation.                                                                  |
| **Evidence Honesty**                                | Automated Vitest/JSDOM suites verify UI behavior, scope boundaries, copy, and error recovery only. Real RTSP cameras, GPU throughput, model recall/precision, and consented human trials remain separate hardware/operational acceptance gates.                                                                                                                                   |

---

## M1 · Camera Registration & Connected RTSP Watch-First Setup

Aligned with **Task 1** (viewing live frames before AI/Zone/PPE configuration).

- **Target Surface:** `apps/web/src/components/cameras/` (`CameraSetupView.tsx`, `CameraSetupContextPanel.tsx`, `CameraSourceSetupPanel.tsx`, `CameraRegistrationDialog.tsx`, `camera-source-copy.ts`).
- **Core UX Flow:**
  1. Registering a camera requires only human name + code (optional auto-generated opaque connection ID) and rejects RTSP URLs or credentials inside metadata fields.
  2. In **Connect camera**, selecting **IP camera / RTSP** validates `rtsp://` / `rtsps://` syntax, tests connection to display an unapplied preview receipt, and requires explicit confirmation before replacing a shared physical source.
  3. **Immediate Watch Action:** The moment an RTSP/physical source is connected (`applying.isSuccess`) or detected as already bound (`PHYSICAL_SOURCE_BOUND`) on an active `ZONE` camera — even with **zero Zones, zero regions, and zero PPE policy configured** (`CONFIGURATION_NOT_ISSUED`) — the setup workspace presents an immediate, unmistakable **`Watch live video` / `Xem trực tiếp`** primary action preserving exact `siteId` and `cameraId` (`/ppe?siteId=...&cameraId=...`).
  4. Optional **Configure monitoring areas** stays available as a secondary action (never telling the user they must configure regions/PPE _before_ watching video).
  5. Status language strictly separates: _Registered metadata (vN)_ vs _Tested preview (unsaved)_ vs _Source activation acknowledged_ vs _Live frames arriving_ vs _AI rules applied_.
- **Accessibility:** Status banners use `role="status"`; RTSP validation errors bind via `aria-invalid` + `aria-describedby`; `Watch live video` uses SPA `<Link>` inside Router context (fallback `<a href>` standalone) without duplicating the `<nav aria-label="Open monitoring">` landmark.
- **Mobile (320–390 px):** Stacked banner actions with `min-h-11` full/auto width buttons, no `text-[11px]` on primary text, RTSP credential fields stack 1-column on mobile and 2-column on desktop.
- **Error Recovery:** RTSP `400`/`409`/`503`/`504` preserve the entered URL draft without applying; `401`/`403` clear password and revoke immediately; `INACTIVE` camera, `GATE` camera, missing `siteId`/`cameraId`, cross-site mismatch, or missing `canOpenMonitoring` fail closed and never render a fake watch link.
- **Acceptance Criteria:**
  - Automated (Vitest): connected RTSP (`applying.isSuccess` and `PHYSICAL_SOURCE_BOUND`) with zero Zone/PPE shows `Watch live video` (`Xem trực tiếp`) with exact `siteId` & `cameraId`, clears/updates on camera or site switch, and fails closed on inactive/unauthorized/mismatched scope.
  - Real-device gap (deferred to M9/hardware): verifying actual first-frame arrival ≤ 5 s on live Tapo/RTSP feed.

---

## M2 · Source Continuity & Unattended / Host Recovery UX

Aligned with **Task 2** (unattended capture recovery, host fencing, and browser-tab continuity).

- **Target Surface:** `CameraSetupContextPanel.tsx`, `CameraSourceSetupPanel.tsx`, `CameraApplySavedBar.tsx`, `CameraApplicationStatusSummary.tsx`, `BrowserCameraCaptureProvider.tsx`, `BrowserCameraUplinkPanel.tsx`.
- **Core UX Flow:**
  1. Clearly separate **Live video availability** from **Applied AI configuration** (`LOADED` / `PENDING` / `REJECTED` / `UNCONFIRMED`).
  2. When a physical source is temporarily unavailable (`NO_WORKER_GENERATION`, `WORKER_GENERATION_STALE`, `AGENT_UNAVAILABLE`, `CAMERA_UNBOUND`), explain the exact recovery step (check connection/host and refresh on this camera) and **explicitly instruct the manager to keep the saved camera record** — never advise re-registering a duplicate camera.
  3. Surface `CameraApplySavedBar` conflict states (`STALE`, `PPE_POLICY_REQUIRED`, `BROWSER_UPLINK_ACTIVE`) with one-click jump to the exact blocking tab and idempotent `Retry the same request` on uncertain `503` outcomes (never silently issuing a second command ID).
  4. For browser webcam uploads, display the persistent capture bar naming the active camera, warn before closing the publishing tab, and report stalled acknowledgements (>10 s) honestly without claiming live fallback.
- **Accessibility:** Recovery alerts use `role="alert"` for failures/conflicts and `role="status"` for checking/refreshing; technical host IDs and reason codes live inside keyboard-operable `<details>` disclosures.
- **Mobile:** Compact single-column status bars with `min-h-11` retry/jump actions; camera quick-select exposes `Enabled/Disabled` status without needing the desktop sidebar rail.
- **Error Recovery:** Repeated `503` or exhausted Backend recovery budget (`PHYSICAL_RECOVERY_BUDGET_EXHAUSTED` / uncertain commit) guides operator reconciliation rather than blind retry loops; `401`/`403` stops local webcam capture and clears credentials immediately.
- **Acceptance Criteria:**
  - Automated: Vitest coverage for `NO_WORKER_GENERATION`, `AGENT_UNAVAILABLE`, `CAMERA_UNBOUND`, idempotent resume retry, known-conflict routing, and 10 s browser stall banner; Backend `physical-runtime-recovery.test.ts` green.
  - Real-device gap: verifying recovery timing and live first-frame arrival after actual child exit/OOM.

---

## M3 · Live Monitoring & Overlay Freshness (Focused View & Multi-Camera Wall)

Aligned with **Task 3** (raw video advances ahead of delayed/stale AI overlays).

- **Target Surface:** `apps/web/src/components/ppe/PpeMonitoringView.tsx`, `FocusedCameraMedia.tsx`, `RecentPpe.tsx`, `apps/web/src/components/cameras/RawCameraMediaCanvas.tsx`, `ScopedRealtimePreviewCanvas.tsx`, `liveOverlayAlignment.ts`.
- **Core UX Flow:**
  1. Live video pixels remain visible and advancing even when AI analysis is delayed, unconfigured, or recovering.
  2. Overlays render **only** when bound to the exact `(cameraId, sessionId, viewRevision, frameDimensions, sequence)` within the alignment freshness window (≤ 250 ms).
  3. On delay (> 250 ms), frame resize, or session switch (`A → B → late A`), immediately retire stale person/PPE boxes while keeping valid static Zone geometry (when revision matches) and showing a calm, truthful non-blocking status badge (`Live video · AI updating` / `Video trực tiếp · AI đang cập nhật` vs `AI unavailable`).
  4. Multi-camera grid cards distinguish _connecting_, _live video only (no AI rules)_, _live with matched AI_, _AI stale/recovering_, and _video offline_ without hiding live frames under opaque error overlays.
- **Accessibility:** Canvas has descriptive `aria-label` naming camera + current video/AI state; state transitions announce politely (`aria-live="polite"`) without spamming per-frame updates; badges pair icons/dots with text labels.
- **Mobile:** Grid collapses cleanly to 1 column on 320–390 px, focused viewer controls stay reachable below the viewport without overlapping the live image, touch controls `min-h-11`.
- **Error Recovery:** WebSocket disconnect / stale frame rejection transitions to honest reconnecting indicator and drops expired boxes; switching cameras immediately blanks previous camera pixels so zero cross-camera frame/label bleed occurs.
- **Acceptance Criteria:**
  - Automated: `liveOverlayAlignment.test.ts`, `FocusedCameraMedia.test.tsx`, `RawCameraMediaCanvas*.test.tsx`, and grid stale-recovery tests verify zero stale boxes at 251 ms, zero labels after resize/session swap, and live video continuity.
  - Hardware gap: real 2-camera FPS, decode latency, and visual jitter inspection on target RTX 4060 / LAN hardware.

---

## M4 · Person Track Continuity & Occlusion / Ambiguity Visual Discipline

Aligned with **Task 4** (tracker stability across occlusion, crossing, and session boundaries).

- **Target Surface:** `apps/web/src/components/cameras/canvasOverlayPainter.ts`, `matchedCameraPresentation.ts`, `RawCameraMediaCanvas.tsx`, `RecentPpe.tsx`.
- **Core UX Flow:**
  1. Never render raw numeric tracker IDs as Worker IDs, employee badges, or confirmed names.
  2. On brief occlusion or crossing ambiguity where AI closes/restarts a segment, cleanly clear previous track indicators — never interpolate/smear boxes across occlusions or carry prior missing-PPE badges onto a different person.
  3. Retain brief display stability (bounded box-edge jitter guard ≤ 2 px / 2% within the exact same track & session, and ≤ 1.2 s confirmed-missing fold within the same track/region) while resetting immediately on region, dimension, or session change.
- **Accessibility:** Overlay summaries exposed in adjacent text/list views describe counts and observed PPE states in plain language rather than opaque track numbers.
- **Mobile:** Compact pill labels avoid clipping outside narrow canvas bounds; long labels truncate cleanly with full detail in the inspection drawer/list below.
- **Error Recovery:** Missing/corrupted track metadata drops overlays fail-closed rather than drawing offset boxes; session or geometry reset discards smoothing history immediately.
- **Acceptance Criteria:**
  - Automated: AI tracker ambiguity tests (`test_tracker_segments.py`, `test_tracking_ambiguity.py`) + Web overlay tests (`matchedCameraPresentation.test.ts`, `RawCameraMediaCanvas.overlays.test.tsx`, `overlayLayoutUtils.test.ts`) pass with zero cross-session/cross-person transfer.

---

## M5 · Camera PPE Policy Editor & Multi-Class Observation Clarity

Aligned with **Task 5** (freezing Helmet/Vest baseline while handling Glasses, Gloves, Harness, Hook, Mask honestly).

- **Target Surface:** `apps/web/src/components/cameras/CameraPpePolicyPanel.tsx`, `CameraPpeOverview.tsx`, `camera-ppe-policy-model.ts`, `apps/web/src/components/ppe/PpeMonitoringView.tsx`.
- **Core UX Flow:**
  1. Unambiguously separate **Camera default PPE policy** from **Per-Region override (`INHERIT` vs `EXPLICIT`)**, displaying effective active items, unsaved draft diff, and exact affected regions before saving.
  2. Display per-item evidence strictly as **Present**, **Missing**, or **Unobservable / Unknown** (omitted or neutral — never converting occluded/unobservable hands, eyes, or face into a "Missing" badge).
  3. Keep Helmet and Vest baseline presentation intact; show supplemental items only when present in the reviewed contract/policy without inventing unsupported requirements (e.g., never exposing unapproved `HARNESS`/`HOOK` policy toggles where Backend rejects them).
  4. Show one clear primary **Save PPE policy** action with explicit draft dirty indicator on the `PPE policy` tab.
- **Accessibility:** Checkboxes and `INHERIT`/`EXPLICIT` radios grouped in `<fieldset>`/`<legend>`, scope `<select>` uses human Zone names + `Region #N` (generated `ZONE-UUID` tucked in closed `<details>`), error banner receives focus on failed save.
- **Mobile:** Full-width stacked policy scope selector, `min-h-11` item toggles and save buttons, impact summary wraps cleanly without horizontal scrolling.
- **Error Recovery:**
  - `409` revision conflict reloads latest server revision, **retains all per-region unsaved drafts**, and requires explicit user review before re-saving (never auto-overwriting).
  - Timeout / `503` keeps entered choices intact and allows safe retry with the same command ID; `401`/`403` locks editing and clears protected state.
- **Acceptance Criteria:**
  - Automated: `CameraPpePolicyPanel.test.tsx`, `CameraPpePolicyPanel.effective.test.tsx`, `CameraPpePolicyPanel.mask.test.tsx`, `CameraSourceAndZoneClarity.test.tsx` verify effective vs draft parity, 409 draft retention + explicit review, and zero unobservable-as-missing UI bugs.
  - Model/hardware gap: per-class precision/recall, false alerts per camera-hour, and real-camera validation remain outside UI tests.

---

## M6 · Safety Inbox, Bell & Verified Identity Consent UX

Aligned with **Task 6** (accurate verified names on the Safety bell & honest unknown vs unauthorized triage).

- **Target Surface:** `apps/web/src/features/notifications/PpeInboxBellPreview.tsx`, `apps/web/src/FrameInboxCards.tsx`, `apps/web/src/FrameInboxSubjectRow.tsx`, `apps/web/src/components/safety-episodes/TrackedFaceSuggestionBadge.tsx`, `apps/web/src/components/safety-episodes/tracked-face-suggestion-catalog.ts`.
- **Core UX Flow:**
  1. **Grouped Frame Inbox:** Multiple missing PPE items on the same person/frame group into one reviewable entry with matched evidence crop/frame hash.
  2. **Strict Verified Name Boundary:** The Safety bell and confirmed header display a worker's name **only** when Backend returns a validated `SafetyFrameConfirmedIdentity` bound to the exact `(siteId, alertId, eventId, personObservationIndex, evidenceIndex, imageSha256)` and active PPE consent.
  3. **Advisory Face Suggestions:** Any `CANDIDATE_REFERENCE` (including `HIGH`) is rendered strictly as a secondary, non-authoritative review aid (`Suggested match — requires manual verification` / `Gợi ý đối chiếu — cần xác nhận thủ công`), never promoted to a confirmed name or bell title.
  4. **Distinct Zone Triage States:** Clearly distinguish **Unknown identity** (`Người chưa xác minh`, no name, routes to Safety/contractor review) from **Unauthorized identified worker** (`Chưa có quyền vào khu vực`), **Prohibited-for-all entry** (`Khu vực cấm tất cả`), and **Verification unavailable** (`Chưa thể xác minh — không tự cho phép`).
  5. Overlapping zones show each zone decision independently; an unrestricted zone never hides a restricted/prohibited alert.
- **Accessibility:** Distinct text + icon badges for verified vs suggested vs unknown; expandable observation details keep confirmed identity synchronized between collapsed card and expanded view; manual confirmation/override forms expose clear labels and validation alerts.
- **Mobile:** Grouped inbox cards stack evidence thumbnail above metadata on 320–390 px, `min-h-11` action buttons for confirm/review/escalate, safe text wrapping on long contractor/zone names.
- **Error Recovery:** Consent revocation, site change, ambiguous multi-person frame, or failed identity verification immediately removes any displayed name and falls back to `Unknown identity` / `Verification unavailable` without caching personal names in client state.
- **Acceptance Criteria:**
  - Automated: `TrackedFaceSuggestion.test.tsx`, `PpeInboxBellPreview` tests, and Backend `tracked-episode-frames.integration.test.ts` + `mf06-face-zone-grant.integration.test.ts` confirm bell shows only Backend-verified names, revocations scrub names, and `HIGH` candidates never appear as confirmed identity.

---

## M7 · Zone Drawing, Polygon 409 Conflict Recovery & Scoped Worker Access Grants

Aligned with **Task 7** (accurate Zone geometry editing and zero-mistake worker permission setup).

- **Target Surface:** `apps/web/src/components/ppe/ZonePpeCameraRegionPanel.tsx`, `ZonePpeCameraRegionDrawer.tsx`, `CameraRegionSelectionControls.tsx`, `CameraZonePolicyPanel.tsx`, `apps/web/src/components/access/permissions/SiteAccessSetupView.tsx`, `zone-access-readiness.ts`.
- **Core UX Flow:**
  1. **Zone & Region Selection:** Human Zone names lead everywhere; duplicate Zone names stay distinguishable via short code; generated technical IDs stay hidden by default.
  2. **Polygon Drawing & 409 Conflict Recovery:** Requesting a configuration reference image shows its 5-minute validity window clearly. On a `409` save conflict (camera or region version changed), **retain every drawn/edited polygon vertex**, explain that a newer reference/version loaded, let the manager explicitly accept the updated reference, and require renewed confirmation before resubmitting with the latest `configurationVersion` and `viewRevision`.
  3. **Zone Access Policy & First-Time Manager Worker Flow (`CameraZonePolicyPanel` & `SiteAccessSetupView`):**
     - Explain policy differences honestly (`Unrestricted` — PPE still applies; `Prohibited for everyone` — no Face needed; `Requires permission` — selecting an enrolled face does not grant access).
     - When selecting an enrolled worker in an `AUTHORIZATION_REQUIRED` zone, lead with **one single, role-accurate next action** (`Your action` with direct manager copy naming the active contractor or pending assignment approval vs `Contractor Representative action`), show the **visible exact target scope (`Zone (code) · Worker`)** right beside the single link, and never render duplicate `/zone-permissions` navigation links.
     - Clearly flag granted workers without a registered face (`No registered face`) without hiding them or implying recognition, and caution explicitly on duplicate worker names (disambiguated by contractor + ID suffix).
- **Accessibility:** Keyboard vertex coordinate entry (`Point X`/`Point Y`) alongside canvas drawing; `aria-current="step"` on the active blocking prerequisite row; `aria-describedby` linking every grant CTA to its visible target scope; `409` conflict panel uses `role="alert"` and moves focus to the review step.
- **Mobile:** `min-h-11` selects, clear buttons, and action links; flat horizontally divided prerequisite rows (zero nested 3-column card soup); responsive wrapping for long duplicate-worker labels.
- **Error Recovery:**
  - Switching Zone or Site immediately clears dependent worker selections and discards stale in-flight query results so Enter/click can never submit a grant for the wrong Zone/Site.
  - Blank `zone.id`, cross-site mismatch, or `401`/`403` fails closed with zero links and disabled forms; enrollment revocation/worker removal clears selection with one brief privacy-safe notice (zero cached personal name).
- **Acceptance Criteria:**
  - Automated: `CameraZonePolicyPanel.test.tsx`, `SiteAccessSetupView.test.tsx`, `ZonePpeCameraRegionDrawer*.test.tsx`, `CameraRegionSelectionControls.test.tsx`, and Backend `mf06-face-zone-grant.integration.test.ts` pass completely.

---

## M8 · Single-Task Workspace Continuity, Draft Guards & Independent In-Place Retries

Aligned with **Task 8** (preserving source session & independent drafts across tab switches, Back navigation, and partial save failures).

- **Target Surface:** `CameraSetupView.tsx`, `useCameraSetupWorkspace.ts`, `CameraSetupCatalog.tsx`, `CameraSetupContextPanel.tsx`, `CameraDraftNavigation.tsx`, `useCameraDraftNavigation.ts`, `CameraDialogPrimitives.tsx`.
- **Core UX Flow:**
  1. URL synchronizes `siteId`, `cameraId`, and active task (`action=regions|ppe` or default `source`), while keeping browser-tab live monitoring discoverable immediately on active cameras.
  2. Switching between **Connect camera**, **Monitoring areas**, and **PPE policy** on the **same camera** preserves the active source session, parked polygon draft, and PPE draft in memory without re-connecting or prompting credentials again.
  3. Unsaved drafts show a clear `Unsaved` / `Chưa lưu` badge on their tab; attempting to switch camera, switch Site, open destructive dialogs, or press browser Back triggers an inline `Keep editing` / `Discard changes` guard (`CameraDiscardBanner`).
  4. Failing a Zone save (e.g., `409`) followed by a successful PPE save — or a PPE timeout followed by a Zone save — keeps both sections isolated, focuses the exact failed section, and reconciles by command ID / revision before replay.
  5. Reloading/reopening a bookmarked URL restores saved server state only (never resurrecting unsaved drafts or credentials from navigation state).
- **Accessibility:** Tab switcher uses `aria-pressed` and descriptive `aria-describedby`; discard banner uses `role="alert"` and keeps focus trapped/returned cleanly; technical metadata (`externalId`, revision provenance, diagnostics) stays collapsed in `<details>` until requested.
- **Mobile (390 px) & Desktop (1366 px):** Single-column stacked task tabs on mobile (`border-l-2` active indicator, `min-h-11` buttons), 3-column horizontal tabs + sticky master-detail camera rail on desktop (`lg:`), zero overflow in both viewports.
- **Error Recovery:** In-flight saves block camera/site switches without blocking `401` immediate session revocation; partial catalog page errors show scoped retry without discarding the active camera workspace.
- **Acceptance Criteria:**
  - Automated: `CameraSetupView.integration.test.tsx`, `CameraSetupDesignLayout.test.tsx`, `CameraDraftNavigation.test.tsx`, `CameraSingleTaskWorkspace.test.tsx`, and `CameraPostSetupEditability.test.tsx` verify single `connectSource` call, draft retention across conflict/timeout/Back, and mobile/desktop accessibility.

---

## M9 · End-to-End Local Acceptance & First-Time Operator Usability Gate

Aligned with **Task 9** (full local camera → monitoring → Zone → permission → Safety verification without live cloud deploy).

- **Target Surface:** `apps/web/src/camera-setup-real-http.test.tsx`, `apps/backend/test/integration/mf06-face-zone-grant.integration.test.ts`, and local unassisted walkthrough script/checklist.
- **Core UX Flow (First-Time Unassisted Walkthrough):**
  1. **Site Manager** signs in on Site A → registers a new camera once → connects RTSP source → immediately clicks **Watch live video** without configuring Zone/PPE and sees live frames with zero re-registration.
  2. Returns to Camera Setup (same Site/camera preserved) → opens **Monitoring areas** → captures fresh reference image → draws Zone boundary → sets `AUTHORIZATION_REQUIRED` policy → selects an enrolled worker → follows the single role-accurate next action to grant access in exact Site/Zone scope.
  3. Configures PPE rules independently and confirms saved vs applied status cleanly.
  4. **Safety Officer** on Site A opens the Safety inbox & bell → sees exactly one grouped scoped alert after reconnect/replay deduplication, with zero leak to Site B, clear unknown vs unauthorized labeling, and verified names shown only when Backend confirms consent + observation binding.
- **Accessibility & Mobile Verification Gate:** Complete keyboard-only pass + narrow viewport (390 px) and desktop (1366 px) pass across Camera Setup, Monitoring, Zone Policy, and Safety Inbox with zero clipped controls, zero duplicate nav landmarks, and zero silent errors.
- **Error Recovery Verification Gate:** Simulate child exit/reconnect, 409 polygon conflict, PPE timeout, stale overlay > 250 ms, and consent revocation; confirm zero duplicate camera registrations, zero lost drafts, zero wrong-scope grants, and zero unverified names in the bell.
- **Acceptance Criteria & Evidence Separation:**
  - **Automated (Local CI/Vitest/Jest/Pytest):** Required `AGENTS.md` gates (`pnpm check`, targeted Web Vitest suites, Backend local PostgreSQL integration tests on isolated `TEST_DATABASE_URL`, loopback-only `camera-setup-real-http.test.tsx`). Any skipped test or missing fixture must be recorded as `BLOCKED`, never `PASS`.
  - **Unassisted First-Time Usability Check (Local Demo Account):** Record time to first video frame, backtracks, re-entry count, and accidental wrong-scope actions (target: zero re-registrations and zero wrong-worker/wrong-zone grants).
  - **Explicitly Deferred (NOT Proven by Local UI Tests):** Live Tapo/RTSP LAN endurance (30-minute dual-camera run), GPU RTX 4060 p95 latency/VRAM under full PPE models, real-person consented Face trials, and production deployment sign-off.
