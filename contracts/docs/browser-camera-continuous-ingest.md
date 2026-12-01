# Continuous Authenticated Browser Camera WSS Ingest (Contract Slice)

This document defines the canonical, opt-in WebSocket binary ingest protocol (`v: 1`) for continuous browser-webcam capture routed through the Backend to the camera's single-owner assigned AI host **without writing high-FPS JPEG bytes to PostgreSQL**.

Legacy HTTP `POST /api/v1/sites/:siteId/cameras/:cameraId/browser-uplink/frames` (`667ms` default) remains unchanged as the fallback when no AI worker is assigned or when a client/server revision does not support continuous WSS ingest.

---

## 1. Architecture & Trust Boundary

```text
Capturing Browser (MediaStream, 1-in-flight ~15 FPS)
  -> WSS /api/v1/sites/:siteId/cameras/:cameraId/browser-uplink/:leaseId/stream
  -> Backend Relay (validates user token, SITE_MANAGER scope, active lease,
                    assigned AI generation, JPEG/SOF bounds; updates lease TTL
                    & metadata heartbeat in Postgres every ~1.2s with
                    jpeg_bytes = NULL — ZERO JPEG bytes written to Postgres)
  -> WS(S) <assigned-ai-host>/v1/realtime/browser-ingest (server-only Bearer token)
  -> Assigned AI Child BrowserPushFrameSource (latest-frame overwrite)
  -> CameraPreviewObserver (up to 20 FPS) + AnalysisPreviewObserver (overlay-metadata v1)
  -> Authenticated Backend /video-stream?metadataVersion=1 -> Remote Viewers
```

- **No token in URL query strings**: Upgrade requests containing any query string are rejected fail-closed.
- **No private AI URL/token in Web**: Browser communicates solely with the Backend endpoint.
- **Zero timer-cached authorization**: Every incoming binary frame verifies current user authority, active lease ownership, and assigned AI worker generation liveness before forwarding.

---

## 2. Handshake & Control Messages (UTF-8 JSON Text Frames, `<= 4,096` bytes)

1. **Client -> Backend (first frame within `3,000ms` of WS open):**
   ```json
   { "type": "auth", "v": 1, "token": "<bearer-user-token>" }
   ```
2. **Backend -> Assigned AI Host (server-only HTTP upgrade headers):**
   - `Authorization: Bearer <SMARTSITE_AI_SERVICE_TOKEN>`
   - `X-SmartSite-Camera-Id: <cameraUuid>`
   - `X-SmartSite-Worker-Generation: <generationUuid>`
   - `X-SmartSite-Browser-Lease-Id: <leaseUuid>`
   - `X-SmartSite-Camera-External-Id: <cameraExternalId>`
3. **Backend -> Client (ready):**
   ```json
   {
     "type": "ready",
     "v": 1,
     "leaseId": "11111111-1111-4111-8111-111111111111",
     "maxFrameBytes": 130000,
     "targetIntervalMs": 67
   }
   ```
4. **AI / Backend -> Client (ack, enforces strict 1-in-flight backpressure):**
   ```json
   {
     "type": "ack",
     "v": 1,
     "sequence": 42,
     "receivedAt": "2026-12-01T10:00:00.123Z",
     "recommendedIntervalMs": 67
   }
   ```
5. **AI / Backend -> Client (fail-closed error before closing):**
   ```json
   { "type": "error", "v": 1, "code": "CONTINUOUS_INGEST_UNAVAILABLE", "message": "..." }
   ```

---

## 3. Binary Frame Envelope (Client -> Backend -> AI, `<= 131,584` bytes total)

- **Bytes `0..3`**: Unsigned 32-bit big-endian integer `headerLen` (`2 <= headerLen <= 1,024`).
- **Bytes `4 .. 4 + headerLen - 1`**: Strict UTF-8 JSON (no UTF-8 BOM, no duplicate or unknown keys):
  ```json
  {
    "v": 1,
    "leaseId": "11111111-1111-4111-8111-111111111111",
    "sequence": 42,
    "capturedAt": "2026-12-01T10:00:00.123Z",
    "width": 640,
    "height": 360,
    "contentType": "image/jpeg"
  }
  ```
- **Bytes `4 + headerLen .. end`**: Raw JPEG payload (`3 <= jpegLen <= 130,000`, SOI `0xFF 0xD8 0xFF`, verified SOF dimensions match `width x height` within `64..640` × `64..480`).

## 4. Rollout & Rollback Safety

- Canonical contract merges in `smartsite` first, then AI vendoring/alignment (`smartsite-ai`), then Backend deploy, then Web deploy.
- Unsupported continuous WSS ingest falls back to `POST /browser-uplink/frames`; this does not imply that an old AI host supports the separate `metadataVersion=1` video negotiation.
- Deploy a compatible AI host before enabling the new Web monitoring path. If rolling back to an AI host without overlay metadata support, roll back the Web consumer first (or verify an explicitly tested raw-only fallback). Unsupported metadata negotiation fails closed; do not promise an independent AI-only rollback with the new consumer still active.
- No database migration is needed for this transport. Assignment/reader renewal uses fresh, scoped frame metadata, while database pixel reads still require non-null JPEG bytes. A metadata heartbeat must never make a previous HTTP JPEG appear fresh.
