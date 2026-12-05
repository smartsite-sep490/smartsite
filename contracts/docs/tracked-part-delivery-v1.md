# Tracked Part Combined Delivery v1.0

This additive transport contract defines the response returned by `POST /api/v1/integrations/ai/tracked-parts/deliver` when request-driven tracked frame processing (`recovery.mode === 'REQUEST_DRIVEN'`) is enabled.

## Purpose and compatibility

- Collapses the three serialized producer calls (`POST /tracked-parts`, `POST .../process`, and `GET .../result`) into one explicit authenticated request so live tracked frames do not accumulate multi-roundtrip WAN wait time between frame capture and head admission.
- Leaves all existing routes unchanged:
  - `POST /api/v1/integrations/ai/tracked-parts` remains raw-only and returns `{ kind: 'RAW_STORED', eventId, payloadHash, bindingHash }`.
  - `POST /api/v1/integrations/ai/cameras/:cameraId/generations/:generationId/sessions/:streamSessionId/tracked-frames/:frameId/process` retains its route and request. Terminal review-only responses add `frame: { status: 'REVIEW_ONLY' }` alongside `kind: 'TRACKED_FRAME_CHECKED'`; paired producers stop awaiting a seal and request source recovery. Nonterminal responses retain their existing shape. This marker is not an admitted-frame result.
  - `GET /api/v1/integrations/ai/cameras/:cameraId/generations/:generationId/sessions/:streamSessionId/tracked-frames/:frameId/result` remains read-only and returns `ADMITTED_TRACKED_FRAME` or `404`.
  - `POST /api/v1/integrations/ai/tracked-parts/evidence` remains unchanged.
- In `TIMER` recovery mode, `POST /api/v1/integrations/ai/tracked-parts/deliver` fails closed with `404`.

## Trust and idempotency invariants

- Request envelope is identical to `POST /api/v1/integrations/ai/tracked-parts`: strict 3-key `{ schemaVersion: '1.0.0', event, context }`, `Authorization: Bearer <service-token>`, `x-worker-generation-secret`, and no query parameters.
- Step 1 stores the raw part through `TrackedFramePrototypeStore` (full `TrackedPartAuthenticator.authenticate`). Step 2 resolves the frame key exclusively from the authenticated persisted receipt row and re-runs full `TrackedPartAuthenticator.authenticateStored` before admission, projection, or returning any frame outcome.
- Retrying an identical part of an already-`SEALED` frame returns HTTP `200` with the immutable original `RAW_STORED` receipt and the existing `ADMITTED_TRACKED_FRAME` result, with zero duplicate projection or episode side effects. Conflicting payloads for the same event or sealed frame continue to fail with `409`.
- Non-sealed frames never fake a sealed head: `PENDING` outcomes return an explicit allowlisted pending reason (`PENDING_PARTS`, `EARLIER_PENDING`, `SOURCE_TRANSITION_REQUIRED`, `SOURCE_GAP`, `MISSING_PREDECESSOR`), and terminal `REVIEW_ONLY` outcomes return a distinct allowlisted reason (keeping `SOURCE_REVIEW_ONLY` distinct from `SOURCE_GAP`).
- Neither `receipt` nor `frame` conveys verified worker identity, zone access permission, or final violation authority.

## Cross-repository vendoring order

Canonical schema ([tracked-part-delivery-response.json](../schemas/v1/tracked-part-delivery-response.json)), synthetic examples ([tracked-part-delivery-responses.json](../examples/v1/tracked-part-delivery-responses.json)), and parser (`parseTrackedPartDeliveryResponse`) must merge in the Platform repository (`smartsite`) first. Vendor the exact resulting `main` commit bytes and provenance into `smartsite-ai` in Phase 2 before adopting the combined client path.
